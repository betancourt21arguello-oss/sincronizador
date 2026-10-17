-- =============================================================================
-- Migration 0007 — Corregir podio_recalcular: round(double, int) no existe
-- =============================================================================
-- Al ejecutar la 0006, la función podio_recalcular fallaba con:
--   "function round(double precision, integer) does not exist"
-- Causa: percentile_cont(0.5) devuelve double precision, por lo que
-- (horas_del_dia / mediana) es double precision, y en Postgres round() con
-- dos argumentos SOLO acepta numeric.
-- Las columnas y las vistas sí se crearon bien; solo la función quedaba
-- inutilizable, por eso las columnas calculadas quedaban en NULL.
-- Es idempotente: reemplaza la función con la versión corregida.
-- (La 0008 amplía esta misma función con la mediana activa.)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.podio_recalcular(p_fechas DATE[] DEFAULT NULL)
RETURNS TABLE (fecha_procesada DATE, filas_procesadas INTEGER)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_objetivo DATE;
  v_fechas  DATE[];
  v_filas   INTEGER;
BEGIN
  v_fechas := COALESCE(p_fechas, ARRAY(SELECT DISTINCT d.fecha FROM public.daily_podio d));

  FOREACH v_objetivo IN ARRAY v_fechas LOOP
    WITH stats AS (
      SELECT
        percentile_cont(0.5) WITHIN GROUP (ORDER BY d.horas_del_dia) AS mediana,
        SUM(d.horas_del_dia)                                         AS total
      FROM public.daily_podio d
      WHERE d.fecha = v_objetivo
    )
    UPDATE public.daily_podio d
    SET mediana_equipo_dia   = ROUND(s.mediana::NUMERIC, 2),
        total_equipo_dia     = s.total,
        ratio_vs_mediana_dia = CASE
                                -- Cast a NUMERIC obligatorio: percentile_cont
                                -- devuelve double precision y round(double, int)
                                -- no existe en Postgres.
                                WHEN s.mediana > 0
                                  THEN ROUND((d.horas_del_dia / s.mediana)::NUMERIC, 2)
                                ELSE NULL
                              END,
        delta_vs_mediana_dia = d.horas_del_dia - ROUND(s.mediana::NUMERIC, 2)
    FROM stats s
    WHERE d.fecha = v_objetivo;

    WITH r AS (
      SELECT d.nombre,
             RANK() OVER (ORDER BY d.horas_del_dia DESC) AS posicion
      FROM public.daily_podio d
      WHERE d.fecha = v_objetivo
    )
    UPDATE public.daily_podio d
    SET rank_dia = r.posicion
    FROM r
    WHERE d.fecha = v_objetivo
      AND d.nombre = r.nombre;

    SELECT COUNT(*) INTO v_filas FROM public.daily_podio d WHERE d.fecha = v_objetivo;

    fecha_procesada := v_objetivo;
    filas_procesadas := v_filas;
    RETURN NEXT;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.podio_recalcular(DATE[]) TO anon, authenticated, service_role;
