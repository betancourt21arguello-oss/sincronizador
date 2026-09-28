# Daily Podio Scraper - Implementation Plan

## Goal
Build a new scraper (`daily_podio`) that extracts the "Ranking de su gente" table from https://app.empowerlinkbpo.com/app, stores daily metrics per person in a new `daily_podio` Supabase table, and runs hourly (7 AM - 8 PM Venezuela/UTC-4) with end-of-day consolidation at 8 PM.

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                     SCHEDULING (GitHub Actions)                 │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐          │
│  │  7 AM VZ     │  │  Hourly      │  │  8 PM VZ     │          │
│  │  First run   │──│  (8am-7pm)   │──│  Last run +  │          │
│  │              │  │              │  │  consolidate │          │
│  └──────────────┘  └──────────────┘  └──────────────┘          │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                      SCRAPER (daily_podio.js)                   │
│  1. Login → Navigate to Ranking tab                             │
│  2. Extract table: Persona, Horas/día, Frente al resto, 14 días │
│  3. Parse sparkline <rect title="date: hours"> per person       │
│  4. Upsert to daily_podio (fecha, nombre, horas, frente, spark) │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                    SUPABASE: daily_podio TABLE                  │
│  - One row per person per date (efficient for dashboard queries)│
│  - Accumulates history: Day 1 = 14 days, Day 14 = 28 days      │
│  - PK: (fecha, nombre) for idempotent upserts                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 1. Supabase Migration: `daily_podio` Table

**File:** `supabase/migrations/0005_crear_tabla_daily_podio.sql`

```sql
-- Tabla de métricas diarias por persona (Ranking de su gente)
CREATE TABLE IF NOT EXISTS daily_podio (
  -- Fecha de la métrica (zona horaria Caracas)
  fecha            DATE NOT NULL,
  
  -- Persona (clave foránea lógica a equipo_empowerlink.nombre)
  nombre           TEXT NOT NULL,
  
  -- Métricas del ranking
  horas_por_dia    TEXT,        -- ej: "0,0 h", "1,2 h"
  frente_al_resto  TEXT,        -- ej: "0,0 veces la mediana", "15,3 veces la mediana"
  clasificacion    TEXT,        -- ej: "Bajo el resto", "" (vacío = normal)
  
  -- Sparkline: 14 días como JSON [{fecha: "2026-09-13", horas: "0,0"}, ...]
  spark_data       JSONB,
  
  -- Metadatos
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  
  -- Una fila por persona por fecha (idempotente)
  PRIMARY KEY (fecha, nombre)
);

-- Índices para consultas del dashboard
CREATE INDEX IF NOT EXISTS idx_daily_podio_fecha ON daily_podio (fecha);
CREATE INDEX IF NOT EXISTS idx_daily_podio_nombre ON daily_podio (nombre);
CREATE INDEX IF NOT EXISTS idx_daily_podio_fecha_nombre ON daily_podio (fecha, nombre);

-- Trigger para updated_at
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER update_daily_podio_updated_at
  BEFORE UPDATE ON daily_podio
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Comentarios
COMMENT ON TABLE daily_podio IS 'Métricas diarias del Ranking de su gente (acumula histórico: cada día suma 1 día más)';
COMMENT ON COLUMN daily_podio.spark_data IS 'Array de 14 objetos: [{fecha: "YYYY-MM-DD", horas: "0,0"}, ...]';
```

---

## 2. New Scraper: `daily_podio.js`

**Location:** `daily_podio.js` (runs alongside `index.js`)

### Key Functions

| Function | Purpose |
|----------|---------|
| `login(page)` | Reuse existing login logic from `index.js` |
| `abrirTabRanking(page)` | Click the "Ranking" tab/button (need to find selector) |
| `extraerRanking(page)` | Extract table + parse sparkline `<rect title>` data |
| `parsearSparkline(svg)` | Convert SVG rects to `[{fecha, horas}, ...]` |
| `upsertDailyPodio(filas)` | Batch upsert to `daily_podio` table |

### Sparkline Parsing Logic
```javascript
// Each <rect> has: <title>dom 13 sep: 0,0 h</title>
// Parse day name + date + hours → normalize to YYYY-MM-DD
const rects = await page.locator('svg.epx-spark rect[title]').all();
const sparkData = [];
for (const rect of rects) {
  const title = await rect.getAttribute('title'); // "dom 13 sep: 0,0 h"
  const [diaMes, horas] = title.split(': ');
  // Convert "dom 13 sep" → "2026-09-13" using current year context
  sparkData.push({ fecha: normalizeDate(diaMes), horas: horas.replace(' h', '') });
}
```

### Data Model per Row
```javascript
{
  fecha: '2026-09-26',           // Caracas date of scrape
  nombre: 'Arianna Jose Suarez Silva',
  horas_por_dia: '0,0 h',
  frente_al_resto: '0,0 veces la mediana',
  clasificacion: 'Bajo el resto',  // from .epx-rank-baja pill
  spark_data: [
    { fecha: '2026-09-13', horas: '0,0' },
    { fecha: '2026-09-14', horas: '0,0' },
    // ... 14 days
  ]
}
```

---

## 3. GitHub Actions Workflow: `.github/workflows/daily-podio.yml`

