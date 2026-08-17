// Diagnóstico detallado: ver qué pasa con la búsqueda de tablas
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

    // Cerrar banner de cookies
    try {
      const banner = page.locator('#el-ck-banner');
      if (await banner.count() > 0 && await banner.isVisible().catch(() => false)) {
        console.log('→ Cerrando banner de cookies...');
        const btnAceptar = page.locator('#ck1-ok, #ck1-ok button, button#ck1-ok').first();
        if (await btnAceptar.count() > 0) {
          await btnAceptar.click({ timeout: 5000 }).catch(() => {});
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

    console.log('→ Analizando estructura de tablas...\n');
    const info = await page.evaluate(() => {
      const resultado = { 
        tablasTotales: 0, 
        tablasConThead: 0, 
        tablasConH3: 0,
        infoTablas: []
      };
      
      // 1. Contar todas las tablas
      const todasLasTablas = document.querySelectorAll('table');
      resultado.tablasTotales = todasLasTablas.length;
      console.log(`Total de tablas en página: ${resultado.tablasTotales}`);

      // 2. Analizar cada tabla
      todasLasTablas.forEach((tabla, idx) => {
        const infoTabla = { idx, thead: [], h3: '', htmlFragment: '' };
        
        // Obtener thead
        const thead = tabla.querySelector('thead');
        if (thead) {
          infoTabla.thead = Array.from(thead.querySelectorAll('th')).map(th => th.textContent.trim());
        }
        resultado.tablasConThead++;

        // Buscar h3 cercano
        // Método 1: closest en la tabla misma
        const h3Closest = tabla.closest('div.epx-sect')?.querySelector('h3');
        if (h3Closest) {
          infoTabla.h3 = h3Closest.textContent.trim();
          resultado.tablasConH3++;
        } else {
          // Método 2: Buscar h3 en padres
          let padre = tabla.parentElement;
          while (padre) {
            const h3 = padre.querySelector('h3');
            if (h3) {
              infoTabla.h3 = h3.textContent.trim();
              break;
            }
            padre = padre.parentElement;
          }
        }

        // Obtener primeras 2 filas
        const filas = tabla.querySelectorAll('tbody tr');
        const filasData = [];
        filas.forEach((tr, i) => {
          if (i < 2) {
            const tds = tr.querySelectorAll('td');
            const fila = [];
            tds.forEach(td => fila.push(td.textContent.trim().substring(0, 30)));
            filasData.push(fila);
          }
        });
        infoTabla.filas = filasData;

        resultado.infoTablas.push(infoTabla);
      });

      return resultado;
    });

    console.log('=== RESULTADOS ===');
    console.log(`Tablas con thead: ${info.tablasConThead}`);
    console.log(`Tablas con h3 padre: ${info.tablasConH3}`);
    
    info.infoTablas.forEach((t, i) => {
      console.log(`\n--- Tabla ${i} ---`);
      console.log(`  Headers: ${JSON.stringify(t.thead)}`);
      console.log(`  H3 encontrado: "${t.h3}"`);
      console.log(`  Filas (2 primeras):`);
      t.filas.forEach((f, j) => console.log(`    Fila ${j}: ${JSON.stringify(f)}`));
    });

  } catch (error) {
    console.error('❌ Error:', error.message);
  } finally {
    await browser.close();
  }
}
main();