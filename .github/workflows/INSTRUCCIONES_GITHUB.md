# 📘 Instrucciones para configurar GitHub Actions

Sigue estos pasos para subir el proyecto a un repositorio privado y configurar la automatización.

---

## 1. Crear el repositorio privado

1. Ve a [github.com/new](https://github.com/new).
2. **Repository name**: `sincronizador` (o el nombre que prefieras).
3. Selecciona **Private** (privado) — importante para no exponer tu código ni datos.
4. **NO** marques "Add a README", ".gitignore" ni "license" (ya los tenemos).
5. Haz clic en **Create repository**.

---

## 2. Subir el código al repositorio

Desde la terminal, dentro de la carpeta del proyecto (`d:\sincronizador`):

```bash
git init
git add .
git commit -m "Primer commit: scraper EmpowerLink"
git branch -M main
git remote add origin https://github.com/TU_USUARIO/sincronizador.git
git push -u origin main
```

> ⚠️ Reemplaza `TU_USUARIO` con tu nombre de usuario de GitHub.
> El archivo `.env` **NO** se sube (está en `.gitignore`). Las credenciales van en los Secrets.

---

## 3. Configurar los 4 Secrets en GitHub Actions

1. En tu repositorio, ve a **Settings** → **Secrets and variables** → **Actions**.
2. Haz clic en **New repository secret** y agrega cada uno:

| Nombre del Secret | Valor |
|-------------------|-------|
| `SUPABASE_URL`    | Tu URL de Supabase (ej. `https://xxxx.supabase.co`) |
| `SUPABASE_KEY`    | Tu Service Role Key o anon key de Supabase |
| `EMPOWER_EMAIL`   | Tu correo de EmpowerLink (`daniandre633@gmail.com`) |
| `EMPOWER_PASS`    | Tu contraseña de EmpowerLink |

3. Repite el proceso para los 4 secrets.

---

## 4. Activar el workflow

1. Ve a la pestaña **Actions** de tu repositorio.
2. Verás el workflow `scraper.yml`. GitHub lo detecta automáticamente.
3. Para probarlo manualmente, haz clic en **Run workflow** → **Run workflow** (usa `workflow_dispatch`).

---

## 5. Verificar la ejecución

- En la pestaña **Actions** verás el historial de ejecuciones.
- El workflow corre **cada hora** entre las **6:00 AM y las 10:00 PM hora de Venezuela** (UTC-4).
- Al terminar el scrape, el job `asignar` se ejecuta automáticamente y lanza
  el workflow reutilizable `asignar_supervisores.yml` (asignación de supervisores).
- Si algo falla, haz clic en la ejecución para ver los logs y diagnosticar.

---

## 6. (Opcional) Probar localmente

Crea un archivo `.env` en la raíz del proyecto con tus 4 variables y ejecuta:

```bash
node index.js
```


---

## 7. Scraper Daily Podio (`daily_podio.js`)

Extrae la tabla **"Ranking de su gente"** (persona, horas por día, frente al resto
y los 14 días del sparkline) y guarda una fila por persona y fecha en la tabla
`daily_podio` de Supabase.

### Antes de activarlo

1. Ejecuta la migración `supabase/migrations/0005_crear_tabla_daily_podio.sql`
   en el **SQL Editor** de Supabase (igual que las migraciones 0001–0004).
2. Ejecuta también `supabase/migrations/0006_enriquecer_daily_podio.sql` para
   agregar las métricas diarias reales y las vistas, y luego
   `0007_corregir_podio_recalcular.sql` (corrige un error que hacía fallar la
   función: `round(double precision, int)` no existe en Postgres).
   **Sin estas migraciones el scraper igual guarda las filas base, pero falla
   visiblemente al terminar** (no deja pasar datos incompletos en silencio).
3. Recomendado: `0008_mediana_activa_daily_podio.sql` (ver "mediana activa").
4. **Requisito en el navegador del scraper:** el portal puede devolver el ranking
   vacío si el usuario no tiene la vista correcta; si esto ocurre revisa
   `diag_daily_podio.js` (solo lectura).

### ⚠️ Por qué existe la mediana activa (importante)

En la mayoría de los días **más de la mitad del equipo tiene 0,0 h**
(el 25 sep: 61 de 81 personas; el 19 y el 24: las 81). Por eso la mediana de
todo el equipo es **0** y `ratio_vs_mediana_dia` queda **NULL en el 100 % de las
filas**: dividir por una mediana de 0 no tiene sentido.

La **mediana activa** (0008) es la mediana *solo entre quienes sí produjeron*
ese día. Esa es la referencia con la que realmente se puede comparar a alguien:

| Columna | Cuándo sirve |
|---|---|
| `mediana_equipo_dia` | Ver cómo está el equipo en conjunto. Casi siempre 0. |
| `ratio_vs_mediana_dia` | **NULL en la práctica** (mediana 0). No usar como métrica. |
| `mediana_activa_dia` | Referencia útil entre quienes produjeron. |
| `ratio_vs_mediana_activa_dia` | **Esta es la que hay que usar.** `0` = no produjo ese día. |
| `personas_activas_dia` | Cuántas personas produjeron (contexto del ratio). |
| `rank_dia` | Útil siempre: no depende de la mediana. |

Un día con `personas_activas_dia = 0` significa que nadie produjo; ahí todos los
ratios quedan NULL y el `rank_dia` es 1 para todos (empate real).

### Qué mide realmente cada columna

El sitio muestra en cada fila un **promedio de periodo**, no el valor de cada día.
Guardar ese promedio en las 14 filas sugería falsamente que ese era el valor
diario. Por eso las columnas quedan separadas:

| Columna | Significado |
|---|---|
| `horas_del_dia` | **Valor diario real** del tooltip. Precisión del origen: 1 decimal. |
| `horas_por_dia` | Promedio de **periodo** del sitio (no diario). |
| `frente_al_resto` | Ratio de **periodo** del sitio (no diario). |
| `promedio_ventana_14d` | Promedio **calculado** de los 14 días visibles. |
| `ratio_vs_mediana_dia` | Ratio **diario** real frente a la mediana del equipo. |
| `mediana_equipo_dia` | Mediana de horas de **todo el equipo** ese día (no la da el sitio). |
| `rank_dia` | Posición ese día; 1 = más horas (empates comparten posición). |
| `periodo_dias` / `periodo_total_horas` | Total histórico del sitio con su ventana **variable** (2 a 26 días). |
| `es_provisional` | `true` en el día en curso: la producción aún no consolidó. |

> La precisión de `horas_del_dia` (1 decimal) es la máxima que expone el portal.
> El `<polyline>` del sparkline se dibuja a partir del valor ya redondeado con
> escala propia por fila, así que **no** permite recuperar más decimales sin
> inventarlos. Lo que sí se agrega es precisión *derivada*: la mediana, el ratio
> y el rank diarios se calculan sobre los datos reales de todo el equipo.

Las métricas derivadas se recalculan en Postgres con
`supabase.rpc('podio_recalcular', { p_fechas: [...] })` al final de cada corrida,
de modo que las 14 fechas quedan consistentes entre sí aunque se hayan guardado
en corridas distintas.

### Workflow

- Archivo: `.github/workflows/daily-podio.yml`
- Corre **cada hora de 7:00 AM a 7:00 PM** y a las **8:00 PM** hora de Venezuela (UTC-4):
  - `0 11-23 * * *` → 7 AM … 7 PM (Venezuela)
  - `0 0 * * *`    → 8 PM (Venezuela) — corrida de cierre del día
- Usa los **mismos 4 secrets** ya configurados.

### Probar localmente

```bash
npm run test:daily     # pruebas del parser y del upsert (offline)
node diag_daily_podio.js      # extracción real, sin escribir en Supabase
node diag_daily_podio_datos.js # validación de calidad de lo guardado en Supabase
npm run daily:podio     # sincronización completa (requiere las migraciones)
```

### Consultas útiles en Supabase

La migración 0006 crea tres vistas listas para usar:

```sql
-- Podio de HOY con métricas diarias reales
SELECT nombre, horas_del_dia, rank_dia, mediana_equipo_dia,
       ratio_vs_mediana_dia, es_provisional
FROM podio_hoy
ORDER BY rank_dia NULLS LAST;

-- Una fila por persona (ideal para reportes)
SELECT nombre, horas_total, horas_promedio, mejor_dia,
       dias_con_produccion, dias_en_cero, pct_dias_activos
FROM podio_resumen_personas
ORDER BY horas_total DESC;

-- Evolución del equipo día a día
SELECT * FROM podio_evolucion_diaria ORDER BY fecha;

-- Recalcular manualmente (por ejemplo tras una carga masiva)
SELECT * FROM podio_recalcular(NULL);
```

Consultas directas sobre la tabla:

```sql
-- Días acumulados por persona
SELECT nombre, COUNT(DISTINCT fecha) AS dias, MIN(fecha), MAX(fecha)
FROM daily_podio
GROUP BY nombre
ORDER BY dias DESC;

-- Horas por día de una persona en el último mes
SELECT fecha, horas_del_dia, rank_dia, delta_vs_mediana_dia
FROM daily_podio
WHERE nombre = 'Maite Lorena Chacon Macias'
  AND fecha >= now() - interval '30 days'
ORDER BY fecha;

-- Días en que el equipo no produjo nada
SELECT fecha, COUNT(*) AS personas_en_cero
FROM daily_podio
WHERE horas_del_dia = 0
GROUP BY fecha
ORDER BY fecha DESC;
```

> ⚠️ Nunca subas el `.env` al repositorio. Está excluido por `.gitignore`.