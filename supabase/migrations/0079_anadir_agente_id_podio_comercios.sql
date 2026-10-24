-- ============================================================================
-- Migration 0079 — agente_id en podio_comercios
-- ============================================================================
-- Cada agente (nombre) tiene su propio agente_id. Varios agentes pueden
-- compartir el mismo empresa_id (una empresa tiene varios agentes).
--
-- El scraper unificado (D:\sincronizador\unified_scraper.js, funcion
-- procesarComercios) reusa el id que ya exista en Supabase para ese nombre;
-- si no existe, genera uno deterministico (UUID v5) y lo escribe en la tabla
-- para futuras corridas. El empresa_id sigue la misma regla (reusa o genera).
-- ============================================================================

ALTER TABLE public.podio_comercios
  ADD COLUMN IF NOT EXISTS agente_id TEXT;

CREATE INDEX IF NOT EXISTS idx_podio_comercios_agente_id
  ON public.podio_comercios (agente_id);

COMMENT ON COLUMN public.podio_comercios.agente_id IS
  'Identificador unico del agente (nombre). Varios agentes pueden compartir el mismo empresa_id. Generado y mantenido por el scraper unificado.';
