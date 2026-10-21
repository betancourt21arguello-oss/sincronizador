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
| `ASESOR_ALIAS`    | Opcional. Clave del asesor en `asesores_comerciales` (ej. `frank`). Si no se define, el scraper la deduce de la identidad ya registrada en esa tabla |

3. Repite el proceso para los 4 secrets.

---

## 4. Activar el workflow

1. Ve a la pestaña **Actions** de tu repositorio.
2. Verás el workflow `scraper.yml`. GitHub lo detecta automáticamente.
3. Para probarlo manualmente, haz clic en **Run workflow** → **Run workflow** (usa `workflow_dispatch`).

---

## 5. Verificar la ejecución

- En la pestaña **Actions** verás el historial de ejecuciones.
- El workflow `scraper.yml` contiene las 3 acciones (scraper, snapshot y
  daily-podio) que se ejecutan **las tres a la vez**, cada hora, desde las
  **6:00 AM hasta las 8:00 PM** hora de Venezuela (UTC-4).
- La 3 acciones comparten el mismo cron en un solo workflow:
  `0 10-23,0 * * *` → 6 AM … 8 PM (Venezuela), 15 ejecuciones/hora.
- Si algo falla, haz clic en la ejecución para ver los logs y diagnosticar.

---

## 6. (Opcional) Probar localmente

Crea un archivo `.env` en la raíz del proyecto con tus 4 variables y ejecuta:

```bash
node index.js
```


---

## 7. Scraper Daily Podio (`podio_scraper.js`)

Guarda en `daily_podio` una fila por persona y día, taken de la **RPC
`partner_ranking_de_mi_gente`** — la misma que usa la app del portal. No raspa
el DOM.

> **Por qué se dejó de raspar el DOM.** El scraper anterior (`daily_podio.js`,
> que sigue en el repo como referencia) leía el `textContent` del `<b>` del
> nombre. Ese `<b>` incluye el distintivo de posición
> `<span class="epx-rank-posm" aria-hidden="true">6.</span>`, que está oculto con
> `display:none` pero **sí aparece en `textContent`**. Resultado: 81 personas
> quedaron guardadas dos veces, `"6.Wendy…"` y `"Wendy…"`, en filas distintas
> (la PK es `fecha, nombre`). Todos los `GROUP BY` contaban el doble y buscar a
> una persona por su nombre no devolvía la foto completa.

### Cómo cubre el rango

La serie de la RPC siempre son **14 días que terminan en `p_hasta`**, así que para
cubrir un rango mayor se piden varios tramos avanzando de 13 en 13 (se solapan 1
día, sin huecos) y se cosen por fecha. Días futuros nunca se escriben: la RPC
devuelve 0 para días que aún no ocurren y sellarlos sería afirmar "no produjo"
sobre un día que no pasó.

Al final **verifica**: relee lo escrito y lo contrasta contra la RPC. Si no
cuadra, el job falla en vez de dejar datos malos en silencio.

### Antes de activarlo

1. `0005_crear_tabla_daily_podio.sql` — la tabla (ya aplicada).
2. `0006` / `0007` / `0008` — métricas diarias y vistas (ya aplicadas).
3. **`0009_crear_tabla_podio_semanal.sql`** — crea `podio_semanal` y la función
   `podio_calcular_semanal()`. **Aplicar en el SQL Editor**: sin esto el paso
   semanal del workflow no hace nada. Está en `continue-on-error` para no poner
   el job en rojo, porque lo que hay que vigilar es el scrape, no el agregado.
4. `0010_reparar_daily_podio.sql` — la parte de datos ya se aplicó con
   `reparar_podio.js`; queda el `ALTER COLUMN en_espera_qc DROP NOT NULL`.

### Semana: domingo 20:01 → domingo 20:00 VZ

La semana **toca 8 días de calendario**, del domingo de apertura al domingo de
cierre. No son 7: se comprobó contra los totales que publica el portal.

| ventana | coincide con los totales del portal |
|---|---|
| dom 20 → dom 27 (8 días) | **5 / 5** |
| lun 21 → dom 27 (7 días) | 1 / 5 |

`podio_semanal` guarda por agente y semana: `horas_aprobadas`,
`horas_en_espera_qc` (sumando la semana **antes** de restar, porque el QC aprueba
con retraso y la resta día a día daría negativos falsos) y `horas_producidas`.

El paso `podio_semanal` corre en todas las corridas, pero la de las **20:00 VZ**
(00:00 UTC, la hora `0` del rango `10-23,0-1`) cae exacto en el cierre de semana
del domingo.

### Comandos

```bash
npm run podio                    # scraper (mes en curso)
npm run podio -- --dias 45       # últimos 45 días, como corre en Actions
npm run podio:verificar          # contrasta Supabase contra el portal
npm run podio:verificar:rapido   # solo los 5 casos de referencia, sin red
npm run podio:semanal            # recalcula los snapshots semanales
npm run podio:reparar            # sanea nombres duplicados (idempotente)
npm run test:podio               # 28 pruebas, incluidas las de la ventana semanal
```

### Verificar que quedó bien

`verificar_podio.js` es la comprobación independiente: compara Supabase contra
la RPC en vivo, celda por celda.

```
Diosmary   portal= 25.3  supabase= 25.1  (como portal:  25.3)  OK  (8 dias)
...
celdas comparadas: 1184 | iguales: 1184 | diferentes: 0
```

> El portal **redondea cada día a 1 decimal y luego suma**. Nosotros guardamos 2
> decimales, que es más preciso, así que la suma propia puede diferir en 0,1-0,2
> de la publicada. La columna "como portal" hace esa misma cuenta para comparar
> de la misma forma.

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

- Archivo: `.github/workflows/scraper.yml`
- Corre **junto a las otras dos acciones, cada hora de 6:00 AM a 8:00 PM**
  hora de Venezuela (UTC-4):
  - `0 10-23,0 * * *` → 6 AM … 8 PM (Venezuela)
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