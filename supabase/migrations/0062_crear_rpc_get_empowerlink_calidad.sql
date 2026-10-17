-- ============================================================================
-- 0062_crear_rpc_get_empowerlink_calidad.sql
-- RPC SECURITY DEFINER para leer empowerlink_calidad desde el frontend (rol anon).
-- La tabla puede tener RLS; esta función saltea RLS ejecutando con privilegios
-- del dueño. Devuelve las fichas de calidad de los últimos p_dias días,
-- opcionalmente filtradas por contexto (empresa/contexto de la persona).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_empowerlink_calidad(
  p_contexto text DEFAULT NULL,
  p_dias     integer DEFAULT 14
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  fecha_desde date;
  resultado   jsonb;
BEGIN
  SELECT (max(creado_at)::date - (p_dias - 1)) INTO fecha_desde
  FROM public.empowerlink_calidad;

  SELECT jsonb_agg(t ORDER BY t.creado_at DESC, t.nombre)
  INTO resultado
  FROM (
    SELECT
      data_id,
      nombre,
      categoria,
      avisos_numero,
      avisos_limite,
      aviso_expira,
      aviso_cliente,
      detalle_mejora,
      tendencia,
      contexto,
      creado_at
    FROM public.empowerlink_calidad
    WHERE creado_at::date >= fecha_desde
      AND (p_contexto IS NULL OR contexto = p_contexto)
    ORDER BY creado_at DESC, nombre
  ) t;

  RETURN COALESCE(resultado, '[]'::jsonb);
END;
$$;

ALTER FUNCTION public.get_empowerlink_calidad(text, integer)
  SET statement_timeout = '60s';

COMMENT ON FUNCTION public.get_empowerlink_calidad(text, integer) IS
  'Lee empowerlink_calidad para el frontend con rol anon. SECURITY DEFINER para saltar RLS.';
