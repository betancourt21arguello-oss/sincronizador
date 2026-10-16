-- =============================================================================
-- Migration 0012 — Tabla podio_comercios para "Gente de sus empresas"
-- =============================================================================
-- Almacena las métricas diarias del ranking por persona para la vista
-- "Gente de sus empresas" (data-rankvista="empresa"), tanto en medida
-- "Producidas" (data-rankmedida="prod") como "Aprobadas"
-- (data-rankmedida="apr").
--
-- Cada persona genera hasta 14 filas (una por fecha del sparkline).
-- Clave primaria compuesta (fecha, nombre, vista, medida) para mantener
-- el histórico acumulativo día a día sin sobrescribir el pasado.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.podio_comercios (
  -- Fecha correspondiente a la métrica diaria (YYYY-MM-DD)
  fecha            DATE NOT NULL,

  -- Nombre de la persona (normalizado, sin distintivo de posición)
  nombre           TEXT NOT NULL,

  -- Vista del ranking: 'directo' (su gente directa) o 'empresa' (gente de sus empresas)
  vista            TEXT NOT NULL CHECK (vista IN ('directo', 'empresa')),

  -- Medida: 'prod' (producidas) o 'apr' (aprobadas)
  medida           TEXT NOT NULL CHECK (medida IN ('prod', 'apr')),

  -- Horas producidas/registradas en este día específico (sparkline)
  horas_del_dia    NUMERIC(6, 2) NOT NULL DEFAULT 0.0,

  -- Métricas resumen del ranking visibles en la tabla
  horas_por_dia    TEXT,
  frente_al_resto  TEXT,
  clasificacion    TEXT,

  -- Metadatos de auditoría
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Clave primaria compuesta: una fila por persona por fecha, vista y medida
  PRIMARY KEY (fecha, nombre, vista, medida)
);

-- Índices para consultas eficientes
CREATE INDEX IF NOT EXISTS idx_podio_comercios_fecha ON public.podio_comercios (fecha);
CREATE INDEX IF NOT EXISTS idx_podio_comercios_nombre ON public.podio_comercios (nombre);
CREATE INDEX IF NOT EXISTS idx_podio_comercios_vista_medida ON public.podio_comercios (vista, medida);
CREATE INDEX IF NOT EXISTS idx_podio_comercios_fecha_nombre ON public.podio_comercios (fecha, nombre);

-- Trigger para updated_at automático
CREATE OR REPLACE FUNCTION public.set_updated_at_podio_comercios()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_set_updated_at_podio_comercios
  ON public.podio_comercios;

CREATE TRIGGER trg_set_updated_at_podio_comercios
  BEFORE INSERT OR UPDATE
  ON public.podio_comercios
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_podio_comercios();

-- Comentarios explicativos
COMMENT ON TABLE public.podio_comercios IS
  'Métricas diarias de producción por persona para "Gente de sus empresas". Vista empresa, medidas prod y apr. Acumula histórico día a día.';
COMMENT ON COLUMN public.podio_comercios.fecha IS 'Fecha del día correspondiente (YYYY-MM-DD).';
COMMENT ON COLUMN public.podio_comercios.nombre IS 'Nombre completo de la persona.';
COMMENT ON COLUMN public.podio_comercios.vista IS 'Vista del ranking: directo o empresa.';
COMMENT ON COLUMN public.podio_comercios.medida IS 'Medida del ranking: prod (producidas) o apr (aprobadas).';
COMMENT ON COLUMN public.podio_comercios.horas_del_dia IS 'Horas registradas ese día en el sparkline.';
COMMENT ON COLUMN public.podio_comercios.horas_por_dia IS 'Promedio de horas por día del periodo.';
COMMENT ON COLUMN public.podio_comercios.frente_al_resto IS 'Rendimiento comparativo frente a la mediana.';
COMMENT ON COLUMN public.podio_comercios.clasificacion IS 'Etiqueta de clasificación (ej: Bajo el resto).';