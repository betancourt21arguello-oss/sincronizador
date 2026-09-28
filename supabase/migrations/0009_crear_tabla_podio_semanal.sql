-- =============================================================================
-- Migration 0009 — podio_semanal: snapshot semanal por agente
-- =============================================================================
-- POR QUE OTRA TABLA Y NO UNA CONSULTA SOBRE daily_podio
--
-- daily_podio guarda UN dia por fila. La pregunta del negocio es distinta:
-- "en la semana que va del domingo 8:01 PM al domingo 8:00 PM, ¿cuantas horas
-- APROBADAS lleva esta persona y cuantas siguen EN ESPERA DE QC?".
--
-- Esa suma NO se puede hacer de forma confiable con SQL sobre daily_podio por
-- dos motivos:
--
--  1) La semana no cae en dias de calendario. Empieza el domingo a las 20:01 y
--     termina el domingo siguiente a las 20:00. Ver la seccion LIMITES.
--  2) QC aprueba CON RETRASO. `horas_aprobadas_dia > horas_del_dia` ocurre en
--     32 filas reales: un dia puede aprobarse al dia siguiente. Por eso
--     `produccion - aprobada` calculado dia a dia da negativos que no existen.
--     (Hoy en esas filas `en_espera_qc` esta en 0, no en negativo, y el total
--     semanal tampoco cuadra si se resta por dia.)
--
-- La tabla resuelve las dos cosas: se calcula la semana COMO UNA UNIDAD y el
-- pendiente de QC se toma sobre el agregado de la semana, no sobre cada dia.
--
-- LIMITES DE SEMANA (mismo criterio que podio_comun.js)
--   La semana abre el domingo 20:01 VZ y cierra el domingo 20:00 VZ.
--   Eso cruza el dia de apertura casi entero, asi que la ventana son los
--   8 DIAS DE CALENDARIO del domingo de apertura al domingo de cierre, ambos
--   incluidos. No son 7: se comprobo contra los totales del portal.
--
--     ventana dom 20 -> dom 27 (8 dias) : 5/5 personas de referencia coinciden
--     ventana lun 21 -> dom 27 (7 dias) : 1/5 coincide
--
--   Como apertura y cierre son domingos consecutivos, las ventanas de semanas
--   contiguas no se solapan: ninguna hora se cuenta dos veces.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.podio_semanal (
  -- Domingo de CIERRE de la semana. Es la clave natural y la que se muestra.
  semana           DATE NOT NULL,

  -- Ventana de dias de calendario usada (lunes..domingo).
  fecha_inicio     DATE NOT NULL,
  fecha_fin        DATE NOT NULL,

  -- Agente. Mismo criterio que daily_podio.nombre: ya normalizado, sin el
  -- distintivo de posicion que el portal anteponia ("6.Wendy..." -> "Wendy...").
  nombre           TEXT NOT NULL,

  -- Agregados de la semana
  horas_producidas   NUMERIC(8,2) NOT NULL DEFAULT 0,  -- suma de horas_del_dia
  horas_aprobadas    NUMERIC(8,2) NOT NULL DEFAULT 0,  -- suma de horas_aprobadas_dia
  -- NULL = el origen no trajo dato de QC de esa persona (NO es "0 aprobado").
  -- 103 de las 151 personas de la RPC vienen con trae_aprobadas=false, y para
  -- ellas la fuente no permite afirmar nada sobre el pendiente.
  horas_en_espera_qc NUMERIC(8,2),                     -- producidas(con QC) - aprobadas (>= 0)

  -- Metricas de contexto
  dias_registrados    INTEGER NOT NULL DEFAULT 0,     -- filas en la ventana
  dias_con_dato_qc    INTEGER NOT NULL DEFAULT 0,     -- dias CON aprobado conocido
  cobertura_qc        NUMERIC(3,2) NOT NULL DEFAULT 0, -- dias_con_dato_qc / dias_registrados
  dias_con_produccion INTEGER NOT NULL DEFAULT 0,     -- dias con horas > 0
  dias_con_aprobacion INTEGER NOT NULL DEFAULT 0,     -- dias con aprobado > 0
  mejor_dia            NUMERIC(6,2),                   -- maximo de horas_del_dia
  mejor_fecha          DATE,

  -- Trazabilidad
  calculado_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  nota_limites  TEXT,

  PRIMARY KEY (semana, nombre)
);

