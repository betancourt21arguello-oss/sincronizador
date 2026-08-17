// Scraper automatizado EmpowerLink
// Extrae los datos del equipo del dashboard y los sincroniza con Supabase.
require('dotenv').config();
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

if (!SUPABASE_URL || !SUPABASE_KEY || !EMPOWER_EMAIL || !EMPOWER_PASS) {
  console.error('Faltan variables de entorno. Revisa tu archivo .env');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    // 1. Navegar a la app
    await page.goto('https://app.empowerlinkbpo.com/app', {
      waitUntil: 'networkidle',
      timeout: 60000,
    });
    await page.waitForTimeout(2000);

    // 2. Aceptar cookies si aparece el banner
    try {
      const ckBtn = page.locator('#ck1-ok');
      if (await ckBtn.isVisible({ timeout: 3000 })) {
        await ckBtn.click();
        console.log('Cookies aceptadas');
      }
    } catch (e) {
      console.log('Sin banner de cookies');
    }

    // 3. Iniciar sesión
    await page.fill('#email', EMPOWER_EMAIL);
    await page.fill('#password', EMPOWER_PASS);
    await page.click('button.btn:has-text("Entrar")');

    // 4. Esperar a que cargue el dashboard
    await page.waitForSelector('text=Su panel de partner', { timeout: 30000 });
    await page.waitForTimeout(3000);
    console.log('Dashboard cargado');

    // 5. Obtener todas las tablas
    const tablas = await page.$$('table');
    if (tablas.length < 2) {
      throw new Error('No se encontraron las tablas esperadas');
    }

    // --- Tabla 0: Asignaciones y entregas (supervisores/fuentes) ---
    // Extraemos los pares fuente -> código para el cruce
    const asignaciones = await tablas[0].$$eval('tbody tr', (rows) =>
      rows.map((row) => {
        const celdas = row.querySelectorAll('td');
        return {
          codigo: celdas[0] ? celdas[0].innerText.trim() : '',
          fuente: celdas[1] ? celdas[1].innerText.trim() : '',
        };
      })
    );
    console.log('Asignaciones encontradas:', asignaciones.length);

    // --- Tabla 1: Su equipo (miembros) ---
    const equipo = await tablas[1].$$eval('tbody tr', (rows) =>
      rows.map((row) => {
        const celdas = row.querySelectorAll('td');
        const nombre = celdas[0] ? celdas[0].innerText.trim() : '';
        const fuente = celdas[1] ? celdas[1].innerText.trim() : '';
        const horasAprobadas = celdas[3] ? celdas[3].innerText.trim() : '';
        const noAprobadas = celdas[4] ? celdas[4].innerText.trim() : '';

        // "Qué le falta": extraer los spans .epx-falta
        let falta = '';
        if (celdas[5]) {
          const faltas = celdas[5].querySelectorAll('.epx-falta');
          falta = Array.from(faltas)
            .map((f) => f.innerText.trim())
            .filter((t) => t && t.toLowerCase() !== 'al día')
            .join(', ');
        }

        return {
          nombre,
          fuente,
          horasAprobadas,
          noAprobadas,
          falta,
        };
      })
    );
    console.log('Miembros del equipo encontrados:', equipo.length);

    // 6. Cruzar datos: asignar supervisor a cada miembro
    // El supervisor de cada miembro es su "fuente" (columna de la tabla 1),
    // que coincide con la "fuente" de la tabla 0 (asignaciones).
    const registros = equipo.map((m) => {
      // Regla Flag: si "Qué le falta" NO contiene "al día", flag = texto de lo que falta.
      // Si está al día (sin faltas), flag vacío.
      const flag = m.falta || '';

      return {
        nombre: m.nombre,
        horas_aprobadas: m.horasAprobadas,
        no_aprobadas: m.noAprobadas,
        supervisor: m.fuente,
        flag,
      };
    });

    console.log('Registros a sincronizar:', registros.length);
    if (registros.length === 0) {
      console.log('No hay registros para sincronizar.');
      return;
    }

    // 7. Upsert a Supabase (match por nombre)
    const { data, error } = await supabase
      .from('equipo_empowerlink')
      .upsert(registros, { onConflict: 'nombre' });

    if (error) {
      throw new Error('Error al hacer upsert en Supabase: ' + error.message);
    }

    console.log(`Sincronización completada. ${registros.length} registros actualizados.`);
    console.log('Datos:', JSON.stringify(registros, null, 2));
  } catch (err) {
    console.error('ERROR:', err.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();