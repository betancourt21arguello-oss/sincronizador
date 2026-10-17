// Diagnóstico temporal (solo lectura): inspecciona la columna "Qué le falta"
// de la tabla "Su equipo" para saber cómo están construidos los chips.
require('dotenv').config();
const { chromium } = require('playwright');

const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

async function cerrarCookies(page) {
  const banner = page.locator('#el-ck-banner');
  const visible = (await banner.count()) > 0 && (await banner.isVisible().catch(() => false));
  if (!visible) return;
  const btn = page.locator('#ck1-ok, #ck1-ok button, button#ck1-ok').first();
  if ((await btn.count()) > 0) await btn.click({ timeout: 5000 }).catch(() => {});
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    console.log('→ Navegando...');
    await page.goto(EMPOWER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(2500);
    await cerrarCookies(page);
    await page.waitForTimeout(1500);

    if ((await page.locator('input[type="password"]').count()) > 0) {
      console.log('→ Login...');
      await page.fill('#email', EMPOWER_EMAIL);
      await page.fill('#password', EMPOWER_PASS);
      await page.click('#btnLogin', { timeout: 10000 }).catch(() => page.locator('#password').press('Enter'));
      await page.waitForSelector('div.epx-sect h3', { timeout: 60000 });
    }
    console.log('✅ Dashboard cargado. Analizando la columna "Qué le falta"...\n');

    const info = await page.evaluate(() => {
      const limpiar = (t = '') => String(t).replace(/\s+/g, ' ').trim();
      const clases = new Set();
      const filas = [];
      let tablaEquipo = null;

      for (const tabla of document.querySelectorAll('table')) {
        const thead = tabla.querySelector('thead');
        if (!thead) continue;
        const headers = Array.from(thead.querySelectorAll('th')).map((th) => limpiar(th.textContent).toLowerCase());
        if (headers.length >= 6 && headers[0] === 'nombre' && headers[1] === 'fuente' && headers[2] === 'celular') {
          tablaEquipo = { tabla, headers: Array.from(thead.querySelectorAll('th')).map((th) => limpiar(th.textContent)) };
          break;
        }
      }

      if (!tablaEquipo) return { error: 'No se encontró la tabla "Su equipo"' };

      const headers = tablaEquipo.headers;
      const idxFalta = headers.findIndex((h) => h.toLowerCase().includes('falta'));

      const tdsFalta = [];
      Array.from(tablaEquipo.tabla.querySelectorAll('tbody tr')).forEach((tr, idx) => {
        const tds = Array.from(tr.querySelectorAll('td'));
        if (tds.length < headers.length) return;
        const celda = tds[idxFalta];
        tdsFalta.push(celda);

        // Clases de todos los descendientes de la columna "Qué le falta"
        celda.querySelectorAll('*').forEach((el) => {
          clases.add(`${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).trim().replace(/\s+/g, '.') : ''}`);
        });

        if (idx < 8) {
          filas.push({
            nombre: limpiar(tds[0].textContent),
            celdas: tds.map((td) => limpiar(td.textContent)),
            texto: limpiar(celda.textContent),
            html: celda.innerHTML.replace(/\s+/g, ' ').trim().slice(0, 600),
            hijos: Array.from(celda.querySelectorAll('*')).map((el) => ({
              tag: el.tagName.toLowerCase(),
              clase: String(el.className || ''),
              texto: limpiar(el.textContent).slice(0, 60),
              visible: el.offsetParent !== null,
              display: getComputedStyle(el).display,
              before: getComputedStyle(el, '::before').content,
              after: getComputedStyle(el, '::after').content,
              data: JSON.stringify(el.dataset || {})
            }))
          });
        }
      });

      // Distribución de texto de la columna completa
      const conteo = {};
      tdsFalta.forEach((td) => {
        const t = limpiar(td.textContent) || '(vacío)';
        conteo[t] = (conteo[t] || 0) + 1;
      });

      return {
        headers,
        idxFalta,
        filasTotales: tdsFalta.length,
        conteoTextos: conteo,
        clasesEncontradas: Array.from(clases).sort(),
        ejemplos: filas
      };
    });

    console.log('Headers:', JSON.stringify(info.headers), '→ columna "Qué le falta": índice', info.idxFalta);
    console.log('Filas:', info.filasTotales);
    console.log('\n=== Conteo de textos de la columna "Qué le falta" ===');
    Object.entries(info.conteoTextos || {}).sort((a, b) => b[1] - a[1]).slice(0, 15)
      .forEach(([texto, n]) => console.log(`  ${n.toString().padStart(3)} · "${texto}"`));
    console.log('\n=== Clases/etiquetas dentro de la columna ===');
    (info.clasesEncontradas || []).forEach((c) => console.log(`  ${c}`));
    console.log('\n=== Primeras filas (detalle) ===');
    (info.ejemplos || []).forEach((f, i) => {
      console.log(`\n[${i}] ${f.nombre}`);
      console.log(`    celdas: ${JSON.stringify(f.celdas)}`);
      console.log(`    texto : "${f.texto}"`);
      console.log(`    html  : ${f.html}`);
      f.hijos.forEach((h) => console.log(`    · <${h.tag} class="${h.clase}"> "${h.texto}" visible=${h.visible} display=${h.display} before=${h.before} after=${h.after} data=${h.data}`));
    });
  } catch (error) {
    console.error('❌ Error:', error.message);
  } finally {
    await browser.close();
  }
}

main();
