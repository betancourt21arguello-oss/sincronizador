-- ============================================================================
-- 0068_optimizar_get_podio_mes.sql
-- ============================================================================
-- POR QUE ESTA MIGRACION
--
-- get_podio_mes() tardaba 1,85 s y era la ultima RPC en responder de la pagina
-- https://bypsolutionsbpo.com/aitrainer/podio/ (con get_podio_daily, que ya
-- esta optimizada con la 0067, la pagina quedaba en ~6 s).
--
-- El problema es la subconsulta CORRELACIONADA que se ejecuta una vez por
-- persona del mes (357):
--
--   (SELECT COALESCE(NULLIF(d2.en_espera_qc, 0), public._byp_num(q2.en_espera_qc), 0)
--    FROM public.daily_podio d2
--    LEFT JOIN public.equipo_snapshot q2
--      ON q2.fecha = d2.fecha
--     AND public._byp_norm(unaccent(q2.nombre)) = public._byp_norm(unaccent(d2.nombre))
--    WHERE d2.nombre = d.nombre AND d2.fecha >= mes.ini AND ...
--    ORDER BY d2.fecha DESC LIMIT 1)
--
-- El join con equipo_snapshot compara nombres normalizados con unaccent() +
-- regexp_replace(), que no es indexable, asi que cada persona barre las
-- filas del snapshot de su fecha.
--
-- La correccion: el snapshot se pre-agrega una sola vez por (fecha, nombre
-- normalizado) y se une por hash; despues se queda la fila mas reciente de
-- cada persona con QC pendiente. La semantica es la misma: para cada
-- persona, el valor de su ultimo dia del mes con QC pendiente mayor que 0.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_podio_mes(p_mes date DEFAULT NULL::date)
 RETURNS TABLE(nombre text, horas_mes numeric, horas_qc numeric, horas_aprobadas_mes numeric, dias_produccion integer, cobertura_desde date, dias_cubiertos integer, mes_cubierto boolean, verificado boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH mes AS (
    SELECT COALESCE(p_mes,
      date_trunc('month', (now() AT TIME ZONE 'America/Caracas')::timestamp)::date) AS ini
  ),
  dias AS (
    SELECT MIN(d.fecha) AS desde, COUNT(DISTINCT d.fecha) AS dias
    FROM public.daily_podio d CROSS JOIN mes
    WHERE d.fecha >= mes.ini AND d.fecha < (mes.ini + INTERVAL '1 month')::date
  ),
  -- Snapshot agregado una vez: una fila por (fecha, nombre normalizado).
  qc_snapshot AS MATERIALIZED (
    SELECT
      q.fecha,
      public._byp_norm(unaccent(q.nombre)) AS nombre_norm,
      public._byp_num(q.en_espera_qc) AS valor
    FROM public.equipo_snapshot q
    WHERE NULLIF(btrim(COALESCE(q.en_espera_qc, '')), '') IS NOT NULL
  ),
  -- QC pendiente por persona y dia, dentro del mes.
  qc_dia AS MATERIALIZED (
    SELECT
      d2.nombre,
      d2.fecha,
      COALESCE(NULLIF(d2.en_espera_qc, 0), COALESCE(qc.valor, 0)) AS valor
    FROM public.daily_podio d2
    CROSS JOIN mes
    LEFT JOIN qc_snapshot qc
      ON qc.fecha = d2.fecha
     AND qc.nombre_norm = public._byp_norm(unaccent(d2.nombre))
    WHERE d2.fecha >= mes.ini AND d2.fecha < (mes.ini + INTERVAL '1 month')::date
      AND COALESCE(NULLIF(d2.en_espera_qc, 0), COALESCE(qc.valor, 0)) > 0
  ),
  -- El ultimo dia con QC pendiente es el que cuenta.
  ultimo_qc AS (
    SELECT DISTINCT ON (nombre) nombre, valor
    FROM qc_dia
    ORDER BY nombre, fecha DESC
  )
  SELECT d.nombre,
         SUM(d.horas_del_dia)::numeric(8,2) AS horas_mes,
         (CASE WHEN COUNT(*) FILTER (WHERE d.horas_aprobadas_dia IS NOT NULL) > 0
               THEN SUM(GREATEST(0, d.horas_del_dia - COALESCE(d.horas_aprobadas_dia, d.horas_del_dia)))::numeric(8,2)
               ELSE COALESCE(u.valor, 0)
         END) AS horas_qc,
         (CASE WHEN COUNT(*) FILTER (WHERE d.horas_aprobadas_dia IS NOT NULL) > 0
               THEN SUM(COALESCE(d.horas_aprobadas_dia, 0))::numeric(8,2)
               ELSE NULL
         END) AS horas_aprobadas_mes,
         COUNT(*) FILTER (WHERE d.horas_del_dia > 0)::integer,
         dias.desde, dias.dias::integer,
         (dias.desde IS NOT NULL AND dias.desde <= mes.ini),
         (COUNT(*) FILTER (WHERE d.fuente_verif IS NOT NULL) > 0)
  FROM public.daily_podio d
  CROSS JOIN mes
  CROSS JOIN dias
  LEFT JOIN ultimo_qc u ON u.nombre = d.nombre
  WHERE d.fecha >= mes.ini AND d.fecha < (mes.ini + INTERVAL '1 month')::date
  GROUP BY d.nombre, dias.desde, dias.dias, mes.ini, u.valor
  ORDER BY 2 DESC
$function$;
