-- ============================================================================
-- 0058_anadir_columna_empresa_podio_comercios.sql
-- La tabla podio_comercios no tiene columna empresa (el scraper guarda
-- nombre = "PersonaEmpresa" concatenado). Se añade la columna para poder
-- agrupar y filtrar por empresa en el podio de comercios.
-- ============================================================================

ALTER TABLE public.podio_comercios
  ADD COLUMN IF NOT EXISTS empresa TEXT;

CREATE INDEX IF NOT EXISTS idx_podio_comercios_empresa
  ON public.podio_comercios (empresa) TABLESPACE pg_default;

COMMENT ON COLUMN public.podio_comercios.empresa IS
  'Nombre de la empresa/comercio (extraído del nombre concatenado por el scraper).';
