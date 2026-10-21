// =============================================================================
// verificar_podio.js — comprueba que Supabase dice lo mismo que el portal
// =============================================================================
// QUE HACE
//
// El scraper puede terminar "OK" y aun asi guardar cualquier cosa. Este script
// es la comprobacion independiente: vuelve a leer daily_podio y compara, persona
// por persona, contra los totales que publica el portal.
//
// Incluye los 5 casos de referencia que dio el usuario. Son la prueba de que la
// ventana de la semana y el mapeo de la serie estan bien.
//
//   node verificar_podio.js            -> compara todo contra la RPC en vivo
//   node verificar_podio.js --rapido   -> solo los casos de referencia (sin red)
// =============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');
const { rangoSemana, sumarDias, normalizarNombre, deduplicarPersonas } = require('./podio_comun');

const PORTAL_URL = process.env.EMPOWER_SUPABASE_URL || 'https://hslkvkczkmewxzipyxdc.supabase.co';
const PORTAL_REF = process.env.EMPOWER_SUPABASE_REF || 'hslkvkczkmewxzipyxdc';
const PORTAL_KEY =
  process.env.EMPOWER_SUPABASE_KEY || 'sb_publishable_fYyYqv0MJuUakZFOxhL6AA_mbg8wU64';

// Totales publicados por el portal, copiados de la pantalla. Se guardan los
// NOMBRES COMPLETOS porque con el nombre corto la busqueda se cruzaba con
// homonimos y sumaba dos personas.
const REFERENCIA = [
  { n: 'Diosmary Leorianny Saraiva Torres', corto: 'Diosmary', t: 25.3 },
  { n: 'Maite Lorena Chacon Macias', corto: 'Maite', t: 21.5 },
  { n: 'Fihama Dailys Villarroel Marin', corto: 'Fihama', t: 22.8 },
  { n: 'Brandy Yuleixy Cudris Álvarez', corto: 'Brandy', t: 25.7 },
  { n: 'Lina Cabral', corto: 'Lina', t: 11.9 },
];
// La semana de referencia es la que cierra el domingo 2026-09-27.
const SEMANA_REF = '2026-09-27';

const r1 = (x) => Math.round((Number(x) || 0) * 10) / 10;

/** Suma una columna de las filas dentro de una ventana de fechas. */
function sumarVentana(filas, desde, hasta, col) {
  return filas
    .filter((f) => f.fecha >= desde && f.fecha <= hasta)
    .reduce((a, f) => a + (Number(f[col]) || 0), 0);
}

/**
 * Lee TODAS las filas de una ventana paginando.
 *
 * Importante: PostgREST corta en 1000 filas por respuesta aunque se pida mas.
 * Una sola consulta sin paginar devuelve 1000 filas y hace creer que se leyo
 * todo. Por eso el recorrido es explicito.
 */
async function leerVentana(supabase, desde, hasta, columnas = '*') {
  const todas = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await supabase
      .from('daily_podio')
      .select(columnas)
      .gte('fecha', desde)
      .lte('fecha', hasta)
      .range(off, off + 999);
    if (error) throw new Error(`Error leyendo: ${error.message}`);
    todas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return todas;
}

