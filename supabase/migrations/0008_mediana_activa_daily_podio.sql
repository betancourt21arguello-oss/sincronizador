-- =============================================================================
-- Migration 0008 — Mediana activa: hacer útil el ratio diario
-- =============================================================================
-- Problema detectado al validar los datos: en 12 de los 14 días, más de la
-- mitad del equipo tiene 0,0 h (61 de 81 el 25 sep, 81 de 81 el 19 y 24).
-- Por eso mediana_equipo_dia queda en 0 y ratio_vs_mediana_dia en NULL en las
-- 1134 filas: dividir por una mediana de 0 no tiene sentido.
--
-- La mediana de todo el equipo no es una referencia útil cuando la mayoría no
-- produjo. Se agrega la MEDIANA ACTIVA: la mediana solo entre quienes sí
-- produjeron producción ese día. Ese es el valor con el que realmente se puede
-- comparar a una persona.
--
-- No reemplaza la mediana general: ambas se conservan porque responden
-- preguntas distintas (cómo está el equipo en conjunto vs. cómo rinde quien
-- trabajó).
-- =============================================================================

ALTER TABLE public.daily_podio
  ADD COLUMN IF NOT EXISTS mediana_activa_dia        NUMERIC(6,2),
  ADD COLUMN IF NOT EXISTS ratio_vs_mediana_activa_dia NUMERIC(8,2),
  ADD COLUMN IF NOT EXISTS personas_activas_dia      INTEGER;

COMMENT ON COLUMN public.daily_podio.mediana_equipo_dia IS
  'Mediana de horas de TODO el equipo ese día. Suele ser 0 porque la mayoría no produce ningún día.';
COMMENT ON COLUMN public.daily_podio.ratio_vs_mediana_dia IS
  'Ratio frente a la mediana de todo el equipo. NULL cuando esa mediana es 0 (la mayoría no produjo).';
COMMENT ON COLUMN public.daily_podio.mediana_activa_dia IS
  'Mediana solo entre quienes SÍ produjeron ese día. Es la referencia útil para comparar personas.';
COMMENT ON COLUMN public.daily_podio.ratio_vs_mediana_activa_dia IS
  'Ratio de las horas de la persona frente a la mediana de quienes produjeron. 0 = no produjo ese día.';
COMMENT ON COLUMN public.daily_podio.personas_activas_dia IS
  'Cuántas personas produjeron producción ese día (base de la mediana activa).';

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
    -- 1) Estadísticas del día: equipo completo y solo quienes produjeron
    WITH stats AS (
      SELECT
        percentile_cont(0.5) WITHIN GROUP (ORDER BY d.horas_del_dia) AS mediana,
        SUM(d.horas_del_dia)                                         AS total,
        COUNT(*) FILTER (WHERE d.horas_del_dia > 0)                  AS activas,
        -- Mediana entre quienes sí produjeron (NULL si nadie produjo)
        percentile_cont(0.5) WITHIN GROUP (ORDER BY d.horas_del_dia)
          FILTER (WHERE d.horas_del_dia > 0)                          AS mediana_activa
      FROM public.daily_podio d
      WHERE d.fecha = v_objetivo
    )
    UPDATE public.daily_podio d
    SET mediana_equipo_dia   = ROUND(s.mediana::NUMERIC, 2),
        total_equipo_dia     = s.total,
        ratio_vs_mediana_dia = CASE
                                WHEN s.mediana > 0
                                  THEN ROUND((d.horas_del_dia / s.mediana)::NUMERIC, 2)
                                ELSE NULL
                              END,
        delta_vs_mediana_dia = d.horas_del_dia - ROUND(s.mediana::NUMERIC, 2),
        personas_activas_dia = s.activas,
        mediana_activa_dia   = CASE
                                WHEN s.mediana_activa IS NOT NULL
                                  THEN ROUND(s.mediana_activa::NUMERIC, 2)
                                ELSE NULL
                              END,
        ratio_vs_mediana_activa_dia = CASE
                                WHEN s.mediana_activa > 0
                                  THEN ROUND((d.horas_del_dia / s.mediana_activa)::NUMERIC, 2)
                                ELSE NULL
                              END
    FROM stats s
    WHERE d.fecha = v_objetivo;

    -- 2) Posición del día (1 = más horas; empates comparten posición)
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

-- Quitar la vista para recrearla con las columnas nuevas
DROP VIEW IF EXISTS public.podio_hoy;
CREATE VIEW public.podio_hoy AS
SELECT
  d.nombre,
  d.fecha,
  d.horas_del_dia,
  d.rank_dia,
  d.personas_activas_dia,
  d.mediana_equipo_dia,
  d.mediana_activa_dia,
  d.ratio_vs_mediana_activa_dia,
  d.delta_vs_mediana_dia,
  d.promedio_ventana_14d,
  d.horas_por_dia   AS promedio_periodo_sitio,
  d.frente_al_resto AS ratio_periodo_sitio,
  d.clasificacion,
  d.es_provisional
FROM public.daily_podio d
WHERE d.fecha = (SELECT MAX(fecha) FROM public.daily_podio);

-- Comprobación: SELECT * FROM public.podio_recalcular(NULL);
