// Diagnóstico del overlay de tutorial (#tutCapa) que intercepta los clics
require('dotenv').config();
const { chromium } = require('playwright');

const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  await page.goto(EMPOWER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);

  const banner = page.locator('#el-ck-banner');
  if ((await banner.count()) > 0 && (await banner.isVisible().catch(() => false))) {
    const btn = page.locator('#ck1-ok, #ck1-ok button, button#ck1-ok').first();
    if ((await btn.count()) > 0) await btn.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1500);
  }

  if ((await page.locator('input[type="password"]').count()) > 0) {
    await page.locator('#email').fill(process.env.EMPOWER_EMAIL);
    await page.locator('#password').fill(process.env.EMPOWER_PASS);
    await page.locator('#btnLogin').click({ timeout: 10000 });
    await page.waitForSelector('div.epx-sect h3, #epxTabBtn-gente', { timeout: 60000 });
    console.log('✓ Login ok');
  }

  await page.waitForTimeout(3000);

  const info = await page.evaluate(() => {
    const txt = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
    const capa = document.querySelector('#tutCapa');
    const velo = document.querySelector('.tut-velo');
    const botones = Array.from(document.querySelectorAll('#tutCapa button, #tutCapa a, #tutCapa [role="button"]'))
      .map((b) => ({ tag: b.tagName.toLowerCase(), texto: txt(b), id: b.id, clase: b.className }));
    const claves = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (/tut|tour|guia|guía|onboard|bienven/i.test(k)) claves.push([k, localStorage.getItem(k)]);
      }
    } catch (e) { /* ignorar */ }

    return {
      hayCapa: !!capa,
      capaVisible: capa ? capa.offsetParent !== null || getComputedStyle(capa).display !== 'none' : false,
      capaDisplay: capa ? getComputedStyle(capa).display : null,
      capaHtml: capa ? capa.outerHTML.replace(/\s+/g, ' ').slice(0, 1200) : null,
      veloDisplay: velo ? getComputedStyle(velo).display : null,
      botones,
      claves
    };
  });

  console.log(JSON.stringify(info, null, 2));

  await browser.close();
})();
