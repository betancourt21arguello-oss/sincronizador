// ============================================================================
// Scraper de daily_podio vía la RPC de EmpowerLink (reemplaza al scraping del DOM)
// ============================================================================
// POR QUÉ ESTE ARCHIVO NUEVO Y NO ARREGLAR daily_podio.js:
//
//   daily_podio.js leía el tooltip del SPARKLINE del DOM. Ese sparkline lo dibuja
//   la app con 14 días FIJOS (en el JS de la app: `for (var i = 0; i < 14; i++)`).
//   Consecuencia: daily_podio arrancaba el 13/09 —el día que se puso el scraper—
//   y NUNCA iba a más de 14 días. El 1 al 12 de septiembre no existe en nuestra
//   base, y en octubre habría pasado igual: el mes "completo" era imposible.
//
//   La RPC partner_ranking_de_mi_gente(p_desde, p_hasta) sí cubre el rango que se
//   le pida, y trae por persona:
//     horas, horas_aprobadas        → total del rango completo
//     serie_horas[14]               → producción diaria (14 días que TERMINAN en
//                                    p_hasta)
//     serie_aprobadas[14]           → aprobado diario, misma ventana
//   La serie siempre son 14 días terminando en p_hasta, así que para cubrir un
//   mes completo se piden varios tramos y se cosen por fecha. Acá se avanza de 13
//   en 13 para que los tramos se solapen y no quede ningún día sin cubrir.
//
//   Efecto secundario valioso: la RPC trae la producción y la APROBADA por
//   separadas, así que el QC pendiente se deriva (producción − aprobada) en
//   lugar de sumarlo desde otro scraper. Eso evita que en_espera_qc —que es un
//   SALDO y se repite día tras día— se cuente dos veces.
//
// SEGURIDAD / IDEMPOTENCIA:
//   - Upsert por (fecha, nombre) en lotes.
//   - No pisa filas que ya tengan fuente_verif, salvo --forzar.
//   - El día en curso se marca es_provisional.
// ============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');
const { deduplicarPersonas } = require('./podio_comun');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';

const PLATAFORMA = 'https://hslkvkczkmewxzipyxdc.supabase.co';
const REF = 'hslkvkczkmewxzipyxdc';
const PUBLICA = 'sb_publishable_fYyYqv0MJuUakZFOxhL6AA_mbg8wU64';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

const TABLA_DESTINO = 'daily_podio';
const TAMANO_LOTE = 200;
const DIAS_POR_TRAMO = 13; // la serie son 14 días: 13 solapa sin huecos

if (!SUPABASE_URL || !SUPABASE_KEY || !EMPOWER_EMAIL || !EMPOWER_PASS) {
  console.error('❌ Faltan variables de entorno. Revisa el archivo .env');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// --- fechas en zona Caracas ---------------------------------------------------
const add2 = (n) => String(n).padStart(2, '0');
const hoyCaracas = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
const mesCaracas = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas', year: 'numeric', month: '2-digit',
  }).format(new Date());
const ultimoDia = (anio, mes) => new Date(Date.UTC(anio, mes, 0)).getUTCDate();

// --- sesión: la RPC exige JWT, se saca del localStorage de la app -------------
async function obtenerToken(page) {
  return page.evaluate((ref) => {
    try {
      const v = JSON.parse(localStorage.getItem(`sb-${ref}-auth-token`) || 'null');
      return v?.access_token || null;
    } catch {
      return null;
    }
  }, REF);
}

