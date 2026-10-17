-- ============================================================================
-- 0054_fix_statement_timeout_get_podio_daily.sql
-- PostgREST aplica statement_timeout más corto al rol anon (~3s) que al
-- rol servicio. get_podio_daily es SECURITY DEFINER pero el límite se aplica
-- por conexión de PostgREST, no por rol de ejecución de la función.
-- Forzamos un statement_timeout generoso dentro de la función para que
-- las peticiones desde el frontend (anon key) no fallen.
-- ============================================================================

ALTER FUNCTION public.get_podio_daily(integer)
  SET statement_timeout = '60s';

-- También por si acaso, para get_podio_semanal y get_podio_semanal_resumen
-- que también devuelven jsonb y podrían sufrir lo mismo.
ALTER FUNCTION public.get_podio_semanal(integer, text)
  SET statement_timeout = '60s';

ALTER FUNCTION public.get_podio_semanal_resumen(integer)
  SET statement_timeout = '60s';

COMMENT ON FUNCTION public.get_podio_daily(integer) IS
  'get_podio_daily con statement_timeout=60s para evitar timeouts del rol anon de PostgREST.';
