-- =============================================================================
-- Migration 0003 — Tabla de snapshots históricos + función + programación
-- =============================================================================
-- Captura diaria del estado de equipo_empowerlink para poder analizar la
-- evolución histórica por fecha.
--
-- Snapshot se toma todos los días a las 8:00 PM hora de Venezuela (UTC-4).
-- Caracas UTC-4  →  8:00 PM local = 00:00 UTC (medianoche).
--
-- Se usa la extensión pg_cron (disponible en Supabase) para la
-- programación dentro de la base de datos.  Si pg_cron NO está disponible
-- en tu plan, ejecuta manualmente la función o usa el job alternativo
-- de GitHub Actions (ver snapshot.js + scraper.yml).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tabla de snapshots
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS equipo_snapshot (
  -- Fecha del snapshot (en zona horaria Caracas)
  fecha            DATE NOT NULL DEFAULT (now() AT TIME ZONE 'America/Caracas')::date,

  -- Datos enlazados con equipo_empowerlink
  nombre           TEXT NOT NULL,
  horas_aprobadas  TEXT,
  no_aprobadas     TEXT,
  supervisor       TEXT,
  estado           TEXT,

  -- Metadato: cuándo se insertó el snapshot
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Un snapshot por persona por día (idempotente: si se ejecuta dos veces
  -- el mismo día, el segundo INSERT será ignorado por el PK)
  PRIMARY KEY (fecha, nombre)
);

-- Índices para consultas eficientes
CREATE INDEX IF NOT EXISTS idx_equipo_snapshot_fecha
  ON equipo_snapshot (fecha);

CREATE INDEX IF NOT EXISTS idx_equipo_snapshot_nombre
  ON equipo_snapshot (nombre);

CREATE INDEX IF NOT EXISTS idx_equipo_snapshot_estado
  ON equipo_snapshot (estado);

CREATE INDEX IF NOT EXISTS idx_equipo_snapshot_supervisor
  ON equipo_snapshot (supervisor);

-- -----------------------------------------------------------------------------
-- 2. Función que captura el snapshot
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION take_equipo_snapshot()
RETURNS VOID AS $$
BEGIN
  INSERT INTO equipo_snapshot
    (fecha, nombre, horas_aprobadas, no_aprobadas, supervisor, estado)
  SELECT
    (now() AT TIME ZONE 'America/Caracas')::date,
    nombre,
    horas_aprobadas,
    no_aprobadas,
    supervisor,
    estado
  FROM equipo_empowerlink
  -- ON CONFLICT (fecha, nombre) DO NOTHING → idempotente para el mismo día
  ON CONFLICT (fecha, nombre) DO NOTHING;
END;
$$ LANGUAGE plpgsql;

-- -----------------------------------------------------------------------------
-- 3. Programación con pg_cron (opcional, depende del plan de Supabase)
-- -----------------------------------------------------------------------------
-- pg_cron must be enabled first (SQL editor → Extensions → pg_cron).
-- If pg_cron is NOT available, skip this block.  The function can still be
-- called manually or via the GitHub Actions job in snapshot.js.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    -- 0 0 * * *  = 00:00 UTC = 8:00 PM Caracas (UTC-4)
    PERFORM cron.schedule(
      'daily_equipo_snapshot',
      '0 0 * * *',
      'SELECT take_equipo_snapshot()'
    );
    RAISE NOTICE 'pg_cron: job "daily_equipo_snapshot" programado para 00:00 UTC (20:00 Caracas).';
  ELSE
    RAISE NOTICE 'pg_cron no está habilitado. Programa el snapshot manualmente o usa el job de GitHub Actions (snapshot.js).';
  END IF;
END
$$;
