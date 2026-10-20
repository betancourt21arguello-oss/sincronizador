-- =============================================================================
-- Migration 0064 — Enriquecer podio_comercios: ID del negocio + métricas 14d
-- =============================================================================
-- El scraper unificado (unified_scraper.js, procesarComercios) ahora extrae el
-- ID (UUID) del negocio desde el dropdown de EmpowerLink y las métricas del
-- resumen de 14 días (total, promedio, mejor día). Se añaden columnas para
-- guardarlas. Idempotente.
-- =============================================================================

ALTER TABLE public.podio_comercios
  ADD COLUMN IF NOT EXISTS empresa_id           TEXT,
  ADD COLUMN IF NOT EXISTS total_horas          NUMERIC(8, 2),
  ADD COLUMN IF NOT EXISTS promedio_14d         NUMERIC(6, 2),
  ADD COLUMN IF NOT EXISTS mejor_dia_horas     NUMERIC(6, 2),
  ADD COLUMN IF NOT EXISTS mejor_dia_fecha      DATE,
  ADD COLUMN IF NOT EXISTS dias_con_produccion  INTEGER,
  ADD COLUMN IF NOT EXISTS periodo_dias        INTEGER,
  ADD COLUMN IF NOT EXISTS periodo_total_horas  NUMERIC(8, 2);

CREATE INDEX IF NOT EXISTS idx_podio_comercios_empresa_id
  ON public.podio_comercios (empresa_id);

-- Recrear la RPC para exponer las nuevas columnas al frontend (anon).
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
      empresa_id,
      vista,
      medida,
      horas_del_dia,
      horas_por_dia,
      frente_al_resto,
      clasificacion,
      total_horas,
      promedio_14d,
      mejor_dia_horas,
      mejor_dia_fecha,
      dias_con_produccion,
      periodo_dias,
      periodo_total_horas,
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
