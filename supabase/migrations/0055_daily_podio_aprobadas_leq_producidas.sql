-- ============================================================================
-- 0055_daily_podio_aprobadas_leq_producidas.sql
-- Reglas de integridad para daily_podio:
--   1. horas_aprobadas_dia <= horas_del_dia (no se puede aprobar más de lo
--      producido en un día).
--   2. horas_aprobadas_dia >= 0 cuando no es null.
-- ============================================================================

ALTER TABLE public.daily_podio
  ADD CONSTRAINT chk_daily_podio_aprobadas_leq_producidas
  CHECK (horas_aprobadas_dia IS NULL OR horas_aprobadas_dia <= horas_del_dia);

ALTER TABLE public.daily_podio
  ADD CONSTRAINT chk_daily_podio_aprobadas_no_negativas
  CHECK (horas_aprobadas_dia IS NULL OR horas_aprobadas_dia >= (0)::numeric);

COMMENT ON CONSTRAINT chk_daily_podio_aprobadas_leq_producidas ON public.daily_podio IS
  'Las horas aprobadas de un día no pueden exceder las horas producidas de ese mismo día.';

COMMENT ON CONSTRAINT chk_daily_podio_aprobadas_no_negativas ON public.daily_podio IS
  'Las horas aprobadas de un día no pueden ser negativas.';
