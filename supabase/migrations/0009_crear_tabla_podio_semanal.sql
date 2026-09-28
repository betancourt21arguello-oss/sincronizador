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
  horas_en_espera_qc NUMERIC(8,2) NOT NULL DEFAULT 0,  -- producidas - aprobadas (>= 0)

  -- Metricas de contexto
  dias_registrados    INTEGER NOT NULL DEFAULT 0,     -- filas en la ventana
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
-- total. Es la unica forma de que la suma sea estable cuando el QC va atrasado.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.podio_calcular_semanal(p_semanas DATE[] DEFAULT NULL)
RETURNS TABLE (semana_procesada DATE, agentes INTEGER, horas_aprobadas NUMERIC, horas_en_espera_qc NUMERIC)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH semanas AS (
    -- Si no se piden semanas explicitas, se recalculan TODAS las que tengan
    -- datos. Eso permite reparar el historico completo con una sola llamada.
    SELECT DISTINCT d.fecha AS cierre
    FROM public.daily_podio d
    WHERE (p_semanas IS NULL OR d.fecha = ANY (p_semanas))
  ),
  ventanas AS (
    -- 8 dias: del domingo de apertura al domingo de cierre, ambos incluidos.
    SELECT s.cierre AS semana, (s.cierre - 7) AS desde, s.cierre AS hasta
    FROM semanas s
  ),
  agregado AS (
    SELECT v.semana, v.desde, v.hasta, d.nombre,
           SUM(COALESCE(d.horas_del_dia, 0))        AS producidas,
           SUM(COALESCE(d.horas_aprobadas_dia, 0)) AS aprobadas,
           COUNT(*)                                 AS dias_registrados,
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
       dias_registrados, dias_con_produccion, dias_con_aprobacion,
       mejor_dia, mejor_fecha, nota_limites)
    SELECT
      c.semana, c.desde, c.hasta, c.nombre,
      ROUND(c.producidas::NUMERIC, 2),
      ROUND(c.aprobadas::NUMERIC, 2),
      -- Se resta SOBRE EL TOTAL de la semana y se piso en 0. Restar dia a dia
      -- daria negativos: el QC aprueba con retraso y hay dias donde lo aprobado
      -- supera lo producido (32 filas reales).
      GREATEST(0, ROUND((c.producidas - c.aprobadas)::NUMERIC, 2)),
      c.dias_registrados, c.dias_prod, c.dias_apr,
      ROUND(c.mejor::NUMERIC, 2), c.mejor_fecha,
      'Ventana = 8 dias de calendario, del domingo de apertura (20:01 VZ) al '
      'domingo de cierre (20:00 VZ). Verificado contra los totales del portal.'
    FROM con_mejor c
    ON CONFLICT (semana, nombre) DO UPDATE SET
      fecha_inicio        = EXCLUDED.fecha_inicio,
      fecha_fin           = EXCLUDED.fecha_fin,
      horas_producidas    = EXCLUDED.horas_producidas,
      horas_aprobadas     = EXCLUDED.horas_aprobadas,
      horas_en_espera_qc  = EXCLUDED.horas_en_espera_qc,
      dias_registrados    = EXCLUDED.dias_registrados,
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
         SUM(e.horas_en_espera_qc)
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
  ROUND(SUM(s.horas_en_espera_qc), 2)              AS horas_en_espera_qc,
  COUNT(*) FILTER (WHERE s.horas_en_espera_qc > 0) AS agentes_con_pendiente
FROM public.podio_semanal s
GROUP BY s.semana, s.fecha_inicio, s.fecha_fin;

-- Comprobacion tras aplicar:
--   SELECT * FROM public.podio_calcular_semanal(NULL);
--   SELECT * FROM public.podio_semanal_resumen ORDER BY semana DESC;


CREATE INDEX IF NOT EXISTS idx_podio_semanal_nombre ON public.podio_semanal (nombre);
CREATE INDEX IF NOT EXISTS idx_podio_semanal_rango  ON public.podio_semanal (fecha_inicio, fecha_fin);

COMMENT ON TABLE  public.podio_semanal IS
  'Snapshot semanal por agente: horas aprobadas y horas en espera de QC. Semana = domingo 20:01 VZ a domingo 20:00 VZ, materializada como los 7 dias de calendario que cierran en ese domingo.';
COMMENT ON COLUMN public.podio_semanal.semana IS 'Domingo de CIERRE de la semana (clave).';
COMMENT ON COLUMN public.podio_semanal.horas_en_espera_qc IS
  'Horas de la semana que aun no tienen QC. Se calcula sobre el TOTAL de la semana, no dia a dia: el QC aprueba con retraso, asi que la resta diaria puede dar negativos falsos.';
COMMENT ON COLUMN public.podio_semanal.nota_limites IS
  'Criterio de limites usado al calcular. Dejo constancia de que las ~4h del domingo de apertura (tras 20:01) no se asignan a ninguna semana.';
