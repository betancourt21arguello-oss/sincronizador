// Diagnóstico de login (solo lectura, no cambia nada)
require('dotenv').config();
const { chromium } = require('playwright');

const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  page.on('response', (r) => {
    const u = r.url();
    if (/login|auth|sesion|session|api/i.test(u)) {
      console.log(`[net] ${r.status()} ${u}`);
    }
  });

  await page.goto(EMPOWER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);

  const banner = page.locator('#el-ck-banner');
  if ((await banner.count()) > 0 && (await banner.isVisible().catch(() => false))) {
    const btn = page.locator('#ck1-ok, #ck1-ok button, button#ck1-ok').first();
    if ((await btn.count()) > 0) await btn.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1500);
  }

  console.log('URL antes de login:', page.url());
  const tienePassword = await page.locator('input[type="password"]').count();
  console.log('¿Hay campo password?:', tienePassword);

  if (tienePassword > 0) {
    await page.locator('#email').fill(EMPOWER_EMAIL);
    await page.locator('#password').fill(EMPOWER_PASS);
    await page.locator('#btnLogin').click({ timeout: 10000 }).catch(() => {});
    console.log('Click en #btnLogin hecho. Esperando 20s...');
    await page.waitForTimeout(20000);
  }

  console.log('URL después:', page.url());
  console.log('Título:', await page.title().catch(() => '(sin título)'));

  const estado = await page.evaluate(() => {
    const txt = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      loginVisible: !!document.querySelector('input[type="password"]'),
      tabs: Array.from(document.querySelectorAll('[id^="epxTabBtn"]')).map((b) => b.id),
      secciones: Array.from(document.querySelectorAll('div.epx-sect h3')).map(txt),
      h3s: Array.from(document.querySelectorAll('h3')).map(txt).slice(0, 15),
      tablas: document.querySelectorAll('table').length,
      mensajes: Array.from(document.querySelectorAll('[class*="err"],[class*="alert"],[class*="msg"],[id*="err"]'))
        .map(txt)
        .filter(Boolean)
        .slice(0, 10),
      cuerpo: txt(document.body).slice(0, 400)
    };
  });

  console.log('Estado del DOM:', JSON.stringify(estado, null, 2));
  await page.screenshot({ path: 'diag-login.png', fullPage: false });
  console.log('Screenshot: diag-login.png');

  await browser.close();
})();