async function login(page) {
  console.log('→ Navegando a EmpowerLink...');
  await page.goto('https://app.empowerlinkbpo.com/app', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);

  // El banner de cookies (id=el-ck-banner) tapa el boton de login: Playwright
  // resolve el elemento, ve que es visible, y aun asi el click no llega porque
  // el banner intercepta el puntero. Falla con
  // "subtree intercepts pointer events" y agota los 10s de timeout.
  // Se cierra antes de tocar el formulario. Esto estaba rompiendo TODAS las
  // corridas hourly en produccion sin que nadie lo notara.
  await cerrarBannerCookies(page);

  const tienePassword = await page.locator('input[type="password"]').count();
  if (tienePassword > 0) {
    console.log('→ Autenticando...');
    await page.locator('#email').fill(EMPOWER_EMAIL);
    await page.locator('#password').fill(EMPOWER_PASS);

    // Botones posibles del login, en orden de preferencia. Se prueban todos
    // porque la app cambio el markup antes y volveria a cambiarlo.
    const candidatos = ['#btnLogin', 'button[type="submit"]', 'input[type="submit"]'];
    let enviado = false;
    for (const sel of candidatos) {
      const btn = page.locator(sel);
      if ((await btn.count()) === 0) continue;
      try {
        await btn.click({ timeout: 8000 });
        enviado = true;
        break;
      } catch (e) {
        // Si el banner vuelve a aparecer, se cierra y se reintenta una vez.
        await cerrarBannerCookies(page);
        try {
          await btn.click({ timeout: 8000, force: true });
          enviado = true;
          break;
        } catch {
          /* siguiente candidato */
        }
      }
    }
    if (!enviado) {
      // Ultimo recurso: Enter en el campo. No depende del boton.
      await page.locator('#password').press('Enter');
    }

    await page.waitForSelector('#epxTabBtn-gente, table', { timeout: 60000 });
    await page.waitForTimeout(1500);
  } else {
    console.log('-> Sesion ya activa.');
  }
}

/** Cierra el banner de cookies si esta presente. Silencioso si no. */
async function cerrarBannerCookies(page) {
  for (const sel of [
    '#el-ck-banner button',
    '#el-ck-banner .el-ck-x',
    '#el-ck-banner [aria-label*="cerrar" i]',
    'button:has-text("Aceptar")',
    'button:has-text("Entendido")',
  ]) {
    try {
      const b = page.locator(sel).first();
      if ((await b.count()) === 0) continue;
      if (!(await b.isVisible().catch(() => false))) continue;
      await b.click({ timeout: 4000, force: true });
      await page.waitForTimeout(400);
      return true;
    } catch {
      /* intentar el siguiente selector */
    }
  }
  // Si el banner quedo pegado y no hay boton, se oculta por CSS. Es mejor un
  // login sin su banner visible que un login que no ocurre.
  try {
    await page.evaluate(() => {
      document.querySelectorAll('#el-ck-banner, .el-ck-banner').forEach((n) => {
        n.style.display = 'none';
        n.style.pointerEvents = 'none';
      });
    });
  } catch {
    /* la pagina podria no estar lista todavia */
  }
  return false;
}

// --- pedir la RPC y coser los tramos -----------------------------------------
/**
 * Reintenta un tramo. La RPC es la fuente de verdad y una falla puntual de red
 * no debe dejar el scraper sin escribir nada: es un job horario y perder una
 * corrida entera cuesta un dia de datos.
 */
async function pedirTramo(page, token, pHasta, anioMes, intentos = 3) {
  let ultimoError = '';
  for (let intento = 1; intento <= intentos; intento++) {
    try {
      // La llamada se hace DESDE la pagina: asi el token y la CSP valen y no hay
      // que descifrar nada de la sesion.
      const r = await page.evaluate(
        async ({ url, pub, tok, p_desde, p_hasta }) => {
          const res = await fetch(`${url}/rest/v1/rpc/partner_ranking_de_mi_gente`, {
            method: 'POST',
            headers: { apikey: pub, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ p_desde, p_hasta }),
          });
          if (!res.ok) return { error: `${res.status} ${(await res.text()).slice(0, 200)}` };
          return { data: await res.json() };
        },
        // OJO: la clave del objeto de argumentos NO es shorthand. La variable se
        // llama `pHasta` y la clave que la RPC espera es `p_hasta`. Escribir
        // `{ p_hasta }` a secas tiraba "p_hasta is not defined".
        { url: PLATAFORMA, pub: PUBLICA, tok: token, p_desde: `${anioMes}-01`, p_hasta: pHasta }
      );
      if (!r.error) return r;
      ultimoError = r.error;
      // 401/403 = token vencido: reintentar no sirve, hay que re-loguear.
      if (/\b40[13]\b/.test(r.error)) throw new Error(`SESION VENCIDA ${pHasta}: ${r.error}`);
    } catch (e) {
      ultimoError = e.message;
      if (/SESION VENCIDA/.test(e.message)) throw e;
    }
    if (intento < intentos) {
      console.log(`   reintento ${intento} de ${intentos} para ${pHasta} (${ultimoError})`);
      await page.waitForTimeout(2000 * intento);
    }
  }
  return { error: ultimoError };
}

