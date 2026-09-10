-- =============================================================================
-- Migration 0002 — Trigger: actualizar updated_at en cada INSERT / UPDATE
-- =============================================================================
-- El worker (scraper de GitHub Actions) hace upsert sobre equipo_empowerlink
-- en cada ejecución.  La columna updated_at tiene DEFAULT now() pero ese
-- valor solo se aplica en INSERT; los UPDATE no la tocan a menos que un
-- trigger lo haga explícitamente.
--
-- Este trigger mantiene updated_at sincronizado automáticamente, sin
-- requerir cambios en index.js.
-- =============================================================================

CREATE OR REPLACE FUNCTION set_updated_at_equipo_empowerlink()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Eliminar trigger previo (si existe) para evitar duplicados en re-ejecuciones
DROP TRIGGER IF EXISTS trg_set_updated_at_equipo_empowerlink
  ON equipo_empowerlink;

CREATE TRIGGER trg_set_updated_at_equipo_empowerlink
  BEFORE INSERT OR UPDATE
  ON equipo_empowerlink
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at_equipo_empowerlink();
