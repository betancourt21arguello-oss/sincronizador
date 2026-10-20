-- ============================================================================
-- Migration: tabla agente_standby para persistencia de stand-by/play del reclutador
--
-- Contexto:
--   EquipoPreview mantiene stand-by solo en estado local (useState), se pierde
--   al recargar la pagina. Esta tabla almacena el estado de stand-by por
--   reclutador y agente, persistido en Supabase con RLS para que cada
--   reclutador solo lea/escriba sus propias filas.
--
--   Seguimos el patron de RPCs SECURITY DEFINER (rpc_toggle_headmount,
--   rpc_set_agente_estado) porque RLS bloquea escrituras directas con
--   recruiter-scoped auth.uid() desde el rol anon.
-- ============================================================================

-- 1) Tabla de stand-by por reclutador y agente
CREATE TABLE IF NOT EXISTS public.agente_standby (
  recruiter_id uuid NOT NULL REFERENCES public.recruiters(id) ON DELETE CASCADE,
  nombre text NOT NULL,
  activo boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recruiter_id, nombre)
);

-- 2) Habilitar RLS
ALTER TABLE public.agente_standby ENABLE ROW LEVEL SECURITY;

-- 3) Politica RLS: el reclutador autenticado solo lee/escribe sus propias filas
DROP POLICY IF EXISTS agente_standby_own_rows ON public.agente_standby;
CREATE POLICY agente_standby_own_rows ON public.agente_standby
  FOR ALL TO authenticated
  USING (recruiter_id = auth.uid())
  WITH CHECK (recruiter_id = auth.uid());

-- 4) RPC para leer el stand-by del reclutador autenticado
DROP FUNCTION IF EXISTS public.rpc_get_agente_standby();
CREATE FUNCTION public.rpc_get_agente_standby()
RETURNS TABLE (
  out_recruiter_id uuid,
  out_nombre text,
  out_activo boolean,
  out_updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  RETURN QUERY
    SELECT recruiter_id, nombre, activo, updated_at
    FROM public.agente_standby
    WHERE recruiter_id = auth.uid();
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_get_agente_standby() TO authenticated;

-- 5) RPC para activar/desactivar stand-by de un agente (upsert)
DROP FUNCTION IF EXISTS public.rpc_toggle_agente_standby(text, boolean);
CREATE FUNCTION public.rpc_toggle_agente_standby(
  p_nombre text,
  p_activo boolean
)
RETURNS TABLE (
  out_recruiter_id uuid,
  out_nombre text,
  out_activo boolean,
  out_updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  INSERT INTO public.agente_standby (recruiter_id, nombre, activo, updated_at)
  VALUES (v_uid, p_nombre, p_activo, now())
  ON CONFLICT (recruiter_id, nombre)
  DO UPDATE SET activo = p_activo, updated_at = now();

  RETURN QUERY
    SELECT recruiter_id, nombre, activo, updated_at
    FROM public.agente_standby
    WHERE recruiter_id = v_uid AND nombre = p_nombre;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_toggle_agente_standby(text, boolean) TO authenticated;
