-- =============================================================================
-- Migration 0005 — Tabla daily_podio para Ranking de su gente
-- =============================================================================
-- Almacena las métricas diarias del ranking por persona extraídas del dashboard.
-- Cada persona tiene 14 días en el sparkline; cada día se guarda como una fila
-- con clave primaria compuesta (fecha, nombre).
-- Al correr diariamente y actualizar con ON CONFLICT (fecha, nombre), se mantiene
-- el histórico completo de fechas pasadas aunque salgan de la ventana de 14 días.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.daily_podio (
  -- Fecha correspondiente a la métrica diaria (YYYY-MM-DD)
  fecha            DATE NOT NULL,

  -- Nombre de la persona (mismo formato que equipo_empowerlink.nombre)
  nombre           TEXT NOT NULL,

  -- Horas producidas/registradas en este día específico (extraídas del sparkline)
  horas_del_dia    NUMERIC(6, 2) NOT NULL DEFAULT 0.0,

  -- Métricas resumen del ranking visibles en la tabla
  horas_por_dia    TEXT,        -- ej: "0,0 h", "1,7 h", "2,2 h"
  frente_al_resto  TEXT,        -- ej: "0,0 veces la mediana", "124,2 veces la mediana"
  clasificacion    TEXT,        -- ej: "Bajo el resto" (o vacío/NULL)

  -- Metadatos de auditoría
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Clave primaria compuesta: una fila por persona por fecha
  PRIMARY KEY (fecha, nombre)
);

-- Índices para consultas eficientes
CREATE INDEX IF NOT EXISTS idx_daily_podio_fecha ON public.daily_podio (fecha);
CREATE INDEX IF NOT EXISTS idx_daily_podio_nombre ON public.daily_podio (nombre);
CREATE INDEX IF NOT EXISTS idx_daily_podio_fecha_nombre ON public.daily_podio (fecha, nombre);

-- Trigger para updated_at automático (misma convención que 0002)
CREATE OR REPLACE FUNCTION public.set_updated_at_daily_podio()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Eliminar trigger previo (si existe) para evitar duplicados en re-ejecuciones
DROP TRIGGER IF EXISTS trg_set_updated_at_daily_podio
  ON public.daily_podio;

CREATE TRIGGER trg_set_updated_at_daily_podio
  BEFORE INSERT OR UPDATE
  ON public.daily_podio
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_daily_podio();

-- Comentarios explicativos
COMMENT ON TABLE public.daily_podio IS 'Métricas diarias de producción por persona (Ranking de su gente). Acumula histórico día a día.';
COMMENT ON COLUMN public.daily_podio.fecha IS 'Fecha del día correspondiente (YYYY-MM-DD).';
COMMENT ON COLUMN public.daily_podio.nombre IS 'Nombre completo de la persona.';
COMMENT ON COLUMN public.daily_podio.horas_del_dia IS 'Horas registradas ese día en el sparkline.';
COMMENT ON COLUMN public.daily_podio.horas_por_dia IS 'Promedio de horas por día del periodo.';
COMMENT ON COLUMN public.daily_podio.frente_al_resto IS 'Rendimiento comparativo frente a la mediana.';
COMMENT ON COLUMN public.daily_podio.clasificacion IS 'Etiqueta de clasificación (ej: Bajo el resto).';
