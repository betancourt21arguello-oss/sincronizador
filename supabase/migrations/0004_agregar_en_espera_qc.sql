-- =============================================================================
-- Migration 0004 — Nueva métrica: En espera del QC
-- =============================================================================
-- La columna aparece en la tabla "Su equipo" del dashboard.  Se guarda como
-- TEXT para mantener la misma representación que las otras métricas.
-- La migración depende de 0001 (equipo_empowerlink) y 0003 (equipo_snapshot).
-- ADD COLUMN IF NOT EXISTS hace que la migración sea segura al ejecutarse de
-- nuevo en una base donde ya exista la columna.
-- =============================================================================

ALTER TABLE public.equipo_empowerlink
  ADD COLUMN IF NOT EXISTS en_espera_qc TEXT;

ALTER TABLE public.equipo_snapshot
  ADD COLUMN IF NOT EXISTS en_espera_qc TEXT;

-- Reemplazar la función para que los snapshots de pg_cron incluyan la métrica
-- nueva.  Las filas históricas que ya existen permanecen sin este dato.
CREATE OR REPLACE FUNCTION public.take_equipo_snapshot()
RETURNS VOID AS $$
BEGIN
  INSERT INTO public.equipo_snapshot
    (fecha, nombre, horas_aprobadas, en_espera_qc, no_aprobadas, supervisor, estado)
  SELECT
    (now() AT TIME ZONE 'America/Caracas')::date,
    nombre,
    horas_aprobadas,
    en_espera_qc,
    no_aprobadas,
    supervisor,
    flag AS estado
  FROM public.equipo_empowerlink
  -- ON CONFLICT (fecha, nombre) DO NOTHING → idempotente para el mismo día
  ON CONFLICT (fecha, nombre) DO NOTHING;
END;
$$ LANGUAGE plpgsql;
