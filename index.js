// Script de sincronización: Empower Dashboard → Supabase
// 1. Login automático
// 2. Extrae las 3 tablas del dashboard
// 3. Cruza datos: asigna supervisores a miembros del equipo
// 4. Calcula horas y flags
// 5. Guarda en Supabase
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empower...';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

if (!SUPABASE_URL || !SUPABASE_KEY || !EMPOWER_EMAIL || !EMPOWER_PASS) {
  console.error('❌ Faltan variables de entorno. Revisa el archivo .env');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

function limpiar(nombre) {
  return nombre.replace(/\s+/g, ' ').trim();
}

async function scrape() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  console.log('→ Navegando al login...');
  await page.goto('https://app.empowerlink.com/login', { waitUntil: 'networkidle' });
  
  await page.fill('#email', process.env.EMPOWER_EMAIL);
  await page.fill('#password', process.env.EMPOWER_PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForTimeout(4000ices);

  console.log('→ Login completado. URL:', page.url());

  // Esperar a que cargue el dashboard (tabla de asignaciones)
  await page.waitForSelector('table', { timeout: 20000 });
  console.log('Dashboard cargado. Extrayendo datos...');

  const datos = await page.evaluate(() => {
    const tablas = document.querySelectorAll('table');
    const resultado = { asignaciones: [], equipo: [], resumen: [] };

    // Tabla 0: Asignaciones (Código, Fuente, Creado por, Gente)
    if (tablas[0]) {
      tablas[0].querySelectorAll('tbody tr').forEach((tr) => {
        const tds = tr.querySelectorAll('td');
        if (tds.length >= 3) {
          resultado.asignaciones.push({
            codigo: tds[0]?.innerText.trim() || '',
            fuente: tds[1]?.innerText.trim() || '',
            creado_por: tds[2]?.innerText.trim() || '',
            estado: tds[3]?.innerText.trim() || ''
          });
        }
      });
    }

    // Tabla de miembros del equipo
    if (tablas[1]) {
      const filas = tablas[1].querySelectorAll('tbody tr');
      filas.forEach((fila) => {
        const tds = fila.querySelectorAll('td');
        if (tds.length >= 6) {
          const nombre = tds[0]?.innerText.trim() || '';
          const telefono = tds[1]?.innerText.trim() || '';
          const supervisor = tds[2]?.innerText.trim() || '';
          const horasAprobadas = tds[3]?.innerText.trim() || '0';
          const noAprobadas = tds[4]?.innerText.trim() || '0';
          const flag = tds[5]?.innerText.trim() || '';
          
          equipo.push({
            nombre,
            telefono,
            supervisor,
            horas_aprobadas: parseFloat(horasAprobadas.replace(/[^0-9.-]/g, '')) || 0,
            no_aprobadas: parseFloat(noAprobadas.replace(/[^0-9.-]/g, '')) || 0,
            flag
          });
        }
      });
      return equipo;
    });

    console.log(`Encontrados ${miembros.length} miembros del equipo.`);
    if (miembros.length > 0) console.log('Ejemplo:', JSON.stringify(miembros[0], null, 2));

  } catch (error) {
    console.error('Error durante la navegación:', error);
    process.exit(1);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error('Error fatal:', e);
  process.exit(1);
});