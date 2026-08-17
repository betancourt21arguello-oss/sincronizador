// Diagnóstico temporal: inspecciona el DOM real de las tablas
require('dotenv').config();
const { chromium } = require('playwright');

const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    console.log('→ Navegando...');
    await page.goto(EMPOWER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);

    // Cerrar banner de cookies si aparece
    try {
      const banner = page.locator('#el-ck-banner');
      if (await banner.count() > 0 && await banner.isVisible().catch(() => false)) {
        console.log('→ Cerrando banner de cookies...');
        const btnAceptar = page.locator('#ck1-ok, #ck1-ok button, button#ck1-ok').first();
        if (await btnAceptar.count() > 0) {
          await btnAceptar.click({ timeout: 5000 }).catch(() => {});
        } else {
          const btnFallback = banner.locator('button').first();
          if (await btnFallback.count() > 0) {
            await btnFallback.click({ timeout: 5000 }).catch(() => {});
          }
        }
        await page.waitForTimeout(1500);
      }
    } catch (e) {
      console.log('→ No se pudo cerrar cookies, continuando...');
    }

    const tienePassword = await page.locator('input[type="password"]').count();
    if (tienePassword > 0) {
      console.log('→ Haciendo login...');
      await page.locator('#email').fill(EMPOWER_EMAIL);
      await page.locator('#password').fill(EMPOWER_PASS);
      await page.locator('#btnLogin').click({ force: true });
      await page.waitForTimeout(10000);
    }

    console.log('→ Analizando estructura...\n');
    const info = await page.evaluate(() => {
      const resultado = { tablas: [], secciones: [] };
      document.querySelectorAll('h3').forEach(h3 => {
        resultado.secciones.push(h3.textContent.trim());
      });
      const tablas = document.querySelectorAll('table');
      tablas.forEach((tabla, idx) => {
        const t = { indice: idx, thead: [], filas: [], html: '' };
        tabla.querySelectorAll('thead th').forEach(th => t.thead.push(th.textContent.trim()));
        const filas = tabla.querySelectorAll('tbody tr');
        filas.forEach((tr, i) => {
          if (i < 2) {
            const tds = tr.querySelectorAll('td');
            const fila = [];
            tds.forEach(td => fila.push(td.textContent.trim().substring(0, 40)));
            t.filas.push(fila);
          }
        });
        t.html = tabla.outerHTML.substring(0, 2000);
        resultado.tablas.push(t);
      });
      return resultado;
    });

    console.log('=== SECCIONES (h3) ===');
    info.secciones.forEach((s, i) => console.log(`  [${i}] "${s}"`));
    info.tablas.forEach(t => {
      console.log(`\n=== TABLA ${t.indice} ===`);
      console.log(`  Headers: ${JSON.stringify(t.thead)}`);
      t.filas.forEach((f, i) => console.log(`  Fila ${i}: ${JSON.stringify(f)}`));
      console.log(`  HTML: ${t.html.substring(0, 800)}`);
    });
  } catch (error) {
    console.error('❌ Error:', error.message);
  } finally {
    await browser.close();
  }
}
main();