/** Totales de referencia contra lo guardado en Supabase. */
async function compararReferencia(supabase) {
  const { semana, desde, hasta } = rangoSemana(SEMANA_REF);
  console.log(`=== Ventana de la semana ${semana}: ${desde} -> ${hasta} ===\n`);
  console.log('--- Totales de referencia vs Supabase (sin red) ---');

  const ref = await leerVentana(supabase, desde, hasta, 'fecha,nombre,horas_del_dia');
  console.log(`  (filas leidas en la ventana: ${ref.length})\n`);

  // Indexa por nombre normalizado una sola vez. Antes se buscaba por la primera
  // palabra ("Lina", "Maite") y eso se cruzaba con homonimos y devolvia la suma
  // de varias personas a la vez. Se compara por nombre COMPLETO, con respaldo
  // en coincidencia unica por prefijo solo si no hay nombre exacto.
  const porNombre = new Map();
  for (const f of ref || []) {
    const k = normalizarNombre(f.nombre);
    if (!porNombre.has(k)) porNombre.set(k, []);
    porNombre.get(k).push(f);
  }

  let ok = 0;
  let resueltos = 0;
  for (const r of REFERENCIA) {
    const completo = normalizarNombre(r.n);
    let filas = porNombre.get(completo);
    let como = 'exacto';

    if (!filas) {
      // Respaldo: prefijo unico (por si el portal acorta el nombre).
      const cand = [...porNombre.keys()].filter((k) => k.startsWith(r.corto));
      if (cand.length === 1) {
        filas = porNombre.get(cand[0]);
        como = 'prefijo';
      }
    }
    if (!filas || filas.length === 0) {
      console.log(`  ${r.n.padEnd(10)} SIN COINCIDENCIA en la base`);
      continue;
    }
    resueltos++;
    const suma = r1(sumarVentana(filas, desde, hasta, 'horas_del_dia'));
    // El portal redondea CADA dia a un decimal y LUEGO suma. Nosotros guardamos
    // el valor exacto a 2 decimales, que es mas preciso. Por eso la suma
    // nuestra puede diferir en 0,1-0,2 de la publicada. Se comparan las dos
    // formas: la nuestra y la "del portal" (redondeando dia por dia).
    const sumaComoPortal = r1(
      filas
        .filter((f) => f.fecha >= desde && f.fecha <= hasta)
        .reduce((a, f) => a + r1(f.horas_del_dia), 0)
    );
    const dif = Math.min(Math.abs(suma - r.t), Math.abs(sumaComoPortal - r.t));
    if (dif <= 0.15) ok++;
    console.log(
      `  ${r.corto.padEnd(10)} portal=${String(r.t).padStart(5)}  ` +
        `supabase=${String(suma).padStart(5)}  (como portal: ${String(sumaComoPortal).padStart(5)})  ` +
        `${dif <= 0.15 ? 'OK' : 'DIFIERE ' + dif.toFixed(2)}  (${filas.length} dias)`
    );
  }
  console.log(`  -> ${ok}/${resueltos} coinciden\n`);
  return { ok, total: resueltos, esperados: REFERENCIA.length };
}


