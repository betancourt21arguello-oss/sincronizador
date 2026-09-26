// Diagnóstico del scraper daily_podio (solo lectura del portal; no escribe en Supabase).
// Reutiliza las funciones reales de daily_podio.js para validar el flujo de producción.
require('dotenv').config();
const { chromium } = require('playwright');
const { login, extraerRanking } = require('./daily_podio');
const { prepararFilasDailyPodio, obtenerAnioCaracas, obtenerHoyCaracas } = require('./daily_podio_parser');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    // 1) Login real (mismo código que producción)
    await login(page);
    console.log('✓ Login completado.');

    // 2) Extracción real (mismo código que producción)
    const items = await extraerRanking(page);
    console.log(`\n📊 Personas extraídas: ${items.length}`);

    console.log('\n--- Primer item crudo ---');
    console.log(JSON.stringify(items[0], null, 2));
    console.log('\n--- Último item crudo ---');
    console.log(JSON.stringify(items[items.length - 1], null, 2));

    // 3) Transformación real
    const anio = obtenerAnioCaracas();
    const hoy = obtenerHoyCaracas();
    const filas = prepararFilasDailyPodio(items, anio, hoy);
    console.log(`\n📅 Año de referencia: ${anio} · Hoy (Caracas): ${hoy}`);
    console.log(`📈 Filas diarias generadas (fecha+nombre): ${filas.length}`);
    console.log(`   Esperado aprox.: ${items.length} personas × 14 días = ${items.length * 14}`);

    console.log('\n--- Muestra de filas para Supabase (3 primeras) ---');
    console.log(JSON.stringify(filas.slice(0, 3), null, 2));
    console.log('\n--- Muestra de filas para Supabase (3 últimas) ---');
    console.log(JSON.stringify(filas.slice(-3), null, 2));

    // 4) Validaciones rápidas
    const fechas = [...new Set(filas.map(f => f.fecha))].sort();
    console.log(`\n🗓️ Fechas distintas detectadas: ${fechas.length}`);
    console.log(`   Rango: ${fechas[0]} → ${fechas[fechas.length - 1]}`);
    const conTitulos = items.filter(i => i.sparkline_titles.length === 14).length;
    console.log(`🧩 Personas con 14 días en el sparkline: ${conTitulos}/${items.length}`);
    const personas = new Set(filas.map(f => f.nombre));
    console.log(`👥 Personas únicas en las filas: ${personas.size}`);
    const sinNombre = items.filter(i => !i.nombre || !i.nombre.trim()).length;
    console.log(`🚫 Items sin nombre: ${sinNombre}`);
    const sinFrente = items.filter(i => !i.frente_al_resto).length;
    console.log(`⚠️ Items sin "frente al resto": ${sinFrente}`);
  } catch (err) {
    console.error('❌ Error de diagnóstico:', err.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
