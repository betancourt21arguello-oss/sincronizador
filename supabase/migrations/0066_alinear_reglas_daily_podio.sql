-- ============================================================================
-- 0066_alinear_reglas_daily_podio.sql
-- ============================================================================
-- POR QUE ESTA MIGRACION
--
-- La 0055 exigia dos cosas en daily_podio:
--
--   chk_daily_podio_aprobadas_leq_producidas  (aprobadas <= producidas)
--   chk_daily_podio_aprobadas_no_negativas    (aprobadas >= 0)
--
-- El segundo SI esta en la base, pero con otro nombre (chk_daily_podio_aprobadas).
-- El primero NUNCA se aplico, y aplicarlo ahora seria un error, no una mejora:
--
--   1) Falla al crearse: 439 de 6193 filas incumplen la regla (7,1%). Para que
--      la constraint entrara habria que recortar esas 439 filas, es decir,
--      mentir sobre lo que dijo el portal.
--
--   2) La regla es FALSA para estos datos: "Aprobadas" son las horas aprobadas
--      ESE dia y pueden ser de trabajo de dias anteriores. Ejemplo real del
--      portal: 2026-10-05, 56 de 285 filas con aprobadas > producidas
--      (Alejandra Rojas produjo 0 h y le aprobaron 0,4 h).
--
--   3) Rompe el scraper: 229 de esas 439 filas caen en la ventana de 14 dias
--      que unified_scraper.js reescribe cada hora. Con la constraint puesta,
--      esos upserts empezarian a fallar y las horas aprobadas dejarian de
--      guardarse sin avisar.
--
-- QUE HACE
--
--   1) Quita la regla de "aprobadas <= producidas" si alguien llego a aplicarla.
--   2) Deja la regla de no negativos con el nombre que espera el repo, para que
--      una base nueva y esta queden iguales.
--   3) Anade la misma proteccion para las otras dos columnas de horas.
--
-- NOTA: no se anade un techo de horas (<= 24): horas_rechazadas_dia tiene 16
-- filas por encima de 24 h (maximo 33,7) y esa constraint reventaria.
-- ============================================================================

-- 1) Fuera la regla que el portal incumple.
ALTER TABLE public.daily_podio
  DROP CONSTRAINT IF EXISTS chk_daily_podio_aprobadas_leq_producidas;

-- 2) Nombre estable para la regla de no negativos.
ALTER TABLE public.daily_podio
  DROP CONSTRAINT IF EXISTS chk_daily_podio_aprobadas;
ALTER TABLE public.daily_podio
  ADD CONSTRAINT chk_daily_podio_aprobadas_no_negativas
  CHECK (horas_aprobadas_dia IS NULL OR horas_aprobadas_dia >= (0)::numeric);

-- 3) Misma proteccion para las otras dos columnas de horas.
ALTER TABLE public.daily_podio
  DROP CONSTRAINT IF EXISTS chk_daily_podio_horas_no_negativas;
ALTER TABLE public.daily_podio
  ADD CONSTRAINT chk_daily_podio_horas_no_negativas
  CHECK (horas_del_dia IS NULL OR horas_del_dia >= (0)::numeric);

ALTER TABLE public.daily_podio
  DROP CONSTRAINT IF EXISTS chk_daily_podio_rechazadas_no_negativas;
ALTER TABLE public.daily_podio
  ADD CONSTRAINT chk_daily_podio_rechazadas_no_negativas
  CHECK (horas_rechazadas_dia IS NULL OR horas_rechazadas_dia >= (0)::numeric);
