-- ============================================================================
-- 0069_get_podio_daily_payload_ligero.sql
-- ============================================================================
-- POR QUE ESTA MIGRACION
--
-- La pagina https://bypsolutionsbpo.com/aitrainer/podio/ tardaba ~14 s en
-- mostrar los datos. Con la 0067 (vista sin LATERAL correlacionado) y la 0068
-- (get_podio_mes sin subconsulta correlacionada) la consulta del servidor bajo
-- a ~570 ms, pero la pagina seguia needing ~5 s: el cuello de botella era el
-- TAMANO DE LA RESPUESTA.
--
-- get_podio_daily devolvia las 15 051 filas de la ventana con las 30 columnas
-- de v_daily_podio: 11,35 MB de JSON. Medido en la misma ventana:
--
--   30 columnas (actual)              11,35 MB
--   jsonb_strip_nulls                  6,06 MB
--   5 columnas (las que usa la pagina) 1,66 MB
--
-- Que campos usa REALMENTE la pagina se comprobo leyendo el bundle (es un HTML
-- autocontenido de 833 KB con el JS inline). La funcion que indexa las filas
-- diarias, M_(), lee solo esto:
--
--   i.nombre  i.fecha  i.horas_del_dia  i.qc_efectivo  i.es_provisional
--   i.horas_aprobadas_dia  (que la vista NO expone: siempre llega null)
--
-- Las demas columnas no aparecen en el bundle: created_at, updated_at,
-- capturado_at, fuente, verificado, en_espera_qc, las 13 de ventana 14d y las
-- de texto del portal (horas_por_dia, frente_al_resto, clasificacion).
--
-- Se devuelven las 5 que usa la pagina mas en_espera_qc, fuente y verificado
-- (baratas y utiles para depurar). Se caen las marcas de tiempo y las
-- columnas de ventana: son las que ocupan el 70% del payload.
--
-- OJO: no se anade horas_aprobadas_dia a proposito. La pagina hoy la recibe
-- como null y con eso calcula sus rachas; darsela cambiaria los numeros que
-- muestra. Eso es una decision del front, no de la base.
--
-- Si algun dia hace falta el payload completo, se cambia la lista de
-- jsonb_build_object y se vuelve a aplicar.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_podio_daily(p_dias integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = 'public'
 SET statement_timeout TO '60s'
AS $function$
  WITH base AS MATERIALIZED (
    SELECT * FROM public.v_daily_podio
    WHERE fecha >= (date_trunc('month', (now() AT TIME ZONE 'America/Caracas')::timestamp)::date
                    - LEAST(GREATEST(COALESCE(p_dias, 60), 14), 180))
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'fecha',            base.fecha,
        'nombre',           base.nombre,
        'horas_del_dia',    base.horas_del_dia,
        'qc_efectivo',      base.qc_efectivo,
        'es_provisional',   base.es_provisional,
        'en_espera_qc',     base.en_espera_qc,
        'fuente',           base.fuente,
        'verificado',       base.verificado
      )
      ORDER BY base.fecha DESC, base.horas_del_dia DESC
    ),
    '[]'::jsonb
  )
  FROM base
$function$;

COMMENT ON FUNCTION public.get_podio_daily(integer) IS
  'Horas diarias del podio. Devuelve solo las columnas que consume la pagina (el bundle lee 5 campos); el payload completo son 11 MB y hacia que la pagina tardara 14 s en cargar.';


-- ============================================================================
-- El cleanup que la pagina ejecuta ANTES de pedir los datos
-- ============================================================================
-- En el bundle, la carga empieza con  await W_()  (cleanup_completed_referrals)
-- y solo despues dispara el Promise.all de las demas RPC. Es decir: el cleanup
-- esta EN SERIE, y si se cuelga, la pagina no carga NADA.
--
-- Se cuelgo en produccion: la RPC devolvio 500 con "canceling statement due
-- to statement timeout" (el statement_timeout por defecto de la base son 2
-- minutos) y la pagina se quedo en "Loading..." durante esos 2 minutos.
--
-- El UPDATE en si es rapido (0,3 ms con hash semi join: 253 recruits contra
-- 184 filas de equipo). El problema es que hereda el statement_timeout de 2
-- minutos de la base, asi que cuando la base va cargada se queda esperando
-- dos minutos en vez de fallar rapido. Con 5 s falla en 5 s, la pagina lo
-- registra como warning y sigue cargando.
-- ============================================================================

ALTER FUNCTION public.cleanup_completed_referrals() SET statement_timeout TO '5s';
