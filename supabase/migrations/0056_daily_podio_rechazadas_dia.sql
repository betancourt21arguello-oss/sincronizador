-- ============================================================================
-- 0056_daily_podio_rechazadas_dia.sql
-- Agrega columna de horas rechazadas por día a daily_podio
-- ============================================================================

ALTER TABLE public.daily_podio
  ADD COLUMN IF NOT EXISTS horas_rechazadas_dia numeric(6, 2) null;

ALTER TABLE public.daily_podio
  ADD CONSTRAINT chk_daily_podio_rechazadas_no_negativas
  CHECK (horas_rechazadas_dia IS NULL OR horas_rechazadas_dia >= (0)::numeric);

CREATE INDEX IF NOT EXISTS idx_daily_podio_fecha_rechazadas
  ON public.daily_podio (fecha) WHERE (horas_rechazadas_dia IS NOT NULL);

COMMENT ON COLUMN public.daily_podio.horas_rechazadas_dia IS
  'Horas rechazadas (no aprobadas) de ese día, extraídas del ranking "No aprobadas" de EmpowerLink.';