/** Contrasta TODAS las personas de la ventana contra la RPC en vivo. */
async function compararConRpc(supabase) {
  const { desde, hasta } = rangoSemana(SEMANA_REF);
  console.log(`--- Contrastando todas las personas contra la RPC en vivo (${desde}..${hasta}) ---`);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  try {
    await page.goto('https://app.empowerlinkbpo.com/app', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    for (const sel of ['#el-ck-banner button', 'button:has-text("Aceptar")']) {
      const b = page.locator(sel).first();
      if ((await b.count()) && (await b.isVisible().catch(() => false))) {
        await b.click({ force: true, timeout: 4000 }).catch(() => {});
        break;
      }
    }
    if (await page.locator('input[type="password"]').count()) {
      await page.locator('#email').fill(process.env.EMPOWER_EMAIL);
      await page.locator('#password').fill(process.env.EMPOWER_PASS);
      await page.locator('#btnLogin, button[type="submit"]').first().click({ timeout: 10000 })
        .catch(async () => { await page.locator('#password').press('Enter'); });
    }
    await page.waitForSelector('#epxTabBtn-gente, table', { timeout: 60000 });
    const token = await page.evaluate((r) => {
      try { return JSON.parse(localStorage.getItem(`sb-${r}-auth-token`))?.access_token || null; }
      catch { return null; }
    }, PORTAL_REF);
    if (!token) throw new Error('sin token de sesion');

    const rpc = await page.evaluate(
      async ({ tok, url, pub, desde, hasta }) => {
        const res = await fetch(`${url}/rest/v1/rpc/partner_ranking_de_mi_gente`, {
          method: 'POST',
          headers: { apikey: pub, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ p_desde: desde, p_hasta: hasta }),
        });
        return res.json();
      },
      { tok: token, url: PORTAL_URL, pub: PORTAL_KEY, desde, hasta }
    );

    // Reconstruir la ventana desde la serie de la RPC.
    // La RPC puede devolver varias filas con el mismo nombre (vinculos o
    // empresas distintas): si se toma la ultima, la fila vacia pisa la que
    // tiene datos y la comparacion da "todo igual" sobre ceros que no son
    // los del portal. Se queda una fila por persona: la que tiene informacion.
    const esperados = new Map();
    for (const p of deduplicarPersonas(rpc || [])) {
      const nombre = normalizarNombre(p.nombre);
      const s = p.serie_horas || [];
      for (let i = 0; i < s.length; i++) {
        const f = sumarDias(hasta, -(s.length - 1 - i));
        if (f < desde || f > hasta) continue;
        esperados.set(`${f}|${nombre}`, Number(s[i]) || 0);
      }
    }

    // Paginado: sin esto PostgREST corta en 1000 filas y la comparacion seria
    // parcial sin avisar (ya paso una vez en estos diagnosticos).
    const guardado = await leerVentana(supabase, desde, hasta, 'fecha,nombre,horas_del_dia');
    const mapa = new Map(
      guardado.map((f) => [`${f.fecha}|${normalizarNombre(f.nombre)}`, Number(f.horas_del_dia || 0)])
    );

    let iguales = 0;
    let distintas = 0;
    const ejemplos = [];
    // Las celdas que la RPC trae y daily_podio no, NO se pueden descartar en
    // silencio: si el scraper deja de cubrir a alguien o un dia, la
    // comparacion seguiria diciendo "0 diferencias" y el fallo pasaria
    // desapercibido. Se cuentan y se enseñan.
    const noCubiertas = [];
    for (const [k, v] of esperados) {
      const g = mapa.get(k);
      if (g === undefined) {
        noCubiertas.push(k);
        continue;
      }
      if (Math.abs(g - v) <= 0.01) iguales++;
      else {
        distintas++;
        if (ejemplos.length < 10) ejemplos.push(`${k}: RPC ${v} vs guardado ${g}`);
      }
    }
    // Y al reves: filas que guardamos y la RPC ya no tiene.
    const sobrantes = [...mapa.keys()].filter((k) => !esperados.has(k));

    console.log(`  celdas comparadas: ${iguales + distintas} | iguales: ${iguales} | diferentes: ${distintas}`);
    console.log(`  celdas de la RPC SIN fila en daily_podio: ${noCubiertas.length}`);
    noCubiertas.slice(0, 10).forEach((k) => console.log(`    sin cubrir: ${k}`));
    console.log(`  filas en daily_podio que la RPC ya no tiene: ${sobrantes.length}`);
    sobrantes.slice(0, 10).forEach((k) => console.log(`    sobrante: ${k}`));
    ejemplos.forEach((e) => console.log(`    ${e}`));
    return { iguales, distintas, noCubiertas: noCubiertas.length, sobrantes: sobrantes.length };
  } finally {
    await browser.close();
  }
}

async function main() {
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
  const r = await compararReferencia(supabase);
  let rpc = { noCubiertas: 0, sobrantes: 0 };
  if (!process.argv.includes('--rapido')) rpc = await compararConRpc(supabase);
  // El codigo de salida tambien depende de lo que la RPC tiene y nosotros no:
  // una celda sin cubrir es un hueco del scraper, no un detalle menor.
  process.exitCode = r.ok === r.total && !rpc.noCubiertas ? 0 : 1;
}

if (require.main === module) {
  main().catch((e) => {
    console.error('ERROR:', e.message);
    process.exit(1);
  });
}

module.exports = { compararReferencia, compararConRpc, sumarVentana, r1, main };
