-- ============================================================================
-- 0067_optimizar_v_daily_podio_hash_join.sql
-- ============================================================================
-- POR QUE ESTA MIGRACION
--
-- La pagina https://bypsolutionsbpo.com/aitrainer/podio/ tarda ~14 s en
-- mostrar los datos. El cuello de botella NO es la pagina: es la vista
-- v_daily_podio, que el RPC get_podio_daily() lee entera.
--
-- La vista (0053) calculaba qc_efectivo con un LATERAL JOIN:
--
--   LEFT JOIN LATERAL (
--     SELECT SUM(_byp_num(q.en_espera_qc)) AS qc_dia
--     FROM public.equipo_snapshot q
--     WHERE q.fecha = d.fecha
--       AND _byp_norm(unaccent(q.nombre)) = _byp_norm(unaccent(d.nombre))
--   ) qc ON true
--
-- Ese LATERAL es una consulta CORRELACIONADA: se ejecuta una vez por cada
-- fila de daily_podio (15 051). Con fecha indexada, el indice deja pasar ~100
-- filas por fecha y el nombre se compara con unaccent() + regexp_replace(),
-- que no es indexable. Resultado: 15 051 buceos con ~1,5 M de
-- normalizaciones de nombre = 9,6 s (EXPLAIN ANALYZE).
--
-- La correccion: pre-agregar el snapshot en una subconsulta y unir por hash.
-- El planner evalua la normalizacion UNA vez por fila de cada lado (~21 000
-- en vez de ~1,5 M) y el resto es un hash join.
--
-- La semantica NO cambia: se sigue tomando la suma de en_espera_qc de las
-- filas del snapshot cuya fecha coincide y cuyo nombre normalizado coincide
-- con el de daily_podio. Si dos nombres distintos normalizan al mismo, la
-- subconsulta los agrupa (GROUP BY fecha, clave), que es lo mismo que
-- hacia el SUM del LATERAL.
--
-- Se mantiene el mismo numero, nombre y tipo de columnas: CREATE OR REPLACE
-- VIEW solo permite cambiar el cuerpo si la lista de columnas no cambia.
-- ============================================================================

CREATE OR REPLACE VIEW public.v_daily_podio AS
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
         ELSE COALESCE(NULLIF(d.en_espera_qc, 0), COALESCE(qc.qc_dia, 0))
    END)::numeric(6,2) AS qc_efectivo,
  -- true cuando la fila viene de la RPC (no del scraper legacy del DOM).
  (d.fuente_verif IS NOT NULL) AS verificado
FROM public.daily_podio d
LEFT JOIN (
  -- Snapshot agregado por (fecha, nombre normalizado). Es lo que evita el
  -- LATERAL correlacionado: aqui la normalizacion corre una vez por fila.
  SELECT
    q.fecha,
    public._byp_norm(unaccent(q.nombre)) AS nombre_norm,
    SUM(public._byp_num(q.en_espera_qc)) AS qc_dia
  FROM public.equipo_snapshot q
  WHERE NULLIF(btrim(COALESCE(q.en_espera_qc, '')), '') IS NOT NULL
  GROUP BY 1, 2
) qc
  ON qc.fecha = d.fecha
 AND qc.nombre_norm = public._byp_norm(unaccent(d.nombre));

COMMENT ON VIEW public.v_daily_podio IS
  'daily_podio + qc_efectivo + verificado. Sin window functions: ventana_14d se calcula con get_podio_ventana14d().';
