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

> ⚠️ Nunca subas el `.env` al repositorio. Está excluido por `.gitignore`.