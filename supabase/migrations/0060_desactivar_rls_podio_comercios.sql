-- ============================================================================
-- 0060_desactivar_rls_podio_comercios.sql
-- La tabla podio_comercios tiene RLS sin politica de lectura para el rol anon,
-- por lo que un .from() directo con la clave anon devuelve 0 filas sin error.
-- El podio de empresas es publico (se muestra en la web), por lo que se
-- desactiva RLS para permitir lectura anonima directa. La RPC
-- get_podio_comercios (SECURITY DEFINER) creada en 0057 sigue funcionando
-- como fuente alternativa.
-- ============================================================================

ALTER TABLE public.podio_comercios DISABLE ROW LEVEL SECURITY;

-- Eliminar políticas existentes si las hubiera (idempotente)
DROP POLICY IF EXISTS "podio_comercios_select_anon" ON public.podio_comercios;
DROP POLICY IF EXISTS "podio_comercios_all_anon" ON public.podio_comercios;

COMMENT ON TABLE public.podio_comercios IS
  'RLS desactivado: lectura publica permitida para el podio de empresas.';