-- -----------------------------------------------------------------------------
-- Funcion de calculo
-- -----------------------------------------------------------------------------
-- Idempotente: se puede correr las veces que haga falta, siempre recalcula
-- desde daily_podio y pisa el snapshot de esas semanas.
--
-- REGLA DEL PENDIENTE: se agrega primero y se resta despues, con GREATEST
-- para que un negativo (QC que aprobo mas de lo producido ese dia) no baje el
-- total. Y el agregado se hace SOLO sobre los dias que traen dato de aprobado.
-- Un dia sin dato (NULL, trae_aprobadas=false) no es "produjo y no le aprobaron":
-- es que no se sabe. Si entrara en la resta, cada dia sin dato contaria como
-- hora pendiente. Sin ningun dia con dato, el pendiente queda NULL.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.podio_calcular_semanal(p_semanas DATE[] DEFAULT NULL)
RETURNS TABLE (
  semana_procesada   DATE,
  agentes            INTEGER,
  horas_aprobadas    NUMERIC,
  horas_en_espera_qc NUMERIC,
  agentes_con_dato_qc INTEGER
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH cierres AS (
    -- El domingo de CIERRE de cada semana con datos. Sin este filtro, cada dia
    -- con filas abria una "semana" y se generaban 45 snapshots en vez de 7.
    -- Los domingos cierran su PROPIA semana; el resto se proyecta al proximo
    -- domingo: EXTRACT(ISODOW) da 1=lunes..7=domingo, asi que 7 - dow + 7.
    SELECT DISTINCT
           CASE WHEN EXTRACT(ISODOW) FROM d.fecha = 7
                THEN d.fecha
                ELSE d.fecha + ((7 - EXTRACT(ISODOW) FROM d.fecha) + 7)
           END AS cierre
    FROM public.daily_podio d
    WHERE (p_semanas IS NULL
           OR d.fecha = ANY (p_semanas)
           OR (CASE WHEN EXTRACT(ISODOW) FROM d.fecha = 7
                    THEN d.fecha
                    ELSE d.fecha + ((7 - EXTRACT(ISODOW) FROM d.fecha) + 7)
                   END) = ANY (p_semanas))
  ),
  semanas AS (
    -- Solo las ventanas con dias dentro del rango realmente capturado.
    SELECT c.cierre
    FROM cierres c
    WHERE EXISTS (
      SELECT 1 FROM public.daily_podio d
      WHERE d.fecha BETWEEN (c.cierre - 7) AND c.cierre
    )
  ),
  ventanas AS (
    -- 8 dias: del domingo de apertura al domingo de cierre, ambos incluidos.
    SELECT s.cierre AS semana, (s.cierre - 7) AS desde, s.cierre AS hasta
    FROM semanas s
  ),
  agregado AS (
    SELECT v.semana, v.desde, v.hasta, d.nombre,
           SUM(COALESCE(d.horas_del_dia, 0))        AS producidas,
           -- `producidas_con_qc` son las horas de los dias que TRAEN dato de
           -- aprobado. Es el denominador correcto del pendiente: un dia sin dato
           -- no se cuenta, porque no sabemos si seaprobo o no.
           SUM(COALESCE(d.horas_del_dia, 0))
             FILTER (WHERE d.horas_aprobadas_dia IS NOT NULL) AS producidas_con_qc,
           SUM(COALESCE(d.horas_aprobadas_dia, 0)) AS aprobadas,
           COUNT(*)                                 AS dias_registrados,
           COUNT(*) FILTER (WHERE d.horas_aprobadas_dia IS NOT NULL) AS dias_con_dato_qc,
           COUNT(*) FILTER (WHERE COALESCE(d.horas_del_dia, 0) > 0)        AS dias_prod,
           COUNT(*) FILTER (WHERE COALESCE(d.horas_aprobadas_dia, 0) > 0) AS dias_apr,
           MAX(d.horas_del_dia)                     AS mejor
    FROM ventanas v
    JOIN public.daily_podio d ON d.fecha BETWEEN v.desde AND v.hasta
    GROUP BY v.semana, v.desde, v.hasta, d.nombre
  ),
  con_mejor AS (
    SELECT a.*,
           (SELECT d2.fecha
              FROM public.daily_podio d2
             WHERE d2.nombre = a.nombre
               AND d2.fecha BETWEEN a.desde AND a.hasta
               AND COALESCE(d2.horas_del_dia, 0) = a.mejor
             ORDER BY d2.fecha
             LIMIT 1) AS mejor_fecha
    FROM agregado a
  ),
  escrito AS (
    INSERT INTO public.podio_semanal
      (semana, fecha_inicio, fecha_fin, nombre,
       horas_producidas, horas_aprobadas, horas_en_espera_qc,
       dias_registrados, dias_con_dato_qc, cobertura_qc,
       dias_con_produccion, dias_con_aprobacion,
       mejor_dia, mejor_fecha, nota_limites)
    SELECT
      c.semana, c.desde, c.hasta, c.nombre,
      ROUND(c.producidas::NUMERIC, 2),
      ROUND(c.aprobadas::NUMERIC, 2),
      -- Pendiente = produccion de los dias CON dato de QC menos lo aprobado.
      -- Se pisa en 0 porque el QC aprueba con retraso y hay dias reales donde lo
      -- aprobado supera lo producido (32 filas). Sin ningun dia con dato de QC
      -- queda NULL: 0 seria afirmar "no le aprobaron nada", que no se sabe.
      CASE WHEN c.dias_con_dato_qc > 0
           THEN GREATEST(0, ROUND((c.producidas_con_qc - c.aprobadas)::NUMERIC, 2))
           ELSE NULL END,
      c.dias_registrados,
      c.dias_con_dato_qc,
      ROUND((c.dias_con_dato_qc::NUMERIC / NULLIF(c.dias_registrados, 0)), 2),
      c.dias_prod, c.dias_apr,
      ROUND(c.mejor::NUMERIC, 2), c.mejor_fecha,
      'Ventana = 8 dias de calendario, del domingo de apertura (20:01 VZ) al '
      'domingo de cierre (20:00 VZ). Pendiente sobre los dias con dato de QC.'
    FROM con_mejor c
    ON CONFLICT (semana, nombre) DO UPDATE SET
      fecha_inicio        = EXCLUDED.fecha_inicio,
      fecha_fin           = EXCLUDED.fecha_fin,
      horas_producidas    = EXCLUDED.horas_producidas,
      horas_aprobadas     = EXCLUDED.horas_aprobadas,
      horas_en_espera_qc  = EXCLUDED.horas_en_espera_qc,
      dias_registrados    = EXCLUDED.dias_registrados,
      dias_con_dato_qc    = EXCLUDED.dias_con_dato_qc,
      cobertura_qc        = EXCLUDED.cobertura_qc,
      dias_con_produccion = EXCLUDED.dias_con_produccion,
      dias_con_aprobacion = EXCLUDED.dias_con_aprobacion,
      mejor_dia           = EXCLUDED.mejor_dia,
      mejor_fecha         = EXCLUDED.mejor_fecha,
      nota_limites        = EXCLUDED.nota_limites,
      calculado_at        = now()
    RETURNING
      podio_semanal.semana,
      dias_registrados,
      horas_aprobadas,
      horas_en_espera_qc
  )
  SELECT e.semana,
         COUNT(*)::INTEGER,
         SUM(e.horas_aprobadas),
         -- SUM ignora los NULL: el total de la semana es el de los agentes que SI
         -- tienen dato de QC, que es lo unico agregable.
         SUM(e.horas_en_espera_qc),
         COUNT(e.horas_en_espera_qc)::INTEGER AS agentes_con_dato_qc
  FROM escrito e
  GROUP BY e.semana;
END;
$$;

GRANT EXECUTE ON FUNCTION public.podio_calcular_semanal(DATE[]) TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Vista de lectura: una fila por semana.
-- -----------------------------------------------------------------------------
DROP VIEW IF EXISTS public.podio_semanal_resumen;
CREATE VIEW public.podio_semanal_resumen AS
SELECT
  s.semana,
  s.fecha_inicio,
  s.fecha_fin,
  COUNT(*)                                         AS agentes,
  ROUND(SUM(s.horas_producidas), 2)                AS horas_producidas,
  ROUND(SUM(s.horas_aprobadas), 2)                 AS horas_aprobadas,
  -- NULL cuando NADIE tiene dato de QC esa semana. Si no, es la suma de los que
  -- si lo tienen, que es lo unico agregable.
  ROUND(SUM(s.horas_en_espera_qc), 2)              AS horas_en_espera_qc,
  -- Agentes con dato de QC vs agentes totales: la diferencia son personas de las
  -- que la fuente no trae aprobado, y cuyo pendiente NO se puede afirmar.
  COUNT(s.horas_en_espera_qc)                      AS agentes_con_dato_qc,
  COUNT(*) - COUNT(s.horas_en_espera_qc)           AS agentes_sin_dato_qc,
  COUNT(*) FILTER (WHERE s.horas_en_espera_qc > 0) AS agentes_con_pendiente
FROM public.podio_semanal s
GROUP BY s.semana, s.fecha_inicio, s.fecha_fin;

-- -----------------------------------------------------------------------------
-- Ajustes sobre una tabla YA CREADA
-- -----------------------------------------------------------------------------
-- Si la 0009 se aplico antes de existir `dias_con_dato_qc`, `cobertura_qc` y el
-- NULL de `horas_en_espera_qc`, hay que ampliar la tabla. Es idempotente: se
-- puede correr las veces que haga falta sin romper nada.
ALTER TABLE public.podio_semanal
  ADD COLUMN IF NOT EXISTS dias_con_dato_qc INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cobertura_qc     NUMERIC(3,2) NOT NULL DEFAULT 0;

-- NULL = "el origen no trajo dato de QC", que es distinto de 0 = "no le aprobaron
-- nada". Con la columna NOT NULL no se puede expresar esa diferencia.
ALTER TABLE public.podio_semanal
  ALTER COLUMN horas_en_espera_qc DROP NOT NULL;

-- Comprobacion tras aplicar:
--   SELECT * FROM public.podio_calcular_semanal(NULL);
--   SELECT * FROM public.podio_semanal_resumen ORDER BY semana DESC;


CREATE INDEX IF NOT EXISTS idx_podio_semanal_nombre ON public.podio_semanal (nombre);
CREATE INDEX IF NOT EXISTS idx_podio_semanal_rango  ON public.podio_semanal (fecha_inicio, fecha_fin);

COMMENT ON TABLE  public.podio_semanal IS
  'Snapshot semanal por agente: horas aprobadas y horas en espera de QC. Semana = domingo 20:01 VZ a domingo 20:00 VZ, materializada como los 8 dias de calendario que van del domingo de apertura al de cierre.';
COMMENT ON COLUMN public.podio_semanal.semana IS 'Domingo de CIERRE de la semana (clave).';
COMMENT ON COLUMN public.podio_semanal.horas_en_espera_qc IS
  'Horas de la semana que aun no tienen QC. NULL = el origen no trajo dato de aprobado de esa persona (NO es 0). Se calcula sobre los dias CON dato de QC y sobre el agregado de la semana, no dia a dia: el QC aprueba con retraso, asi que la resta diaria puede dar negativos falsos.';
COMMENT ON COLUMN public.podio_semanal.dias_con_dato_qc IS
  'Dias de la ventana con aprobado conocido. Si es menor que dias_registrados, el pendiente cubre solo esos dias.';
COMMENT ON COLUMN public.podio_semanal.cobertura_qc IS
  'dias_con_dato_qc / dias_registrados. 1 = la semana entera es comparable; 0 = el origen no trajo QC de esa persona.';
COMMENT ON COLUMN public.podio_semanal.nota_limites IS
  'Criterio de limites usado al calcular.';
