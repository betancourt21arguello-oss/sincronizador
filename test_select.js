// Prueba local: ¿selectOption dispara el onchange inline? (sin tocar el sitio real)
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  await page.setContent(`
    <select id="s" onchange="window.__calls = (window.__calls || 0) + 1; window.__last = this.value;">
      <option value="">Sin supervisor</option>
      <option value="uuid-1">Daniela Paez</option>
    </select>
  `);

  await page.selectOption('#s', 'uuid-1');
  const r1 = await page.evaluate(() => ({ calls: window.__calls, last: window.__last }));

  await page.selectOption('#s', '');
  const r2 = await page.evaluate(() => ({ calls: window.__calls, last: window.__last }));

  console.log('tras selectOption(uuid-1):', JSON.stringify(r1));
  console.log('tras selectOption(""):', JSON.stringify(r2));
  console.log(
    r1.calls === 1 && r1.last === 'uuid-1' && r2.calls === 2 && r2.last === ''
      ? '✅ selectOption SÍ dispara onchange inline (una vez por cambio)'
      : '❌ selectOption NO dispara onchange como se esperaba'
  );

  await browser.close();
})();
