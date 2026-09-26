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
2. **Requisito en el navegador del scraper:** el portal puede devolver el ranking
   vacío si el usuario no tiene la vista correcta; si esto ocurre revisa
   `diag_daily_podio.js` (solo lectura).

### Workflow

- Archivo: `.github/workflows/daily-podio.yml`
- Corre **cada hora de 7:00 AM a 7:00 PM** y a las **8:00 PM** hora de Venezuela (UTC-4):
  - `0 11-23 * * *` → 7 AM … 7 PM (Venezuela)
  - `0 0 * * *`    → 8 PM (Venezuela) — corrida de cierre del día
- Usa los **mismos 4 secrets** ya configurados.

### Probar localmente

```bash
npm run test:daily     # pruebas del parser (offline)
node diag_daily_podio.js   # extracción real, sin escribir en Supabase
npm run daily:podio    # sincronización completa (requiere la tabla creada)
```

### Consultas útiles en Supabase

```sql
-- Días acumulados por persona
SELECT nombre, COUNT(DISTINCT fecha) AS dias, MIN(fecha), MAX(fecha)
FROM daily_podio
GROUP BY nombre
ORDER BY dias DESC;

-- Horas por día de una persona en el último mes
SELECT fecha, horas_del_dia
FROM daily_podio
WHERE nombre = 'Maite Lorena Chacon Macias'
  AND fecha >= now() - interval '30 days'
ORDER BY fecha;
```

> ⚠️ Nunca subas el `.env` al repositorio. Está excluido por `.gitignore`.