-- Crear tabla equipo_empowerlink
CREATE TABLE IF NOT EXISTS equipo_empowerlink (
  nombre TEXT PRIMARY KEY,
  horas_aprobadas TEXT,
  no_aprobadas TEXT,
  supervisor TEXT,
  flag TEXT,
  fuente TEXT
);

-- Índice opcional para búsquedas por supervisor
CREATE INDEX IF NOT EXISTS idx_equipo_empowerlink_supervisor ON equipo_empowerlink (supervisor);