async function traerRango(page, token, desde, total) {
  const celdas = new Map();
  const anioMes = desde.slice(0, 7);

  // El primer tramo arranca en 14 para cubrir desde el dia 1 (la serie son 14
  // dias terminando en p_hasta). Despues se avanza DIAS_POR_TRAMO para que los
  // tramos se solapen y no quede ningun dia sin cubrir.
  const tramos = [];
  for (let d = 14; d <= total; d += DIAS_POR_TRAMO) tramos.push(d);
  if (tramos[tramos.length - 1] !== total) tramos.push(total);

  for (const d of tramos) {
    const pHasta = `${anioMes}-${add2(d)}`;
    const r = await pedirTramo(page, token, pHasta, anioMes);
    if (r.error) {
      // Un tramo caido NO debe abortar el job: los demas siguen escribiendo y
      // el siguiente run horario completa lo que falta.
      console.error(`   ERROR tramo ${pHasta}: ${r.error}`);
      continue;
    }

    for (const f of deduplicarPersonas(r.data || [])) {
      const s = f.serie_horas || [];
      const sa = f.serie_aprobadas || [];
      for (let i = 0; i < s.length; i++) {
        const dia = d - (s.length - 1 - i);
        if (dia < 1 || dia > total) continue;
        const fecha = `${anioMes}-${add2(dia)}`;
        celdas.set(`${fecha}|${f.nombre}`, {
          fecha,
          nombre: f.nombre,
          horas: Math.max(0, Number(s[i]) || 0),
          aprobadas: Math.max(0, Number(sa[i]) || 0),
        });
      }
    }
    console.log(`   tramo p_hasta=${pHasta} -> ${(r.data || []).length} personas`);
  }
  return [...celdas.values()];
}

// --- escritura ----------------------------------------------------------------
async function escribir(filas, forzar) {
  const hoy = hoyCaracas();
  const verificadas = new Set();
  if (!forzar) {
    // No pisar lo que ya viene verificado: la RPC manda, pero reescribir sin
    // necesidad genera churn y oculta de donde sale cada numero.
    // EXCEPCION: el dia de hoy SIEMPRE se reescribe (ver mas abajo).
    const { data } = await supabase
      .from(TABLA_DESTINO)
      .select('fecha, nombre, fuente_verif')
      .gte('fecha', `${mesCaracas()}-01`)
      .not('fuente_verif', 'is', null);
    for (const f of data || []) {
      const fecha = String(f.fecha).slice(0, 10);
      // Hoy se aparta del set: su fila es provisional y envejece en horas.
      if (fecha === hoy) continue;
      verificadas.add(`${fecha}|${f.nombre}`);
    }
  }

  const aEscribir = [];
  let omitidas = 0;
  let futuras = 0;
  for (const f of filas) {
    // La RPC devuelve ceros para dias que todavia no ocurren. Escribirlos
    // sellaria "no produjo" sobre un dia que no paso.
    if (f.fecha > hoy) {
      futuras++;
      continue;
    }
    if (verificadas.has(`${f.fecha}|${f.nombre}`)) {
      omitidas++;
      continue;
    }
    aEscribir.push({
      fecha: f.fecha,
      nombre: f.nombre,
      horas_del_dia: f.horas,
      horas_aprobadas_dia: f.aprobadas,
      fuente_verif: new Date().toISOString(),
      // El dia en curso todavia no consolida: la jornada sigue abierta.
      es_provisional: f.fecha === hoy,
    });
  }

  let escritas = 0;
  let errores = 0;
  for (let i = 0; i < aEscribir.length; i += TAMANO_LOTE) {
    const lote = aEscribir.slice(i, i + TAMANO_LOTE);
    const { error } = await supabase
      .from(TABLA_DESTINO)
      .upsert(lote, { onConflict: 'fecha,nombre' });
    if (error) {
      errores += lote.length;
      console.error(`   ERROR lote ${i}: ${error.message}`);
    } else {
      escritas += lote.length;
    }
  }
  return { escritas, omitidas, futuras, errores, fechas: [...new Set(aEscribir.map((f) => f.fecha))].sort() };
}

