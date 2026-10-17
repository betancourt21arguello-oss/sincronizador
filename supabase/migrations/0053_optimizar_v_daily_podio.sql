-- ============================================================================
-- 0053_optimizar_v_daily_podio.sql
-- Remueve window functions de v_daily_podio para evitar statement timeout
-- en get_podio_daily. Las columnas de ventana 14d se calculan bajo demanda
-- con get_podio_ventana14d(), solo cuando se necesitan.
-- ============================================================================

-- 1) Recrear v_daily_podio SIN window functions.
--    Ahora solo devuelve columnas base + qc_efectivo + verificado.
--    Las window functions (ventana_14d_calculada, dias_produccion_14d, qc_ultima_fecha)
--    se movieron a get_podio_ventana14d() para calcularlas solo cuando se necesitan.
DROP VIEW IF EXISTS public.v_daily_podio;
CREATE VIEW public.v_daily_podio AS
SELECT
  d.fecha,
  d.nombre,
  d.horas_del_dia,
  d.horas_por_dia,
  d.frente_al_resto,
  d.clasificacion,
  d.nota_perfil,
  d.periodo_dias,
  d.periodo_total_horas,
  d.total_14d,
  d.mejor_dia_14d,
  d.suma_ventana_14d,
  d.promedio_ventana_14d,
  d.dias_con_produccion,
  d.mediana_equipo_dia,
  d.ratio_vs_mediana_dia,
  d.delta_vs_mediana_dia,
  d.rank_dia,
  d.total_equipo_dia,
  d.mediana_activa_dia,
  d.ratio_vs_mediana_activa_dia,
  d.personas_activas_dia,
  d.en_espera_qc,
  d.created_at,
  d.updated_at,
  d.capturado_at,
  d.es_provisional,
  d.fuente,
  -- QC pendiente del día (sin window functions, cálculo por fila).
  (CASE WHEN d.horas_aprobadas_dia IS NOT NULL
         THEN GREATEST(0, d.horas_del_dia - d.horas_aprobadas_dia)
         ELSE COALESCE(NULLIF(d.en_espera_qc, 0), COALESCE(qc.qc_dia, 0), 0)
    END)::numeric(6,2) AS qc_efectivo,
  -- true cuando la fila viene de la RPC (no del scraper legacy del DOM).
  (d.fuente_verif IS NOT NULL) AS verificado
FROM public.daily_podio d
LEFT JOIN LATERAL (
  SELECT SUM(public._byp_num(q.en_espera_qc)) AS qc_dia
  FROM public.equipo_snapshot q
  WHERE q.fecha = d.fecha
    AND public._byp_norm(unaccent(q.nombre)) = public._byp_norm(unaccent(d.nombre))
    AND NULLIF(btrim(COALESCE(q.en_espera_qc, '')), '') IS NOT NULL
) qc ON true;

COMMENT ON VIEW public.v_daily_podio IS
  'daily_podio + qc_efectivo + verificado. Sin window functions: ventana_14d se calcula con get_podio_ventana14d().';

-- 2) Función para calcular ventana 14d solo cuando se necesite.
--    Recibe una fecha y devuelve, para cada agente, la suma de horas_del_dia
--    y días con producción en los 14 días previos (inclusive a p_fecha).
--    Se usa bajo demanda, no en get_podio_daily.
CREATE OR REPLACE FUNCTION public.get_podio_ventana14d(p_fecha date DEFAULT NULL)
RETURNS TABLE (
  nombre text,
  fecha date,
  ventana_14d_calculada numeric(7,2),
  dias_produccion_14d smallint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  WITH base AS MATERIALIZED (
    SELECT nombre, fecha, horas_del_dia
    FROM public.v_daily_podio
    WHERE fecha >= (date_trunc('month', (now() AT TIME ZONE 'America/Caracas')::timestamp)::date
                    - INTERVAL '60 days')
      AND fecha <= COALESCE(p_fecha,
        date_trunc('month', (now() AT TIME ZONE 'America/Caracas')::timestamp)::date
      )
  )
  SELECT
    b.nombre,
    b.fecha,
    COALESCE(SUM(b.horas_del_dia) OVER (
      PARTITION BY b.nombre ORDER BY b.fecha
      RANGE BETWEEN INTERVAL '13 days' PRECEDING AND CURRENT ROW), 0)::numeric(7,2) AS ventana_14d_calculada,
    COUNT(*) FILTER (WHERE b.horas_del_dia > 0) OVER (
      PARTITION BY b.nombre ORDER BY b.fecha
      RANGE BETWEEN INTERVAL '13 days' PRECEDING AND CURRENT ROW)::smallint AS dias_produccion_14d
  FROM base b
  WHERE b.fecha = COALESCE(p_fecha,
    date_trunc('month', (now() AT TIME ZONE 'America/Caracas')::timestamp)::date
  );
$fn$;

GRANT EXECUTE ON FUNCTION public.get_podio_ventana14d(date) TO anon, authenticated;

-- 3) Índice para acelerar el JOIN LATERAL de equipo_snapshot en v_daily_podio.
CREATE INDEX IF NOT EXISTS idx_equipo_snapshot_fecha_nombre
  ON public.equipo_snapshot (fecha, nombre);
