-- =============================================================================
-- Migration 0006 — Enriquecer daily_podio con métricas diarias reales
-- =============================================================================
-- Hallazgos del análisis del HTML real del "Ranking de su gente" (81 personas):
--
-- 1) El tooltip del sparkline ("2,2 h") es la MÁXIMA precisión que expone el
--    sitio (1 decimal). La geometría del <polyline> se dibuja a partir de ese
--    valor YA redondeado, con escala propia por fila (~1,5–2,0 px/h); no
--    permite recuperar decimales adicionales sin inventarlos.
--    → horas_del_dia conserva la precisión real del origen.
--
-- 2) "Horas por día" y "Frente al resto" NO son valores diarios: son promedios
--    y ratios de TODO el periodo. Repetirlos en las 14 filas sugería que ese
--    era el valor de cada día. Se documenta y se añaden las métricas diarias
--    reales calculadas.
--
-- 3) La nota "X h en N días" es el total histórico de la persona en una
--    ventana variable (2 a 26 días según su ingreso). No se capturaba.
--
-- 4) El sitio no expone la MEDIANA DIARIA del equipo (solo un ratio
--    acumulado de periodo). Con ella se obtienen ratio, delta y rank por día.
--
-- 5) El último día suele estar en 0,0 h para todo el equipo porque la
--    producción del día aún no se transcribe. Se marca como provisional para
--    no leerlo como "cero producción".
-- =============================================================================

-- --- 1) Métricas del periodo que antes se perdían ---
ALTER TABLE public.daily_podio
  ADD COLUMN IF NOT EXISTS periodo_dias         INTEGER,      -- "en N días"
  ADD COLUMN IF NOT EXISTS periodo_total_horas  NUMERIC(6,2),  -- "X h en N días"
  ADD COLUMN IF NOT EXISTS total_14d            NUMERIC(7,2),  -- total ventana 14d
  ADD COLUMN IF NOT EXISTS mejor_dia_14d        NUMERIC(5,2),  -- mejor día de la ventana
  ADD COLUMN IF NOT EXISTS nota_perfil          TEXT,          -- "con el celular desde el 11 sep"
  ADD COLUMN IF NOT EXISTS suma_ventana_14d     NUMERIC(7,2),  -- suma calculada de los 14 días
  ADD COLUMN IF NOT EXISTS promedio_ventana_14d NUMERIC(5,2),  -- promedio calculado
  ADD COLUMN IF NOT EXISTS dias_con_produccion  SMALLINT;      -- días con horas > 0

-- --- 2) Métricas diarias calculadas sobre el equipo completo ---
ALTER TABLE public.daily_podio
  ADD COLUMN IF NOT EXISTS mediana_equipo_dia   NUMERIC(6,2),
  ADD COLUMN IF NOT EXISTS ratio_vs_mediana_dia NUMERIC(8,2),
  ADD COLUMN IF NOT EXISTS delta_vs_mediana_dia NUMERIC(6,2),
  ADD COLUMN IF NOT EXISTS rank_dia             INTEGER,
  ADD COLUMN IF NOT EXISTS total_equipo_dia     NUMERIC(9,2);

-- --- 3) Calidad del dato y trazabilidad ---
ALTER TABLE public.daily_podio
  ADD COLUMN IF NOT EXISTS capturado_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS es_provisional BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS fuente         TEXT NOT NULL DEFAULT 'empowerlink_ranking';

-- Índices para las consultas por día (mediana, rank) y por persona
CREATE INDEX IF NOT EXISTS idx_daily_podio_fecha_rank
  ON public.daily_podio (fecha, horas_del_dia DESC);

COMMENT ON COLUMN public.daily_podio.horas_del_dia IS
  'Horas del día según el tooltip del sitio. Precisión real del origen: 1 decimal.';
COMMENT ON COLUMN public.daily_podio.horas_por_dia IS
  'PROMEDIO DE PERIODO del sitio, NO un valor diario. Para el promedio de la ventana 14d ver promedio_ventana_14d.';
COMMENT ON COLUMN public.daily_podio.frente_al_resto IS
  'RATIO DE PERIODO del sitio, NO diario. Para el ratio diario real ver ratio_vs_mediana_dia.';
COMMENT ON COLUMN public.daily_podio.periodo_dias IS
  'Días del periodo histórico del sitio (variable: 2 a 26 días según ingreso).';
COMMENT ON COLUMN public.daily_podio.mediana_equipo_dia IS
  'Mediana de horas de todo el equipo ese día. Calculada aquí, no provista por el sitio.';
COMMENT ON COLUMN public.daily_podio.rank_dia IS
  'Posición de la persona ese día; 1 = más horas. Los empates comparten posición.';
