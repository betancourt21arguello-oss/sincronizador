-- =============================================================================
-- Migration 0010 — Reparar daily_podio: nombres duplicados y fechas de 2025
-- =============================================================================
-- QUE ESTA ROTO Y POR QUE
--
-- 1) NOMBRES DUPLICADOS (1.215 filas)
--    La tabla de ranking del portal mete el distintivo de posicion dentro de la
--    celda del nombre:
--      <td class="epx-rank-quien"><b>
--        <span class="epx-rank-posm" aria-hidden="true">6.</span>Wendy Samantha…
--      </b></td>
--    Ese span es `display:none` en escritorio (nadie lo ve) pero `textContent`
--    SI lo incluye. El scraper viejo leia `textContent`, asi que guardo a 81
--    personas DOS veces: "6.Wendy Samantha Lovera Hernandez" y
--    "Wendy Samantha Lovera Hernandez".
--
--    Como la PK es (fecha, nombre), cada variante ocupa filas propias. Por eso
--    al buscar a una persona "no se ve como en el grafico": sus horas estan
--    repartidas entre dos identidades, y cualquier GROUP BY cuenta el doble.
--
--    Se verificaron los 81 nombres contaminados: TODOS corresponden a una
--    persona que tambien existe con el nombre limpio, y ninguno tiene dos
--    contaminados que mapeen al mismo limpio. Asi que la fusion es 1 a 1 y no
--    se pierde nada.
--
-- 2) FECHAS DE 2025 (188 filas, todas en 0)
--    `ajustarAnioVentana` retrocedia un AÑO COMPLETO cuando una fecha parseada
--    quedaba despues de hoy, en vez de descartar el dia. Eso produjo
--    2025-09-27 y 2025-09-28 con 0 horas: filas basura que ensucian los
--    agregados y hacen que la semana 2025-09-28 parezca existir.
--
-- 3) ESPERAS EN 0
--    `en_espera_qc` quedo en 0 en las 5.043 filas porque nadie lo calculaba.
--    Se rellena aqui con el derivado correcto (produccion - aprobada, piso 0)
--    y a partir de ahora lo calcula la migracion 0009 a nivel semanal.
--
-- ESTA MIGRACION ES IDEMPOTENTE: se puede correr mas de una vez sin efecto.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) Fusionar: la fila contaminada se pasa a su nombre limpio
-- -----------------------------------------------------------------------------
-- Solo se fusiona cuando el nombre limpio YA EXISTE en la tabla. Si no existe,
-- la fila se queda como esta: inventar un nombre seria peor que dejarlo sucio
-- y que un humano lo revise.
WITH mapa AS (
  SELECT DISTINCT
         nombre AS nombre_sucio,
         BTRIM(REGEXP_REPLACE(nombre, '^[0-9]{1,3}\.[[:space:]]*', '')) AS nombre_limpio
  FROM public.daily_podio
  WHERE nombre ~ '^[0-9]{1,3}\.[[:space:]]*\S'
)
UPDATE public.daily_podio d
SET nombre = m.nombre_limpio
FROM mapa m
WHERE d.nombre = m.nombre_sucio
  AND m.nombre_limpio <> m.nombre_sucio
  AND EXISTS (
    SELECT 1 FROM public.daily_podio e WHERE e.nombre = m.nombre_limpio
  )
  -- No duplicar la PK (fecha, nombre) si ese par ya fue migrado antes.
  AND NOT EXISTS (
    SELECT 1 FROM public.daily_podio e
    WHERE e.fecha = d.fecha AND e.nombre = m.nombre_limpio
  );

-- -----------------------------------------------------------------------------
-- 2) Borrar las filas de 2025 (bug de anio, todas en 0)
-- -----------------------------------------------------------------------------
-- Se acotan al rango exacto que se vio contaminado. Si alguna vez hay datos
-- REALES de 2025 en la tabla, esta sentencia no las toca.
DELETE FROM public.daily_podio
WHERE fecha IN (DATE '2025-09-27', DATE '2025-09-28');

-- -----------------------------------------------------------------------------
-- 3) en_espera_qc debe admitir NULL
-- -----------------------------------------------------------------------------
-- La columna es NOT NULL, pero hay dos cosas que la decian en 0 sin que se
-- supiera el valor:
--
--   a) `trae_aprobadas = false` en la RPC: el origen NO tiene el aprobado de esa
--      persona. Guardar 0 afirmaria "no le aprobaron nada", que es falso: no se
--      sabe. Con NULL la distincion queda a la vista.
--   b) Filas antiguas escritas antes de que existiera la columna (por eso todas
--      las 5.043 tienen 0).
--
-- El error era visible en el scraper: 2.940 filas rechazadas con
--   null value in column "en_espera_qc" ... violates not-null constraint
--
-- Un 0 aqui es peor que un NULL porque se cuela en los SUM y subestima el
--QC pendiente sin avisar.
ALTER TABLE public.daily_podio
  ALTER COLUMN en_espera_qc DROP NOT NULL;

COMMENT ON COLUMN public.daily_podio.en_espera_qc IS
  'Horas de ese dia aun sin QC. NULL = no se sabe (la RPC no trajo aprobado). El valor de negocio es el semanal, en podio_semanal.';

-- -----------------------------------------------------------------------------
-- 4) Rellenar en_espera_qc donde si se puede calcular
-- -----------------------------------------------------------------------------
-- Solo donde hay aprobado conocido. El pendiente DIARIO se calcula para tener la
-- columna poblada, pero el valor de negocio es el SEMANAL (migracion 0009), que
-- suma la semana completa antes de restar: el QC aprueba con retraso y la resta
-- diaria puede dar negativos falsos.
UPDATE public.daily_podio
SET en_espera_qc = GREATEST(0, ROUND((COALESCE(horas_del_dia, 0) - COALESCE(horas_aprobadas_dia, 0))::NUMERIC, 2))
WHERE horas_aprobadas_dia IS NOT NULL
  AND en_espera_qc IS DISTINCT FROM GREATEST(0, ROUND((COALESCE(horas_del_dia, 0) - COALESCE(horas_aprobadas_dia, 0))::NUMERIC, 2));

-- -----------------------------------------------------------------------------
-- 5) Marcar de nuevo las filas de la fuente correcta
-- -----------------------------------------------------------------------------
UPDATE public.daily_podio
SET fuente = 'empowerlink_rpc'
WHERE fuente IS DISTINCT FROM 'empowerlink_rpc';

-- -----------------------------------------------------------------------------
-- 6) Comprobaciones (deben salir en 0)
-- -----------------------------------------------------------------------------
-- SELECT COUNT(*) FROM public.daily_podio WHERE nombre ~ '^[0-9]{1,3}\.';
-- SELECT COUNT(*) FROM public.daily_podio WHERE fecha < DATE '2026-01-01';
-- SELECT * FROM public.podio_calcular_semanal(NULL);
