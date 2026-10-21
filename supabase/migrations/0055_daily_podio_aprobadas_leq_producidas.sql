-- ============================================================================
-- 0055_daily_podio_aprobadas_leq_producidas.sql
-- ============================================================================
-- Reglas de integridad para daily_podio:
--   1. horas_aprobadas_dia >= 0 cuando no es null.
--
-- NOTA (corregido por 0066): la regla "horas_aprobadas_dia <= horas_del_dia"
-- se elimino porque el portal la incumple por definicion.
--
-- "Aprobadas" son las horas aprobadas ESE dia, y pueden ser de trabajo de dias
-- anteriores: 439 de 6193 filas (7,1%) tienen aprobadas > producidas, y 229 de
-- esas caen en la ventana de 14 dias que unified_scraper.js reescribe cada hora.
-- Con la constraint puesta, ademas de ser falsa, esos upserts fallarian y las
-- horas aprobadas dejarian de guardarse.
--
-- Ver 0066_alinear_reglas_daily_podio.sql, que deja los nombres de las
-- constraints iguales a los de este archivo.
-- ============================================================================

ALTER TABLE public.daily_podio
  DROP CONSTRAINT IF EXISTS chk_daily_podio_aprobadas_leq_producidas;

ALTER TABLE public.daily_podio
  DROP CONSTRAINT IF EXISTS chk_daily_podio_aprobadas;

ALTER TABLE public.daily_podio
  ADD CONSTRAINT chk_daily_podio_aprobadas_no_negativas
  CHECK (horas_aprobadas_dia IS NULL OR horas_aprobadas_dia >= (0)::numeric);

COMMENT ON CONSTRAINT chk_daily_podio_aprobadas_no_negativas ON public.daily_podio IS
  'Las horas aprobadas de un día no pueden ser negativas.';
