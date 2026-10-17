-- =============================================================================
-- Migration 0013 — Tabla empowerlink_calidad para monitoreo de calidad
-- =============================================================================
-- Almacena todos los datos de la pestaña "Calidad de su gente" (h3),
-- uno por ficha (article.cq-ficha). Cada ficha representa a una persona
-- con su categoría (alto / nuevo / empeorando), avisos del cliente y
-- detalles de mejora.
--
-- Clave primaria: data_id (atributo data-cqp del artículo).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.empowerlink_calidad (
  -- Identificador único de la ficha en el portal (data-cqp)
  data_id          TEXT NOT NULL,

  -- Nombre de la persona (cq-f-nom)
  nombre           TEXT NOT NULL,

  -- Categoría de la píldora de estado (ej: "Alto", "Nuevo · 10 oct", "Empeorando")
  categoria        TEXT,

  -- Número de avisos del cliente (cq-med: "Aviso 3 de 5")
  avisos_numero    INTEGER,

  -- Límite de avisos antes de llegar al tope
  avisos_limite    INTEGER,

  -- Fecha en que deja de contar el aviso más antiguo (cq-nw, ej: "12 ene 2027")
  aviso_expira     DATE,

  -- Texto del aviso del cliente (cq-decir > k > q)
  aviso_cliente    TEXT,

  -- Detalle adicional de mejora (cq-decir-mas)
  detalle_mejora   TEXT,

  -- Estado de tendencia (empeorando / mejora / estable)
  tendencia        TEXT,

  -- Contexto de la persona (cq-f-ctx > cq-sep-i, ej: "Gente directa")
  contexto         TEXT,

  -- HTML crudo de la ficha para trazabilidad completa
  html_crudo       TEXT,

  -- Metadatos de auditoría
  creado_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Clave primaria: una fila por ficha del portal
  PRIMARY KEY (data_id)
);

-- Índices para consultas eficientes
CREATE INDEX IF NOT EXISTS idx_empowerlink_calidad_nombre ON public.empowerlink_calidad (nombre);
CREATE INDEX IF NOT EXISTS idx_empowerlink_calidad_categoria ON public.empowerlink_calidad (categoria);
CREATE INDEX IF NOT EXISTS idx_empowerlink_calidad_creado_at ON public.empowerlink_calidad (creado_at);

-- Trigger para actualizado_at automático
CREATE OR REPLACE FUNCTION public.set_updated_at_empowerlink_calidad()
RETURNS TRIGGER AS $$
BEGIN
  NEW.actualizado_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_set_updated_at_empowerlink_calidad
  ON public.empowerlink_calidad;

CREATE TRIGGER trg_set_updated_at_empowerlink_calidad
  BEFORE INSERT OR UPDATE
  ON public.empowerlink_calidad
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_empowerlink_calidad();

-- Comentarios explicativos
COMMENT ON TABLE public.empowerlink_calidad IS
  'Datos de la pestaña "Calidad de su gente": una fila por ficha (article.cq-ficha) con categoría, avisos, detalles de mejora y HTML crudo.';
COMMENT ON COLUMN public.empowerlink_calidad.data_id IS 'Identificador único de la ficha (atributo data-cqp del artículo).';
COMMENT ON COLUMN public.empowerlink_calidad.nombre IS 'Nombre de la persona (cq-f-nom).';
COMMENT ON COLUMN public.empowerlink_calidad.categoria IS 'Categoría de estado de la píldora (Alto, Nuevo, Empeorando, etc.).';
COMMENT ON COLUMN public.empowerlink_calidad.avisos_numero IS 'Número de aviso actual (ej: 3 en "Aviso 3 de 5").';
COMMENT ON COLUMN public.empowerlink_calidad.avisos_limite IS 'Límite total de avisos (ej: 5 en "Aviso 3 de 5").';
COMMENT ON COLUMN public.empowerlink_calidad.aviso_expira IS 'Fecha en que deja de contar el aviso más antiguo.';
COMMENT ON COLUMN public.empowerlink_calidad.aviso_cliente IS 'Texto del aviso del cliente (cq-decir > k > q).';
COMMENT ON COLUMN public.empowerlink_calidad.detalle_mejora IS 'Detalle adicional de mejora (cq-decir-mas).';
COMMENT ON COLUMN public.empowerlink_calidad.tendencia IS 'Estado de tendencia (empeorando / mejora / estable).';
COMMENT ON COLUMN public.empowerlink_calidad.contexto IS 'Contexto de la persona (cq-f-ctx, ej: "Gente directa").';
COMMENT ON COLUMN public.empowerlink_calidad.html_crudo IS 'HTML crudo de la ficha para trazabilidad completa.';