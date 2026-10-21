-- ============================================================================
-- 0070_corregir_podio_calcular_semanal.sql
-- ============================================================================
-- ARREGLA LA RPC QUE RECALCULA LAS RACHAS SEMANALES
--
-- podio_calcular_semanal() estaba ROTA: al ejecutarse tiraba
--
--   ERROR: 42702: column reference "horas_aprobadas" is ambiguous
--   DETAIL: It could refer to either a PL/pgSQL variable or a table column.
--
-- La causa: la funcion declara RETURNS TABLE(..., horas_aprobadas numeric,
-- horas_en_espera_qc numeric, ...). Esos nombres son VARIABLES de salida de
-- PL/pgSQL, asi que dentro del RETURNING del INSERT las referencias sin
-- calificar a las columnas de la tabla podio_semanal son ambiguas entre la
-- variable y la columna. Por eso la funcion no podia ejecutarse y la tabla
-- podio_semanal se quedaba congelada en la ultima calculo que si funciono
-- (2026-10-15).
--
-- Consecuencia visible: la pagina https://bypsolutionsbpo.com/aitrainer/podio/
-- consume get_podio_semanal() y mostraba rachas semanales con seis dias de
-- atraso (para la semana que cierra el 18/10: 269,9 h cuando el daily real
-- tiene 952,8 h).
--
-- El arreglo califica las columnas del RETURNING con el nombre de la tabla
-- (podio_semanal.semana ya lo hacia; ahora las otras tres tambien).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.podio_calcular_semanal(p_semanas date[] DEFAULT NULL::date[])
 RETURNS TABLE(semana_procesada date, agentes integer, horas_aprobadas numeric, horas_en_espera_qc numeric, agentes_con_dato_qc integer)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  WITH cierres AS (
    -- El domingo de CIERRE de cada semana con datos. Sin este filtro, cada dia
    -- con filas abria una "semana" y se generaban 45 snapshots en vez de 7.
    -- Los domingos cierran su PROPIA semana; el resto se proyecta al proximo
    -- domingo: EXTRACT(ISODOW) da 1=lunes..7=domingo, asi que 7 - dow + 7.
    SELECT DISTINCT
           CASE WHEN EXTRACT(ISODOW FROM d.fecha) = 7
                THEN d.fecha
                ELSE d.fecha + (7 - EXTRACT(ISODOW FROM d.fecha)::INTEGER) + 7
           END AS cierre
    FROM public.daily_podio d
    WHERE (p_semanas IS NULL
           OR d.fecha = ANY (p_semanas)
           OR (CASE WHEN EXTRACT(ISODOW FROM d.fecha) = 7
                    THEN d.fecha
                    ELSE d.fecha + (7 - EXTRACT(ISODOW FROM d.fecha)::INTEGER) + 7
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
      podio_semanal.dias_registrados,
      podio_semanal.horas_aprobadas,
      podio_semanal.horas_en_espera_qc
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
$function$