// --- recalcular metricas ------------------------------------------------------
// Sin esto, mediana / total_equipo / rank del dia quedan con los valores viejos
// y el tablero muestra numeros que ya no corresponden a las filas escritas.
async function recalcular(fechas) {
  if (!fechas || !fechas.length) return;
  const { data, error } = await supabase.rpc('podio_recalcular', { p_fechas: fechas });
  if (error) {
    console.error(`   ERROR podio_recalcular: ${error.message}`);
    return;
  }
  const total = (data || []).reduce((a, b) => a + b.filas_procesadas, 0);
  console.log(`   podio_recalcular: ${(data || []).length} dia(s), ${total} fila(s).`);
}

// --- flujo principal ----------------------------------------------------------
async function runDailyPodioRpc() {
  console.log('> Scraper daily_podio via RPC...');
  const forzar = process.argv.includes('--forzar');
  const hoy = hoyCaracas();

  // Por defecto el mes en curso; --mes YYYY-MM para backfills puntuales.
  const iMes = process.argv.indexOf('--mes');
  const mesPedido = iMes >= 0 ? process.argv[iMes + 1] : mesCaracas();
  const totalMes = ultimoDia(Number(mesPedido.slice(0, 4)), Number(mesPedido.slice(5, 7)));

  // El rango se ACOTA a lo que ya ocurrio. Pedir el mes completo cada hora hace
  // 3 llamadas de RPC para traer celdas de dias que no existen todavia: no es
  // incorrecto (escribir() las descarta) pero es trabajo de red inutil.
  const total = hoy.startsWith(mesPedido) ? Number(hoy.slice(8, 10)) : totalMes;
  if (total < 14) {
    // Antes del dia 14 la serie de 14 dias no alcanza para cubrir desde el 1.
    // Se espera al dia 14 en vez de escribir un mes incompleto.
    console.log(
      `Solo van ${total} dia(s) del mes. La serie de la RPC son 14 dias que ` +
        `terminan en p_hasta: hace falta esperar al dia 14. Sin cambios.`
    );
    return;
  }
  console.log(`Mes ${mesPedido} | ${totalMes} dias en total | procesando 1 al ${total} (hoy ${hoy})`);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  try {
    await login(page);
    const token = await obtenerToken(page);
    if (!token) throw new Error('No se encontro el token de sesion en localStorage.');

    const filas = await traerRango(page, token, `${mesPedido}-01`, total);
    if (!filas.length) throw new Error('La RPC no devolvio ninguna fila.');
    console.log(`Celdas a escribir: ${filas.length}`);

    const { escritas, omitidas, futuras, errores, fechas } = await escribir(filas, forzar);
    console.log(
      `${escritas} escritas | ${omitidas} omitidas (ya verificadas)` +
        ` | ${futuras} futuras descartadas` +
        (errores ? ` | ERROR ${errores}` : '')
    );
    await recalcular(fechas);
    // Se marca el fallo DESPUES del finally para que el browser llegue a
    // cerrarse: con process.exit(1) aqui dentro, Chromium queda huerfano.
    if (errores > 0) throw new Error(`${errores} lote(s) fallaron al escribir.`);
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  runDailyPodioRpc().catch((e) => {
    console.error('Error:', e.message);
    process.exit(1);
  });
}

module.exports = { runDailyPodioRpc, traerRango, escribir, obtenerToken, login };