COMMENT ON COLUMN public.daily_podio.es_provisional IS
  'true si el día aún no consolidó producción (habitualmente el día en curso).';
COMMENT ON COLUMN public.daily_podio.capturado_at IS
  'Momento en que se leyó el valor del sitio.';


-- =============================================================================
-- Recálculo de métricas diarias (mediana, ratio, delta, rank)
-- =============================================================================
-- Se calcula en Postgres para que los datos sean internamente consistentes y
-- se auto-corrijan: cuando entra un día nuevo en la ventana de 14 días, las
-- filas de días anteriores se recalculan con el equipo completo, sin depender
-- de lo que el scraper haya guardado en corridas previas.
-- Invocación desde el scraper: supabase.rpc('podio_recalcular', { p_fechas: [...] })
-- =============================================================================
-- IMPORTANTE: las columnas de salida NO se llaman "fecha"/"filas" porque en
-- PL/pgSQL un OUT parameter con el mismo nombre que una columna vuelve
-- ambigua cualquier referencia sin calificar dentro de la función.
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
  -- Sin fechas explícitas, recalcular todas las presentes en la tabla.
  v_fechas := COALESCE(p_fechas, ARRAY(SELECT DISTINCT d.fecha FROM public.daily_podio d));

  FOREACH v_objetivo IN ARRAY v_fechas LOOP
    -- 1) Mediana y total del equipo de ese día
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
                                -- El cast a NUMERIC es obligatorio: percentile_cont
                                -- devuelve double precision y en Postgres
                                -- round(double precision, integer) NO existe.
                                WHEN s.mediana > 0
                                  THEN ROUND((d.horas_del_dia / s.mediana)::NUMERIC, 2)
                                ELSE NULL
                              END,
        delta_vs_mediana_dia = d.horas_del_dia - ROUND(s.mediana::NUMERIC, 2)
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

COMMENT ON FUNCTION public.podio_recalcular(DATE[]) IS
  'Recalcula mediana, ratio, delta y rank por día para todo el equipo. Con null recalcula todas las fechas.';

-- La key del scraper es de servicio, pero se otorgan los tres roles por si
-- el proyecto usa la anon key para solo-lectura.
GRANT EXECUTE ON FUNCTION public.podio_recalcular(DATE[]) TO anon, authenticated, service_role;

-- =============================================================================
-- Vista de conveniencia: el podio del último día con métricas diarias reales
-- =============================================================================
CREATE OR REPLACE VIEW public.podio_hoy AS
SELECT
  d.nombre,
  d.fecha,
  d.horas_del_dia,
  d.rank_dia,
  d.mediana_equipo_dia,
  d.ratio_vs_mediana_dia,
  d.delta_vs_mediana_dia,
  d.promedio_ventana_14d,
  d.horas_por_dia   AS promedio_periodo_sitio,
  d.frente_al_resto AS ratio_periodo_sitio,
  d.clasificacion,
  d.es_provisional
FROM public.daily_podio d
WHERE d.fecha = (SELECT MAX(fecha) FROM public.daily_podio);

-- =============================================================================
-- Resumen por persona: una fila por persona, lista para reportes
-- =============================================================================
CREATE OR REPLACE VIEW public.podio_resumen_personas AS
SELECT
  nombre,
  COUNT(*)                                   AS dias_registrados,
  SUM(horas_del_dia)                         AS horas_total,
  ROUND(AVG(horas_del_dia), 2)               AS horas_promedio,
  MAX(horas_del_dia)                         AS mejor_dia,
  MIN(horas_del_dia)                         AS peor_dia,
  COUNT(*) FILTER (WHERE horas_del_dia > 0)  AS dias_con_produccion,
  COUNT(*) FILTER (WHERE horas_del_dia = 0)  AS dias_en_cero,
  MIN(fecha)                                 AS primera_fecha,
  MAX(fecha)                                 AS ultima_fecha,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE horas_del_dia > 0) / NULLIF(COUNT(*), 0),
    1
  )                                          AS pct_dias_activos
FROM public.daily_podio
GROUP BY nombre;

-- =============================================================================
-- Evolución diaria del equipo: una fila por día
-- =============================================================================
CREATE OR REPLACE VIEW public.podio_evolucion_diaria AS
SELECT
  fecha,
  COUNT(*)                                    AS personas,
  SUM(horas_del_dia)                          AS horas_totales,
  ROUND(AVG(horas_del_dia), 2)                AS horas_promedio,
  ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY horas_del_dia)::NUMERIC, 2) AS mediana,
  MAX(horas_del_dia)                          AS maximo,
  COUNT(*) FILTER (WHERE horas_del_dia > 0)   AS personas_con_produccion,
  COUNT(*) FILTER (WHERE horas_del_dia = 0)   AS personas_en_cero
FROM public.daily_podio
GROUP BY fecha;
