-- ============================================================================
-- 0061_fix_rpc_get_podio_comercios_tipo_fecha.sql
-- Corrige la comparacion fecha >= fecha_desde (date vs text) en
-- get_podio_comercios agregando un cast ::date. Idempotente (CREATE OR REPLACE).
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

ALTER FUNCTION public.get_podio_comercios(text, text, integer)
  SET statement_timeout = '60s';

COMMENT ON FUNCTION public.get_podio_comercios(text, text, integer) IS
  'Lee podio_comercios (vista empresa) para el frontend con rol anon. SECURITY DEFINER para saltar RLS. Fecha con cast ::date.';