**Schedule:** Hourly 11:00-23:00 UTC (7 AM - 7 PM Caracas/UTC-4) + 00:00 UTC (8 PM Caracas)

```yaml
name: Daily Podio Scraper

on:
  schedule:
    # Hourly 7 AM - 7 PM Caracas (11:00-23:00 UTC)
    - cron: '0 11-23 * * *'
    # 8 PM Caracas = 00:00 UTC (consolidation run)
    - cron: '0 0 * * *'
  workflow_dispatch: {}

jobs:
  scrape:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      SUPABASE_URL: ${{ secrets.SUPABASE_URL }}
      SUPABASE_KEY: ${{ secrets.SUPABASE_KEY }}
      EMPOWER_EMAIL: ${{ secrets.EMPOWER_EMAIL }}
      EMPOWER_PASS: ${{ secrets.EMPOWER_PASS }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'
      - run: npm ci
      - name: Run daily_podio scraper
        run: node daily_podio.js
```

> **Note:** The existing scraper (`index.js`) should have its own workflow. This is a separate workflow for `daily_podio`.

---

## 4. Integration with Existing Scraper

### Option A: Separate workflows (Recommended)
- `scraper.yml` → runs `index.js` (existing)
- `daily-podio.yml` → runs `daily_podio.js` (new)
- Both can run in parallel, no conflicts

### Option B: Single workflow, sequential steps
- One workflow runs `index.js` then `daily_podio.js`
- Simpler but longer runtime

**Recommendation:** Option A - separate workflows, same schedule.

---

## 5. Historical Backfill Strategy

Since the dashboard only shows **last 14 days**, true historical backfill isn't possible from the source. However:

| Day | Data Available | Accumulated History |
|-----|----------------|---------------------|
| Day 1 | 14 days (Sep 13-26) | 14 days |
| Day 2 | 14 days (Sep 14-27) | 15 days (Sep 13-27) |
| ... | ... | ... |
| Day 14 | 14 days (Sep 26-Oct 9) | 28 days (Sep 13-Oct 9) |

**Implementation:** Just run the scraper daily. The `daily_podio` table naturally accumulates history because each run inserts/upserts for the current date with that day's 14-day window. Overlapping dates get updated with latest values (idempotent on `fecha + nombre`).

---

## 6. Ranking Tab Access - Need to Determine Selector

From the HTML provided, the ranking section has:
- Container: `.epx-card.epx-rank`
- View buttons: `button[data-rankvista="directo"]`, `button[data-rankvista="empresa"]`
- Measure buttons: `button[data-rankmedida="prod"]`, `button[data-rankmedida="apr"]`

**Need to find:** The tab/button that *opens* the ranking section (like `#epxTabBtn-gente` opens "Su gente").

**Action:** Use browser dev tools to find the tab selector. Likely `#epxTabBtn-rank` or similar.

---

## 7. File Structure Changes

```
D:\sincronizador\
├── daily_podio.js           # NEW: Main scraper
├── supabase/
│   └── migrations/
│       └── 0005_crear_tabla_daily_podio.sql  # NEW
├── .github/
│   └── workflows/
│       ├── scraper.yml      # EXISTING: for index.js
│       └── daily-podio.yml  # NEW: for daily_podio.js
└── package.json             # No changes needed (same deps)
```

---

## 8. Validation & Testing

### Local Test Commands
```bash
# Test scraper locally
node daily_podio.js

# Verify table created
psql "postgresql://..." -c "SELECT * FROM daily_podio LIMIT 5;"

# Check accumulated history after N days
psql "postgresql://..." -c "
  SELECT nombre, COUNT(DISTINCT fecha) as dias, MIN(fecha), MAX(fecha)
  FROM daily_podio GROUP BY nombre ORDER BY dias DESC;
"
```

### Success Criteria
- [ ] Scraper extracts all 4 columns + sparkline per person
- [ ] Data upserts correctly to `daily_podio` (no duplicates on `fecha+nombre`)
- [ ] Hourly GitHub Actions runs succeed (7 AM - 8 PM VZ)
- [ ] After 14 days, table has ~28 days of history per person
- [ ] Dashboard can query efficiently by date range / person

---

## 9. Open Questions / Risks

| Risk | Mitigation |
|------|------------|
| Ranking tab selector unknown | Use browser dev tools to find `#epxTabBtn-rank` or similar |
| Sparkline date parsing (day names in Spanish) | Map `dom/lun/mar/mié/jue/vie/sáb` + day + month to ISO date |
| Login session conflicts between scrapers | Separate browser contexts; run sequentially if needed |
| pg_cron vs GitHub Actions for 8 PM | Use GitHub Actions for both hourly + 8 PM (simpler) |

---

## 10. Implementation Order

1. **Create migration** `0005_crear_tabla_daily_podio.sql` → apply to Supabase
2. **Build `daily_podio.js`** with login, tab navigation, extraction, upsert
3. **Test locally** against staging/prod Supabase
4. **Create GitHub Actions workflow** `.github/workflows/daily-podio.yml`
5. **Deploy & monitor** first few runs
6. **Verify accumulation** after 3-7 days

---

## Next Steps

1. Confirm the **Ranking tab selector** (user can inspect in browser)
2. Apply migration to Supabase
3. Implement `daily_podio.js`
4. Set up GitHub Actions secrets (same as existing scraper)