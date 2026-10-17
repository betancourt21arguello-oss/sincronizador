-- ============================================================================
-- 0057_crear_rpc_get_podio_comercios.sql
-- RPC SECURITY DEFINER para leer podio_comercios desde el frontend (rol anon).
-- La tabla tiene RLS habilitada sin política de lectura para anon, por lo que
-- un .from() directo devuelve 0 filas sin error. Esta función se ejecuta con
-- los privilegios del dueño (postgres) y puede leer la tabla aunque RLS la
-- bloquee para anon. Patrón idéntico a get_podio_daily / get_podio_mes.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_podio_comercios(
  p_empresa text DEFAULT NULL,
  p_medida  text DEFAULT 'prod',
  p_dias    integer DEFAULT 14
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  fecha_desde text;
  resultado   jsonb;
BEGIN
  -- Ventana de los últimos p_dias dias sobre la fecha mas reciente de la tabla
  SELECT to_char(max(fecha) - (p_dias - 1) * interval '1 day', 'YYYY-MM-DD')
  INTO fecha_desde
  FROM public.podio_comercios;

  SELECT jsonb_agg(t ORDER BY t.fecha, t.nombre)
  INTO resultado
  FROM (
    SELECT
      fecha,
      nombre,
      empresa,
      vista,
      medida,
      horas_del_dia,
      horas_por_dia,
      frente_al_resto,
      clasificacion,
      created_at,
      updated_at
    FROM public.podio_comercios
    WHERE vista = 'empresa'
      AND medida = p_medida
      AND fecha >= fecha_desde::date
      AND (p_empresa IS NULL OR empresa = p_empresa)
    ORDER BY fecha, nombre
  ) t;

  RETURN COALESCE(resultado, '[]'::jsonb);
END;
$$;

-- PostgREST aplica statement_timeout mas corto al rol anon (~3s). Forzamos 60s.
ALTER FUNCTION public.get_podio_comercios(text, text, integer)
  SET statement_timeout = '60s';

COMMENT ON FUNCTION public.get_podio_comercios(text, text, integer) IS
  'Lee podio_comercios (vista empresa) para el frontend con rol anon. SECURITY DEFINER para saltar RLS.';
