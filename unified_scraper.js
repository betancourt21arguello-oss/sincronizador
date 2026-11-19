// =============================================================================
// unified_scraper.js — Scraper UNIFICADO de EmpowerLink BPO
// =============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');
const crypto = require('crypto');
const { calcularEstadoProduccion } = require('./estado_produccion');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

if (!SUPABASE_URL || !SUPABASE_KEY || !EMPOWER_EMAIL || !EMPOWER_PASS) {
  console.error('❌ Faltan variables de entorno.');
  process.exit(1);
}

const supabaseOptions = (typeof WebSocket === 'undefined')
  ? { realtime: { transport: function WebSocket() {} } }
  : {};
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, supabaseOptions);
const TAMANO_LOTE = 200;

const MESES = { ene:1, feb:2, mar:3, abr:4, may:5, jun:6, jul:7, ago:8, sep:9, oct:10, nov:11, dic:12 };

// =============================================================================
// Identidad del asesor
// =============================================================================
//
// El login al portal se hace con un buzón compartido (contacto@...), pero los
// datos que ya están en "asesores_comerciales" pertenecen al asesor "frank".
// Si cada corrida escribe con una clave distinta, los datos se parten en dos
// namespaces que el dashboard no vuelve a juntar. Por eso la clave NO se saca
// del correo: se resuelve contra la identidad ya registrada en la base.

/** Normaliza un nombre para comparar: sin acentos, sin mayúsculas, sin signos. */
function normalizarClave(t = '') {
  return String(t ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Distancia de Levenshtein, para tolerar erratas en los nombres del portal. */
function distanciaLevenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const fila = [i];
    for (let j = 1; j <= b.length; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      fila[j] = Math.min(fila[j - 1] + 1, prev[j] + 1, prev[j - 1] + costo);
    }
    prev = fila;
  }
  return prev[b.length];
}

/** Convierte "1,5" / "1.5" en número; null cuando no hay nada que interpretar. */
function aNumero(valor) {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim().replace(/\s/g, '').replace(',', '.');
  if (texto === '') return null;
  const n = Number(texto);
  return Number.isFinite(n) ? n : null;
}

//
// IDs estables para empresa y agente.
// - empresa_id: unico por empresa, compartido por todos sus agentes.
// - agente_id: unico por agente (nombre); varios agentes pueden compartir
//   el mismo empresa_id (una empresa tiene varios agentes).
// Se reusa el ID que ya tenga Supabase; si no existe, se genera uno
// deterministico y se escribe en la tabla para futuras corridas.
//
const NS_EMPRESA = 'c6a31b10-8f2d-11ee-8c99-0242ac120002';
const NS_AGENTE  = 'c6a31b11-8f2d-11ee-8c99-0242ac120002';

let supabaseEmpresaMap = new Map(); // empresa -> empresa_id (reusado desde Supabase)
let supabaseAgenteMap  = new Map(); // nombre   -> agente_id   (reusado desde Supabase)

function uuidStringToBytes(id) {
  const hex = id.replace(/-/g, '');
  const bytes = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return Buffer.from(bytes);
}

function formatearUuid(bytes) {
  const h = (b) => b.toString(16).padStart(2, '0');
  return `${h(bytes[0])}${h(bytes[1])}${h(bytes[2])}${h(bytes[3])}-${h(bytes[4])}${h(bytes[5])}-${h(bytes[6])}${h(bytes[7])}-${h(bytes[8])}${h(bytes[9])}-${h(bytes[10])}${h(bytes[11])}${h(bytes[12])}${h(bytes[13])}${h(bytes[14])}${h(bytes[15])}`;
}

/** UUID v5 deterministico (SHA-1) sobre namespace fijo + nombre. */
function idEstable(namespace, nombre) {
  const nsBytes = uuidStringToBytes(namespace);
  const nameBytes = Buffer.from(String(nombre), 'utf8');
  const hash = crypto.createHash('sha1').update(Buffer.concat([nsBytes, nameBytes])).digest();
  const b = Buffer.from(hash.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50; // version 5
  b[8] = (b[8] & 0x3f) | 0x80; // variant 1024 (RFC 4122)
  return formatearUuid(b);
}

/** Carga un mapa nombre -> id desde Supabase, reusando IDs ya guardados. */
async function cargarMapaIdsDesdeSupabase(tabla, idCol, nombreCol) {
  const mapa = new Map();
  try {
    const { data, error } = await supabase
      .from(tabla)
      .select(`${nombreCol},${idCol}`)
      .not(idCol, 'is', null);
    if (error) throw error;
    for (const f of data || []) {
      const nom = String(f[nombreCol] || '').trim();
      const id = String(f[idCol] || '').trim();
      if (nom && id && !mapa.has(nom)) mapa.set(nom, id);
    }
  } catch (e) {
    console.warn(`⚠️ No se pudo cargar mapa ${tabla}.${idCol}: ${e.message}`);
  }
  return mapa;
}

function resolverEmpresaId(empresa, empresaIdMapDropdown) {
  if (!empresa) return null;
  if (supabaseEmpresaMap.has(empresa)) return supabaseEmpresaMap.get(empresa);
  if (empresaIdMapDropdown.has(empresa)) return empresaIdMapDropdown.get(empresa);
  return idEstable(NS_EMPRESA, empresa);
}

function resolverAgenteId(nombre) {
  if (supabaseAgenteMap.has(nombre)) return supabaseAgenteMap.get(nombre);
  return idEstable(NS_AGENTE, nombre);
}

function resolverFechaCorto(texto, anioReferencia, hoy) {
  const m = String(texto || '').match(/(\d{1,2})\s+([a-záéíóúñ]+)/i);
  if (!m) return null;
  const mes = mesDesdeTexto(m[2]);
  if (!mes) return null;
  const fecha = `${anioReferencia}-${String(mes).padStart(2,'0')}-${String(parseInt(m[1], 10)).padStart(2,'0')}`;
  return ajustarVentana(fecha, hoy);
}

/** Lee los bloques detallados .epx-rank-det-t / .epx-b14 del ranking. */
async function extraerDetallesB14(page) {
  return await page.evaluate(() => {
    const limpiar = (t = '') => String(t ?? '').replace(/\s+/g, ' ').trim();
    const aNumero = (v) => {
      if (v === null || v === undefined) return null;
      const n = Number(String(v).trim().replace(/\s/g, '').replace(',', '.'));
      return Number.isFinite(n) ? n : null;
    };
    const mesDesdeTexto = (texto) => {
      const c = String(texto || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 3);
      return { ene:1,feb:2,mar:3,abr:4,may:5,jun:6,jul:7,ago:8,sep:9,oct:10,nov:11,dic:12 }[c] || null;
    };
    const detalles = [];
    document.querySelectorAll('td').forEach((td) => {
      const det = td.querySelector('.epx-rank-det-t');
      const b14 = td.querySelector('.epx-b14');
      if (!det || !b14) return;
      const b = det.querySelector('b');
      const nombre = limpiar(b ? b.textContent : '');
      if (!nombre) return;
      const aria = limpiar(b14.getAttribute('aria-label') || '');
      const leg = b14.querySelector('.epx-b14-leg');
      const legText = limpiar(leg ? leg.textContent : '');
      const dias = [];
      td.querySelectorAll('.epx-b14-col').forEach((col) => {
        const i = col.querySelector('.epx-b14-v');
        const horas = i ? aNumero(i.textContent) : null;
        if (horas !== null) dias.push({ fechaTexto: limpiar(col.getAttribute('title') || ''), horas });
      });
      let totalHoras = null, promedio = null;
      const mt = aria.match(/([\d.,]+)\s*h en total/); if (mt) totalHoras = aNumero(mt[1]);
      const mp = aria.match(/([\d.,]+)\s*h al d[ií]a en promedio/); if (mp) promedio = aNumero(mp[1]);
      let mejorDiaTexto = null, mejorDiaHoras = null;
      const mm = legText.match(/mejor d[ií]a:\s*([^,\d]+?)\s*,\s*([\d.,]+)\s*h/i);
      if (mm) { mejorDiaTexto = limpiar(mm[1]); mejorDiaHoras = aNumero(mm[2]); }
      let fechaRango = null;
      const mr = aria.match(/del\s+(\d{1,2})\s+([a-záéíóúñ]+)\s+al\s+(\d{1,2})\s+([a-záéíóúñ]+)/i);
      if (mr) fechaRango = { d: parseInt(mr[1],10), m: mesDesdeTexto(mr[2]) };
      detalles.push({ nombre, dias, totalHoras, promedio, mejorDiaTexto, mejorDiaHoras, fechaRango, periodoDias: dias.length, periodoTotal: totalHoras });
    });
    return detalles;
  });
}



/** Identificador de corrida, con el formato que ya usa la tabla. */
function generarRunId(ahora = new Date()) {
  return `run_${ahora.toISOString().replace(/:/g, '-')}`;
}

/**
 * Resuelve con qué asesor se escribe en "asesores_comerciales" y con qué datos
 * de identidad (correo, nombre, uid y empresa) para que las filas nuevas sean
 * del mismo asesor que las que ya hay.
 *
 * Orden de resolución:
 *   1. ASESOR_ALIAS (variable de entorno): manda sobre todo lo demás.
 *   2. La identidad ya registrada cuyo correo es el del login.
 *   3. Si la tabla tiene un único asesor, se reutiliza su identidad.
 *   4. Último recurso: el prefijo del correo de login.
 */
async function resolverAsesor() {
  const { data: filas } = await supabase
    .from('asesores_comerciales')
    .select('asesor,asesor_email,asesor_nombre,asesor_uid,empresa_nombre')
    .limit(1000);

  const identidades = new Map();
  for (const f of filas || []) {
    if (!f.asesor) continue;
    const previo = identidades.get(f.asesor) || {};
    identidades.set(f.asesor, {
      asesor: f.asesor,
      email: f.asesor_email || previo.email || null,
      nombre: f.asesor_nombre || previo.nombre || null,
      uid: f.asesor_uid || previo.uid || null,
      empresa: f.empresa_nombre || previo.empresa || null,
    });
  }

  const alias = (process.env.ASESOR_ALIAS || '').trim();
  if (alias) {
    const base = identidades.get(alias) || {};
    return {
      asesor: alias,
      email: base.email || process.env.ASESOR_EMAIL || null,
      nombre: base.nombre || process.env.ASESOR_NOMBRE || null,
      uid: base.uid || process.env.ASESOR_UID || null,
      empresa: base.empresa || process.env.ASESOR_EMPRESA || null,
    };
  }

  const emailLogin = (process.env.EMPOWER_EMAIL || '').trim().toLowerCase();
  for (const meta of identidades.values()) {
    if (meta.email && meta.email.trim().toLowerCase() === emailLogin) return meta;
  }

  if (identidades.size === 1) return [...identidades.values()][0];

  const prefijo = (process.env.EMPOWER_EMAIL || '').split('@')[0].trim() || 'contacto';
  return { asesor: prefijo, email: process.env.EMPOWER_EMAIL || null, nombre: null, uid: null, empresa: null };
}

/**
 * Mapa de "nombre de supervisor" -> id de recruiter.
 *
 * El portal muestra el nombre corto del supervisor ("Carian Silvera",
 * "Francisco Campos") y `recruiters.full_name` es el nombre largo
 * ("Carian Carolina Silvera Reyes"). Comparar sólo con full_name dejaba
 * `suppervisot_id` en NULL para casi todo el equipo. Se indexa por las tres
 * claves que sirven (full_name, sup_name y alias) y, para los nombres con
 * errata ("Franciscoe Eloy Campos Medrano"), se acepta un parecido de
 * distancia 1 o 2 siempre que compartan los primeros caracteres.
 */
function construirMapaSupervisores(recruiters) {
  const mapa = new Map();
  const candidatos = [];
  for (const r of recruiters || []) {
    const claves = [r.full_name, r.sup_name, r.alias].map(normalizarClave).filter(Boolean);
    for (const clave of claves) {
      if (!mapa.has(clave)) mapa.set(clave, r.id);
      if (!candidatos.some((c) => c.clave === clave)) candidatos.push({ clave, id: r.id });
    }
  }
  return { mapa, candidatos };
}

/** Id del recruiter que corresponde a un supervisor del portal (o null). */
function resolverSupervisor(nombre, mapa, candidatos) {
  const clave = normalizarClave(nombre);
  if (!clave) return null;
  if (mapa.has(clave)) return mapa.get(clave);
  let mejor = null;
  let mejorDistancia = Infinity;
  for (const c of candidatos) {
    if (c.clave.slice(0, 4) !== clave.slice(0, 4)) continue;
    const d = distanciaLevenshtein(clave, c.clave);
    if (d < mejorDistancia) { mejorDistancia = d; mejor = c.id; }
  }
  return mejorDistancia <= 2 ? mejor : null;
}

function hoyCaracas(ahora = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora);
}

async function cerrarCookies(page) {
  const banner = page.locator('#el-ck-banner');
  const visible = (await banner.count()) > 0 && (await banner.isVisible().catch(() => false));
  if (!visible) return;
  console.log('→ Banner de cookies detectado, cerrándolo...');
  const btnAceptar = page.locator('#ck1-ok, #ck1-ok button, button#ck1-ok').first();
  if ((await btnAceptar.count()) > 0) {
    await btnAceptar.click({ timeout: 5000 }).catch(() => {});
  } else {
    const btnFallback = banner.locator('button').first();
    if ((await btnFallback.count()) > 0) {
      await btnFallback.click({ timeout: 5000 }).catch(() => {});
    }
  }
  await page.waitForFunction(() => { const b = document.querySelector('#el-ck-banner'); return !b || b.offsetParent === null || getComputedStyle(b).display === 'none'; }, { timeout: 10000 }).catch(() => {});
}

async function cerrarTutorial(page) {
  const capa = page.locator('#tutCapa');
  if ((await capa.count()) > 0 && (await capa.isVisible().catch(() => false))) {
    console.log('→ Tutorial del panel detectado, cerrándolo...');
    const btnSaltar = page.locator('#tutSalta');
    if ((await btnSaltar.count()) > 0) { await btnSaltar.click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(600); }
  }
  await page.evaluate(() => { let estilo = document.getElementById('epxTutOff'); if (!estilo) { estilo = document.createElement('style'); estilo.id = 'epxTutOff'; estilo.textContent = '.tut-velo,.tut-halo{pointer-events:none !important}#tutCapa{display:none !important}'; document.head.appendChild(estilo); } document.getElementById('tutCapa')?.remove(); }).catch(() => {});
}

async function login(page) {
  console.log('→ Navegando al dashboard...');
  await page.goto(EMPOWER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  await cerrarCookies(page);
  await page.waitForTimeout(1500);
  const tienePassword = await page.locator('input[type="password"]').count();
  if (tienePassword > 0) {
    console.log('→ Formulario de login detectado, iniciando sesión...');
    const emailInput = page.locator('#email');
    const passInput = page.locator('#password');
    await emailInput.fill(EMPOWER_EMAIL);
    await passInput.fill(EMPOWER_PASS);
    const btn = page.locator('#btnLogin');
    if ((await btn.count()) > 0) { await btn.click({ timeout: 10000 }); } else { await passInput.press('Enter'); }
    await page.waitForSelector('div.epx-sect h3, #epxTabBtn-gente, table', { timeout: 60000 });
    await cerrarTutorial(page);
  } else {
    await cerrarTutorial(page);
    console.log('→ Sesión ya activa.');
  }
}

async function upsertPorLotes(tabla, filas, conflictColumns) {
  let escritos = 0, errores = 0;
  for (let i = 0; i < filas.length; i += TAMANO_LOTE) {
    const lote = filas.slice(i, i + TAMANO_LOTE);
    const { error } = await supabase.from(tabla).upsert(lote, { onConflict: conflictColumns });
    if (!error) { escritos += lote.length; continue; }
    const numeroLote = Math.floor(i / TAMANO_LOTE) + 1;
    console.warn(`⚠️ Lote ${numeroLote} de "${tabla}" falló. Reintentando fila por fila...`);
    for (const fila of lote) {
      const { error: errorFila } = await supabase.from(tabla).upsert(fila, { onConflict: conflictColumns });
      if (errorFila) { errores++; } else { escritos++; }
    }
  }
  if (errores > 0) console.warn(`⚠️ ${errores} registro(s) de "${tabla}" no se pudieron escribir.`);
  return { escritos, errores };
}

async function extraerRanking(page) {
  return await page.evaluate(() => {
    const limpiar = (t = '') => String(t ?? '').replace(/\s+/g, ' ').trim();
    const normalizarNombre = (nombre) => limpiar(nombre).replace(/^\d+\.\s*/, '');
    const items = [];
    const filas = document.querySelectorAll('table tbody tr');
    if (filas.length > 0) {
      filas.forEach((tr) => {
        const tds = tr.querySelectorAll('td');
        if (tds.length < 2) return;
        // Columna 0 es "#" (número), columna 1 es el nombre en la tabla de ranking
        const nombreCol = /^\d+$/.test(limpiar(tds[0]?.textContent)) ? 1 : 0;
        const nombreB = tds[nombreCol]?.querySelector('b');
        const nombre = normalizarNombre(nombreB ? nombreB.textContent : tds[nombreCol]?.textContent);
        if (!nombre) return;
        if (/^\d+$/.test(nombre)) return;
        if (/asesor/i.test(nombre)) return;
        let horasPorDia = '', frenteAlResto = '', clasificacion = '';
        for (let i = nombreCol + 1; i < tds.length; i++) {
          const texto = limpiar(tds[i].textContent);
          if (!texto) continue;
          const mHoras = texto.match(/(\d+[.,]\d+)\s*h/i); if (mHoras && !horasPorDia) horasPorDia = mHoras[1] + ' h';
          const mFrente = texto.match(/([\d.,]+\s*[×x]\s*la\s*mediana)/i); if (mFrente && !frenteAlResto) frenteAlResto = mFrente[1];
          if (/bajo|sobre|encima|debajo/i.test(texto) && !clasificacion) clasificacion = texto;
        }
        const sparkline_titles = [];
        const celdaImagen = tds[tds.length - 1];
        const roleImg = celdaImagen ? celdaImagen.querySelector('[role="img"]') : null;
        if (roleImg) {
          const label = roleImg.getAttribute('aria-label') || '';
          sparkline_titles.push(label);
        }
        tr.querySelectorAll('svg rect').forEach((rect) => { const titleEl = rect.querySelector('title'); const title = rect.getAttribute('title') || rect.title || (titleEl ? titleEl.textContent : ''); if (title) sparkline_titles.push(title); });
        const svgSpark = (celdaImagen ? celdaImagen.querySelector('svg.epx-spark') : null) || tr.querySelector('svg.epx-spark');
        const ariaSpark = svgSpark ? (svgSpark.getAttribute('aria-label') || '') : '';
        const empEl = tr.querySelector('td.epx-rank-emp-c, .ps.epx-rank-empm');
        const empresa = limpiar(empEl ? empEl.textContent : '');
        items.push({ nombre, horas_por_dia: horasPorDia, frente_al_resto: frenteAlResto, clasificacion: clasificacion, sparkline_titles, aria: ariaSpark, empresa });
      });
    }
    if (items.length === 0) {
      const cards = document.querySelectorAll('.epx-card.epx-rank');
      cards.forEach((card) => {
        const nombreEl = card.querySelector('.epx-rank-quien, .quien, [data-quien], b') || card;
        const nombreB = nombreEl.querySelector ? nombreEl.querySelector('b') : null;
        const nombre = normalizarNombre(nombreB ? nombreB.textContent : nombreEl.textContent);
        if (!nombre) return;
        if (/^\d+$/.test(nombre)) return;
        if (/asesor/i.test(nombre)) return;
        const textoCompleto = limpiar(card.textContent);
        let horasPorDia = ''; const mHoras = textoCompleto.match(/(\d+[.,]\d+)\s*h/i); if (mHoras) horasPorDia = mHoras[0];
        let frenteAlResto = ''; const mFrente = textoCompleto.match(/([\d.,]+\s*veces\s*la\s*mediana)/i); if (mFrente) frenteAlResto = mFrente[1];
        let clasificacion = ''; const mClas = textoCompleto.match(/(bajo\s*el\s*resto|sobre\s*el\s*resto|encima\s*del\s*resto|debajo\s*del\s*resto)/i); if (mClas) clasificacion = mClas[1];
        const sparkline_titles = []; card.querySelectorAll('svg rect').forEach((rect) => { const titleEl = rect.querySelector('title'); const title = rect.getAttribute('title') || rect.title || (titleEl ? titleEl.textContent : ''); if (title) sparkline_titles.push(title); });
        const roleImg = card.querySelector('[role="img"]');
        if (roleImg) { const label = roleImg.getAttribute('aria-label') || ''; sparkline_titles.push(label); }
        const svgSpark = card.querySelector('svg.epx-spark');
        const ariaSpark = svgSpark ? (svgSpark.getAttribute('aria-label') || '') : '';
        const empEl = card.querySelector('td.epx-rank-emp-c, .ps.epx-rank-empm, [data-empresa]');
        const empresa = limpiar(empEl ? empEl.textContent : '');
        items.push({ nombre, horas_por_dia: horasPorDia, frente_al_resto: frenteAlResto, clasificacion, sparkline_titles, aria: ariaSpark, empresa });
      });
    }
    return items;
  });
}

const MESES2 = { ene:1, feb:2, mar:3, abr:4, may:5, jun:6, jul:7, ago:8, sep:9, oct:10, nov:11, dic:12 };

const DIAS_SEMANA = { dom:0, lun:1, mar:2, mie:3, jue:4, vie:5, sab:6 };

/** Día de la semana de una fecha ISO (0 = domingo). */
function diaSemanaISO(fecha) {
  const [a, m, d] = String(fecha).split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

/** Mes (1-12) a partir de su nombre abreviado en español. */
function mesDesdeTexto(texto) {
  const clave = String(texto || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 3);
  return MESES2[clave] || null;
}

/**
 * Fija el año de una fecha "día + mes" usando el día de la semana que trae el
 * portal ("mié 7 oct"). El texto no trae año, y quedarse con el año de
 * referencia rompe en dos casos:
 *
 *   - la ventana cruza el 31 de diciembre (los días de enero son del año
 *     siguiente, no del anterior);
 *   - el portal fecha por UTC y nosotros por Caracas, así que su ventana
 *     puede terminar "mañana" y ese día pertenece al año que viene.
 *
 * Con el día de la semana la fecha es exacta: se prueba el año de referencia
 * y sus vecinos, y se queda con el que coincide.
 */
function resolverAnio(dia, mes, diaSemanaTexto, anioReferencia) {
  const clave = diaSemanaTexto
    ? DIAS_SEMANA[String(diaSemanaTexto).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 3)]
    : null;
  if (clave === null || clave === undefined) return anioReferencia;
  for (const anio of [anioReferencia, anioReferencia - 1, anioReferencia + 1]) {
    const fecha = `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    if (diaSemanaISO(fecha) === clave) return anio;
  }
  return anioReferencia;
}

function parsearRectTitle(title, anioReferencia) {
  if (!title || typeof title !== 'string') return null;
  const partes = title.split(':');
  if (partes.length < 2) return null;
  const fechaTexto = partes[0].trim();
  const horasTexto = partes.slice(1).join(':').trim();
  // "mié 7 oct" (con día de la semana) o "7 oct" (sin él)
  const matchFecha = fechaTexto.match(/^\s*(?:([a-záéíóúñ]{3})\.?\s+)?(\d{1,2})\s+([a-záéíóúñ]{3,})\s*$/i);
  if (!matchFecha) return null;
  const diaSemanaTexto = matchFecha[1] || null;
  const dia = parseInt(matchFecha[2], 10);
  const mes = mesDesdeTexto(matchFecha[3]);
  if (!mes) return null;
  const anio = resolverAnio(dia, mes, diaSemanaTexto, anioReferencia);
  const horasNumStr = horasTexto.replace(/[^\d.,]/g, '').replace(',', '.');
  const horas = parseFloat(horasNumStr) || 0.0;
  return { fecha: `${anio}-${String(mes).padStart(2,'0')}-${String(dia).padStart(2,'0')}`, horas: Number(horas.toFixed(2)) };
}

/**
 * Series del texto alternativo del gráfico ("Día por día: 2,8; 0,0; ...").
 * Se usa sólo como respaldo cuando el gráfico no trae barras con título.
 * Las fechas se recorren como días de verdad para que una ventana que cruza
 * el cambio de mes (o de año) no produzca fechas imposibles.
 */
function parsearImgAlt(alt, anioReferencia) {
  if (!alt || typeof alt !== 'string') return [];
  const resultados = [];
  const matchDias = alt.match(/Día por día:\s*([^."]+)/i);
  if (!matchDias) return resultados;
  const valoresDia = matchDias[1].split(';').map(v => v.trim()).filter(Boolean);
  const matchRango = alt.match(/del\s+(\d{1,2})\s+([a-záéíóúñ]+)\s+al\s+(\d{1,2})\s+([a-záéíóúñ]+)/i);
  if (!matchRango) return resultados;
  const diaInicio = parseInt(matchRango[1], 10);
  const mesInicio = mesDesdeTexto(matchRango[2]);
  const diaFin = parseInt(matchRango[3], 10);
  const mesFin = mesDesdeTexto(matchRango[4]);
  if (!mesInicio || !mesFin) return resultados;
  // La ventana arranca en el año de referencia y el cambio de año lo hace el
  // propio recorrido de días ("del 20 dic al 2 ene" termina el 2 de enero
  // del año siguiente).
  let fecha = `${anioReferencia}-${String(mesInicio).padStart(2,'0')}-${String(diaInicio).padStart(2,'0')}`;
  const totalDias = Math.min(valoresDia.length, 31);
  for (let i = 0; i < totalDias; i++) {
    const horasStr = valoresDia[i].replace(',', '.');
    const horas = parseFloat(horasStr) || 0.0;
    resultados.push({ fecha, horas: Number(horas.toFixed(2)) });
    fecha = sumarDiasCaracas(fecha, 1);
  }
  return resultados;
}

/**
 * Descarta las fechas que todavía no han ocurrido.
 *
 * El portal fecha por UTC y nosotros por Caracas: de noche, su ventana
 * termina "mañana". Esa barra todavía no tiene datos (0,0 h) y antes se la
 * corría un año para atrás, lo que llenaba la base de filas con fecha de 2025
 * que después ensuciaban cualquier GROUP BY por fecha.
 */
function ajustarVentana(fecha, hoy) {
  if (!fecha) return null;
  if (hoy && fecha > hoy) return null;
  return fecha;
}

function parsearAriaSparkline(aria) {
  if (!aria || typeof aria !== 'string') return { total: null, mejor: null, dias: null };
  const mTotal = aria.match(/:\s*([\d.,]+)\s*h en total/);
  const mMejor = aria.match(/mejor d[ií]a\s+([\d.,]+)\s*h/);
  const mDias = aria.match(/^\s*(\d+)\s*d[ií]as/);
  const num = (m) => (m ? parseFloat(m[1].replace(',', '.')) : null);
  return { total: num(mTotal), mejor: num(mMejor), dias: mDias ? parseInt(mDias[1], 10) : null };
}

function prepararFilasRanking(items, vista, medida, anioReferencia, hoy, columnaHoras = 'horas_del_dia', conMetricas = false, empresaIdMap = null, detallesMap = null) {
  const filas = [];
  const vistas = new Set();
  const detalles = detallesMap || new Map();
  for (const item of items) {
    const nombre = (item.nombre || '').replace(/^\d+\.\s*/, '').trim();
    if (!nombre) continue;
    if (/^\d+$/.test(nombre)) continue;
    if (/asesor/i.test(nombre)) continue;
    const horasPorDia = (item.horas_por_dia || '').trim() || null;
    const frenteAlResto = (item.frente_al_resto || '').trim() || null;
    const clasificacion = (item.clasificacion || '').trim() || null;
    const empresa = (item.empresa || '').trim() || null;
    const empresaId = resolverEmpresaId(empresa, empresaIdMap || new Map());
    const agenteId = resolverAgenteId(nombre);
    const det = detalles.get(nombre);
    const dias = [];
    if (det && det.dias && det.dias.length) {
      let fechaStr = null;
      if (det.fechaRango && det.fechaRango.m) {
        fechaStr = `${anioReferencia}-${String(det.fechaRango.m).padStart(2,'0')}-${String(det.fechaRango.d).padStart(2,'0')}`;
      }
      for (let i = 0; i < det.dias.length; i++) {
        if (i > 0 && fechaStr) fechaStr = sumarDiasCaracas(fechaStr, 1);
        else if (!fechaStr) continue;
        const fecha = ajustarVentana(fechaStr, hoy);
        if (!fecha) continue;
        dias.push({ fecha, horas: det.dias[i].horas !== null && !Number.isNaN(det.dias[i].horas) ? det.dias[i].horas : 0 });
      }
    }
    if (dias.length === 0) {
      for (const title of (item.sparkline_titles || [])) {
        const parsedRect = parsearRectTitle(title, anioReferencia);
        if (!parsedRect) continue;
        const fecha = ajustarVentana(parsedRect.fecha, hoy);
        if (!fecha) continue;
        dias.push({ fecha, horas: parsedRect.horas });
      }
    }
    if (dias.length === 0) {
      for (const title of (item.sparkline_titles || [])) {
        for (const p of parsearImgAlt(title, anioReferencia)) {
          const fecha = ajustarVentana(p.fecha, hoy);
          if (!fecha) continue;
          dias.push({ fecha, horas: p.horas });
        }
      }
    }
    if (dias.length === 0) continue;
    const suma = dias.reduce((acc, d) => acc + d.horas, 0);
    const conProduccion = dias.filter(d => d.horas > 0).length;
    let mejorCalculado = 0;
    let mejorFecha = null;
    for (const d of dias) {
      if (d.horas > mejorCalculado) { mejorCalculado = d.horas; mejorFecha = d.fecha; }
    }
    const promedioDesdeDetalle = (det && det.promedio !== null) ? det.promedio : (dias.length ? suma / dias.length : 0);
    const totalHorasDesdeDetalle = (det && det.totalHoras !== null) ? det.totalHoras : null;
    const aria = parsearAriaSparkline(item.aria);
    const totalHoras = totalHorasDesdeDetalle !== null ? totalHorasDesdeDetalle : (aria.total !== null ? aria.total : Number(suma.toFixed(2)));
    let mejorHoras = (det && det.mejorDiaHoras !== null) ? det.mejorDiaHoras : mejorCalculado;
    let mejorDiaFecha = (det && det.mejorDiaTexto) ? resolverFechaCorto(det.mejorDiaTexto, anioReferencia, hoy) : mejorFecha;
    if (mejorDiaFecha === null) {
      for (const d of dias) { if (d.horas === mejorCalculado && mejorCalculado > 0) { mejorDiaFecha = d.fecha; break; } }
    }
    const periodoDias = (det && det.periodoDias) ? det.periodoDias : dias.length;
    const periodoTotal = (det && det.periodoTotal !== null) ? det.periodoTotal : Number(suma.toFixed(2));
    for (const dia of dias) {
      const clave = `${dia.fecha}_${nombre.toLowerCase()}_${vista}_${medida}`;
      if (vistas.has(clave)) continue;
      vistas.add(clave);
      const fila = {
        fecha: dia.fecha, nombre,
        [columnaHoras]: dia.horas,
        horas_por_dia: horasPorDia, frente_al_resto: frenteAlResto, clasificacion,
      };
      if (conMetricas) {
        fila.empresa = empresa;
        fila.empresa_id = empresaId;
        fila.agente_id = agenteId;
        fila.vista = vista;
        fila.medida = medida;
        fila.total_horas = Number(totalHoras.toFixed ? totalHoras.toFixed(2) : totalHoras);
        fila.promedio_14d = Number(promedioDesdeDetalle.toFixed ? promedioDesdeDetalle.toFixed(2) : promedioDesdeDetalle);
        fila.mejor_dia_horas = Number(mejorHoras.toFixed ? mejorHoras.toFixed(2) : mejorHoras);
        fila.mejor_dia_fecha = mejorDiaFecha;
        fila.dias_con_produccion = conProduccion;
        fila.periodo_dias = periodoDias;
        fila.periodo_total_horas = Number(periodoTotal.toFixed ? periodoTotal.toFixed(2) : periodoTotal);
      }
      filas.push(fila);
    }
  }
  return filas;
}async function esperarRanking(page) {
  await page.waitForSelector('h3, .epx-card.epx-rank, table', { timeout: 30000 });
  await page.waitForTimeout(1500);
}

async function clickRankingButton(page, selector) {
  const btn = page.locator(selector);
  const count = await btn.count();
  if (count === 0) throw new Error(`No se encontró el botón ${selector}`);
  const ariaPressed = await btn.getAttribute('aria-pressed');
  const className = await btn.getAttribute('class') || '';
  const yaActivo = ariaPressed === 'true' || className.includes('on');
  if (!yaActivo) {
    console.log(`→ Haciendo clic en ${selector}...`);
    await btn.click({ timeout: 10000 });
    await esperarRanking(page);
  } else {
    console.log(`→ ${selector} ya está activo.`);
    await esperarRanking(page);
  }
}

async function extraerEquipo(page) {
  return await page.evaluate(() => {
    const limpiar = (t = '') => String(t ?? '').replace(/\s+/g, ' ').trim();
    const equipo = [];
    const tablas = document.querySelectorAll('table');
    let tablaEquipo = null, headersEquipo = [];
    let tablaSupervisor = null, headersSupervisor = [];
    for (const tabla of tablas) {
      if (tabla.offsetParent === null) continue;
      const thead = tabla.querySelector('thead');
      if (!thead) continue;
      const headers = Array.from(thead.querySelectorAll('th')).map(th => limpiar(th.textContent).toLowerCase());
      if (headers.includes('nombre') && headers.includes('fuente') && headers.some(h => h.includes('falta'))) {
        tablaEquipo = tabla; headersEquipo = headers; continue;
      }
      if (headers.includes('nombre') && headers.includes('supervisor')) {
        tablaSupervisor = tabla; headersSupervisor = headers; continue;
      }
    }
    if (!tablaEquipo) return equipo;
    const indiceColumna = (headers, ...alias) => {
      for (const nombre of alias) { const e = headers.findIndex(h => h === nombre); if (e !== -1) return e; }
      for (const nombre of alias) { const p = headers.findIndex(h => h.includes(nombre)); if (p !== -1) return p; }
      return -1;
    };
    const col = {
      nombre: indiceColumna(headersEquipo, 'nombre'),
      fuente: indiceColumna(headersEquipo, 'fuente'),
      horasAprobadas: indiceColumna(headersEquipo, 'horas aprobadas','aprobadas'),
      enEsperaQc: indiceColumna(headersEquipo, 'en espera del qc','en espera de qc','espera del qc','espera de qc','qc'),
      noAprobadas: indiceColumna(headersEquipo, 'no aprobadas','rechazadas'),
      falta: indiceColumna(headersEquipo, 'qué le falta','que le falta','falta'),
    };
    const supMap = new Map();
    if (tablaSupervisor) {
      const colSup = {
        nombre: indiceColumna(headersSupervisor, 'nombre'),
        supervisor: indiceColumna(headersSupervisor, 'supervisor'),
      };
      if (colSup.nombre >= 0 && colSup.supervisor >= 0) {
        tablaSupervisor.querySelectorAll('tbody tr').forEach((tr) => {
          const tds = tr.querySelectorAll('td');
          if (tds.length < headersSupervisor.length) return;
          const nombre = limpiar(tds[colSup.nombre]?.textContent);
          if (!nombre) return;
          const celdaSup = tds[colSup.supervisor];
          const selectEl = celdaSup?.querySelector('select');
          let supervisor = '';
          if (selectEl) {
            const idx = selectEl.selectedIndex;
            if (idx >= 0 && idx < selectEl.options.length) {
              supervisor = selectEl.options[idx].text || selectEl.value || '';
            } else {
              supervisor = selectEl.value || '';
            }
          } else {
            supervisor = limpiar(celdaSup?.textContent) || '';
          }
          supervisor = limpiar(supervisor);
          supMap.set(nombre.toLowerCase(), supervisor);
        });
      }
    }
    tablaEquipo.querySelectorAll('tbody tr').forEach((tr) => {
      const tds = tr.querySelectorAll('td');
      if (tds.length < headersEquipo.length) return;
      const nombre = limpiar(tds[col.nombre]?.textContent);
      if (!nombre) return;
      const fuente = limpiar(tds[col.fuente]?.textContent);
      const horasAprobadas = limpiar(tds[col.horasAprobadas]?.textContent) || '0';
      const enEsperaQc = limpiar(tds[col.enEsperaQc]?.textContent) || '0';
      const noAprobadas = limpiar(tds[col.noAprobadas]?.textContent) || '0';
      const celdaFalta = col.falta >= 0 ? tds[col.falta] : null;
      const queFalta = celdaFalta ? limpiar(celdaFalta.textContent) : '';
      const supervisor = supMap.get(nombre.toLowerCase()) || '';
      equipo.push({ nombre, fuente, horas_aprobadas: horasAprobadas, en_espera_qc: enEsperaQc, no_aprobadas: noAprobadas, que_falta: queFalta, supervisor });
    });
    return equipo;
  });
}

async function abrirTab(page, tabId) {
  const tab = page.locator(`#${tabId}`);
  const count = await tab.count();
  if (count === 0) { console.warn(`⚠️ No se encontró la pestaña #${tabId}`); return false; }
  const ariaSelected = await tab.getAttribute('aria-selected');
  if (ariaSelected !== 'true') {
    console.log(`→ Abriendo pestaña #${tabId}...`);
    await cerrarTutorial(page);
    await tab.click({ timeout: 10000 });
    await page.waitForTimeout(1500);
  } else {
    console.log(`→ Pestaña #${tabId} ya está activa.`);
  }
  return true;
}

async function extraerCalidad(page) {
  return await page.evaluate(() => {
    const MESES = { ene:1, feb:2, mar:3, abr:4, may:5, jun:6, jul:7, ago:8, sep:9, oct:10, nov:11, dic:12 };
    const limpiar = (t = '') => String(t ?? '').replace(/\s+/g, ' ').trim();
    const fichas = [];
    document.querySelectorAll('article.cq-ficha').forEach((article) => {
      const dataId = article.getAttribute('data-cqp') || '';
      if (!dataId) return;
      const nombre = limpiar(article.querySelector('.cq-f-nom')?.textContent);
      const categoria = Array.from(article.querySelectorAll('.cq-pill, .cq-marca')).map((p) => limpiar(p.textContent)).filter(Boolean).join(' · ');
      const contextos = Array.from(article.querySelectorAll('.cq-f-ctx .cq-sep-i')).map((el) => limpiar(el.textContent)).filter(Boolean);
      const contexto = contextos.join(' · ');
      const empresaContexto = contextos.find((value) => value !== 'Gente directa' && !/^Equipo de /i.test(value) && !/@/.test(value)) || null;
      let avisosNumero = null, avisosLimite = null, avisoExpira = null;
      const avisoTexto = limpiar(article.querySelector('.cq-med-t')?.textContent);
      const m = avisoTexto.match(/Aviso\s*(\d+)\s*de\s*(\d+)/i);
      if (m) { avisosNumero = parseInt(m[1], 10); avisosLimite = parseInt(m[2], 10); }
      const mExp = avisoTexto.match(/(\d{1,2}\s+[a-záéíóúñ]+\s+\d{4})/i);
      if (mExp) {
        const pf = mExp[1].match(/(\d{1,2})\s+([a-záéíóúñ]+)\s+(\d{4})/i);
        if (pf) {
          const mes = MESES[pf[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 3)];
          if (mes) avisoExpira = `${String(parseInt(pf[3], 10)).padStart(4,'0')}-${String(mes).padStart(2,'0')}-${String(parseInt(pf[1], 10)).padStart(2,'0')}`;
        }
      }
      const avisoCliente = limpiar(article.querySelector('.cq-decir .k .q, .cq-decir q')?.textContent) || null;
      const detalleMejora = limpiar(article.querySelector('.cq-decir-mas')?.textContent) || null;
      const tendencia = article.querySelector('.cq-marca.empeorando, .empeorando') ? 'empeorando' : null;
      const porText = limpiar(article.querySelector('.cq-f-por')?.textContent);
      const titleMatch = porText.match(/Aviso del cliente\s*:\s*([^·]+)/i);
      fichas.push({
        data_id: dataId,
        nombre,
        empresa: empresaContexto,
        categoria,
        avisos_numero: avisosNumero,
        avisos_limite: avisosLimite,
        aviso_expira: avisoExpira,
        aviso_cliente: avisoCliente,
        feedback_titulo: titleMatch ? limpiar(titleMatch[1]) : undefined,
        detalle_mejora: detalleMejora,
        tendencia,
        contexto,
        html_crudo: article.outerHTML || '',
      });
    });
    return fichas;
  });
}

function numeroLocal(texto) {
  const match = String(texto ?? '').match(/-?\d[\d.,]*/);
  if (!match) return null;
  const normalizado = match[0].includes(',') ? match[0].replace(/\./g, '').replace(',', '.') : match[0];
  const numero = Number(normalizado);
  return Number.isFinite(numero) ? numero : null;
}

function parsearDetalleCalidad(detalle, ficha) {
  const avisos = Array.isArray(detalle?.avisos) ? detalle.avisos : [];
  const cuentas = Array.isArray(detalle?.cuentas) ? detalle.cuentas : [];
  const feedbackDetalles = avisos.filter((aviso) => aviso.titulo || aviso.lo_que_pide_cliente).map((aviso) => ({
    titulo: aviso.titulo || null,
    lo_que_pide_cliente: aviso.lo_que_pide_cliente || null,
  }));
  const metricas = {
    horas_subidas: null,
    horas_aceptadas: null,
    horas_pendientes: null,
    horas_rechazadas: null,
    porcentaje_rechazado: null,
    rechazos_14d: null,
    ultima_actividad: null,
  };
  const cuentasNormalizadas = cuentas.map((cuenta, index) => {
    const valores = { ...metricas };
    for (const texto of cuenta.metricas || []) {
      const etiqueta = String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (/\bsubidas\b/.test(etiqueta)) valores.horas_subidas = numeroLocal(texto);
      else if (/\baceptadas\b/.test(etiqueta)) valores.horas_aceptadas = numeroLocal(texto);
      else if (/\bpendientes\b/.test(etiqueta)) valores.horas_pendientes = numeroLocal(texto);
      else if (/\brechazadas\b/.test(etiqueta)) valores.horas_rechazadas = numeroLocal(texto);
      else if (/\brechazado\b/.test(etiqueta)) valores.porcentaje_rechazado = String(texto).replace(/\s*rechazado\s*$/i, '').trim();
      else if (/\brechazos?\s+en\s+14\s+dias\b/.test(etiqueta)) valores.rechazos_14d = numeroLocal(texto);
      else if (/ultima actividad/.test(etiqueta)) valores.ultima_actividad = String(texto).replace(/^.*?[uú]lt[ií]ma actividad\s*/i, '').trim() || null;
    }
    return {
      data_id: ficha.data_id,
      cuenta_key: `${normalizarClave(ficha.empresa || 'sin empresa')}:${normalizarClave(cuenta.etiqueta || 'cuenta')}:${index}`,
      empresa: ficha.empresa || null,
      etiqueta: cuenta.etiqueta || null,
      es_actual: Boolean(cuenta.es_actual),
      estado: cuenta.estado || null,
      ...valores,
    };
  });
  return {
    feedback_titulo: feedbackDetalles[0]?.titulo || ficha.feedback_titulo || null,
    lo_que_pide_cliente: feedbackDetalles[0]?.lo_que_pide_cliente || null,
    feedback_detalles: feedbackDetalles,
    cuentas: cuentasNormalizadas,
  };
}

async function extraerDetalleCalidad(page, ficha) {
  const articulos = page.locator('article.cq-ficha');
  let articulo = null;
  for (let index = 0; index < await articulos.count(); index++) {
    const actual = articulos.nth(index);
    if ((await actual.getAttribute('data-cqp')) === ficha.data_id) {
      articulo = actual;
      break;
    }
  }
  if (!articulo) return null;
  const boton = articulo.locator('button.cq-ver');
  if (await boton.count() === 0) return null;
  const modal = page.locator('#cqVer');
  try {
    await boton.click({ timeout: 10000 });
    await modal.waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForFunction(() => {
      const detalle = document.querySelector('#cqVer');
      return Boolean(detalle && !detalle.querySelector('.cq-esq'));
    }, null, { timeout: 15000 });
    const datos = await modal.evaluate((root) => {
      const limpiar = (texto) => String(texto ?? '').replace(/\s+/g, ' ').trim();
      const avisos = Array.from(root.querySelectorAll('.cq-aviso-c')).map((aviso) => ({
        titulo: limpiar(aviso.querySelector('.cq-aviso-t')?.textContent),
        lo_que_pide_cliente: limpiar(aviso.querySelector('.cq-paso')?.textContent)
          .replace(/^Lo que pide el cliente:\s*/i, '')
          .replace(/\s*\(aún sin traducir\)\s*$/i, '') || null,
      }));
      const cuentas = Array.from(root.querySelectorAll('.cq-cta')).map((cuenta) => ({
        etiqueta: limpiar(cuenta.querySelector('.cq-cta-h > b')?.textContent),
        es_actual: cuenta.classList.contains('actual'),
        estado: limpiar(cuenta.querySelector('.cq-est')?.textContent) || null,
        metricas: Array.from(cuenta.querySelectorAll('.mb-mets .mb-met')).map((metrica) => limpiar(metrica.textContent)),
      }));
      return { avisos, cuentas };
    });
    return parsearDetalleCalidad(datos, ficha);
  } finally {
    if (await modal.count() > 0) {
      await modal.locator('.cq-x').click().catch(() => {});
      await modal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    }
  }
}

async function procesarEquipo(page) {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('👥 EQUIPO / SU EQUIPO → equipo_empowerlink + daily_podio.rechazadas');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const genteAbierta = await abrirTab(page, 'epxTabBtn-gente');
  if (!genteAbierta) {
    console.warn('⚠️ No se pudo abrir la pestaña "Su gente". Saltando equipo.');
    return { escritos: 0, errores: 0, cambiosSupervisor: 0 };
  }
  // Hacer clic en "Aprobadas" directamente (sin esperarRanking, que está
  // diseñado para la vista de ranking y hace timeout en la vista de equipo).
  const btnApr = page.locator(MEDIDA_BTN.apr);
  const btnCount = await btnApr.count();
  if (btnCount > 0) {
    const ariaPressed = await btnApr.getAttribute('aria-pressed');
    const className = await btnApr.getAttribute('class') || '';
    const yaActivo = ariaPressed === 'true' || className.includes('on');
    if (!yaActivo) {
      console.log('→ Haciendo clic en Aprobadas (equipo)...');
      await btnApr.click({ timeout: 10000 });
      await page.waitForTimeout(1500);
    } else {
      console.log('→ Aprobadas ya está activo (equipo).');
    }
  }
  const filasEquipo = await extraerEquipo(page);
  console.log(`   Miembros del equipo encontrados: ${filasEquipo.length}`);
  if (filasEquipo.length === 0) {
    console.warn('⚠️ No hay filas de equipo para escribir.');
    return { escritos: 0, errores: 0, cambiosSupervisor: 0 };
  }

  const vistas = new Set();
  const unicas = [];
  for (const f of filasEquipo) {
    const clave = f.nombre.toLowerCase();
    if (vistas.has(clave)) continue;
    vistas.add(clave);
    unicas.push(f);
  }

  // Obtener mapeo de supervisores: nombre del supervisor -> id (uuid) de recruiters.
  // Se usa para rellenar suppervisot_id en equipo_empowerlink (el trigger de la BD
  // intenta NEW.supervisor::uuid y falla con nombres de texto, dejando todo NULL).
  // El portal muestra el nombre corto del supervisor, así que se indexa por
  // full_name, sup_name y alias (ver construirMapaSupervisores).
  const { data: recruiters } = await supabase.from('recruiters').select('id, full_name, sup_name, alias');
  const { mapa: supMap, candidatos: supCandidatos } = construirMapaSupervisores(recruiters || []);

  const idsPorNombre = new Map();
  const idDe = (nombre) => {
    const clave = normalizarClave(nombre);
    if (!idsPorNombre.has(clave)) {
      idsPorNombre.set(clave, resolverSupervisor(nombre, supMap, supCandidatos));
    }
    return idsPorNombre.get(clave);
  };

  // Rellenar suppervisot_id en cada fila antes del upsert.
  unicas.forEach(f => { f.suppervisot_id = idDe(f.supervisor); });

  // Upsert: insertar nuevos y actualizar supervisor (y demás campos) de existentes.
  // La PK es `nombre`, por eso onConflict apunta a ella.
  // NO se escribe horas_aprobadas: ese campo es de get_podio_equipo (RPC), no
  // del scraper del portal (que lee la vista "Su gente" y puede traer un total
  // distinto al del ranking de aprobadas). Sobrescribirlo corrompe el total
  // mensual de los miembros Tier 2 (caso Richard: 52,8h vs 21,3h del portal).
  let escritos = 0, errores = 0;
  console.log(`→ Upsert ${unicas.length} registros en "equipo_empowerlink" (match por nombre)...`);
  const unicasSinHoras = unicas.map(({ horas_aprobadas, ...rest }) => rest);
  const { error } = await supabase.from('equipo_empowerlink').upsert(unicasSinHoras, { onConflict: 'nombre' });
  if (!error) {
    escritos = unicas.length;
  } else {
    errores = unicas.length;
    console.warn(`⚠️ Error upserteando en equipo_empowerlink: ${error.message}`);
  }

  // El trigger trg_sync_equipo_empowerlink_suppervisot_id hace
  // NEW.suppervisot_id := NEW.supervisor::uuid en cada INSERT, lo que falla con
  // nombres y deja suppervisot_id NULL en las filas recién insertadas. Corrige
  // las filas que lo queden NULL usando el mismo mapeo de recruiters.
  const { data: filasNull } = await supabase
    .from('equipo_empowerlink')
    .select('nombre, supervisor')
    .is('suppervisot_id', null);
  let corregidas = 0;
  for (const f of filasNull || []) {
    const sid = idDe(f.supervisor);
    if (sid) {
      const { error: updErr } = await supabase
        .from('equipo_empowerlink')
        .update({ suppervisot_id: sid })
        .eq('nombre', f.nombre);
      if (!updErr) corregidas++;
    }
  }
  if (corregidas > 0) console.log(`   ↳ suppervisot_id corregido en ${corregidas} fila(s)`);

  // ── Escribir rechazadas diarias en daily_podio ──
  const hoy = hoyCaracas();
  const runId = generarRunId();
  const filasRechazadas = unicas.map(f => ({
    fecha: hoy,
    nombre: f.nombre,
    horas_rechazadas_dia: aNumero(f.no_aprobadas) || 0
  }));

  console.log(`→ Escribiendo ${filasRechazadas.length} registros de rechazadas en "daily_podio" (fecha ${hoy})...`);
  const resRechazadas = await upsertPorLotes('daily_podio', filasRechazadas, 'fecha,nombre');
  console.log(`   ✅ ${resRechazadas.escritos} escritas | ${resRechazadas.errores} con error`);

  // ── Escribir a asesores_comerciales (row_type persona) ──
  // La identidad del asesor se resuelve contra lo que ya está en la tabla: si se
  // escribiera con una clave distinta a la de las filas previas, los datos
  // quedarían partidos en dos namespaces que el dashboard no une.
  const identidad = await resolverAsesor();
  console.log(`   ↳ asesor: "${identidad.asesor}" (${identidad.email || 'sin correo'})`);

  const filasAsesoresPersona = unicas.map(f => {
    const queFalta = f.que_falta || '';
    const rechazadas = aNumero(f.no_aprobadas);
    const enEspera = aNumero(f.en_espera_qc);
    const aprobadas = aNumero(f.horas_aprobadas);
    const detalle = {
      nombre: f.nombre,
      horas_aprobadas: aprobadas,
      horas_rechazadas: rechazadas,
      horas_en_espera: enEspera,
      falta_capacitacion: /capacitaci/i.test(queFalta),
      falta_examen: /examen/i.test(queFalta),
      falta_firma: /firma/i.test(queFalta),
      falta_datos_bancarios: /bancar/i.test(queFalta),
    };
    return {
      dedupe_key: `persona:${identidad.asesor}:${f.nombre}`,
      scraped_at: new Date().toISOString(),
      run_id: runId,
      row_type: 'persona',
      asesor: identidad.asesor,
      asesor_email: identidad.email,
      asesor_nombre: identidad.nombre,
      asesor_uid: identidad.uid,
      empresa_nombre: identidad.empresa,
      fecha: null,
      horas: null,
      horas_aprobadas: aprobadas,
      personas: null,
      nombre: f.nombre,
      horas_rechazadas: rechazadas,
      horas_en_espera: enEspera,
      falta_capacitacion: detalle.falta_capacitacion,
      falta_examen: detalle.falta_examen,
      falta_firma: detalle.falta_firma,
      falta_datos_bancarios: detalle.falta_datos_bancarios,
      payload: detalle,
    };
  });
  const resAsesoresPersona = await upsertPorLotes('asesores_comerciales', filasAsesoresPersona, 'dedupe_key');
  console.log(`   ✅ ${resAsesoresPersona.escritos} escritas en "asesores_comerciales" (persona) | ${resAsesoresPersona.errores} errores`);

  return { escritos, errores, cambiosSupervisor: 0, rechazadas: resRechazadas };
}

const VISTA_BTN = {
  directo: 'button:has-text("Su gente directa")',
  empresa: 'button:has-text("Gente de sus empresas")',
};

const MEDIDA_BTN = {
  prod: 'button:has-text("Producidas")',
  apr: 'button:has-text("Aprobadas")',
};

async function procesarRanking(page, hoy, anioReferencia) {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('📊 RANKING DE SU GENTE → daily_podio');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  await page.waitForSelector('button:has-text("Su gente directa"), button:has-text("Gente de sus empresas")', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);

  const combinaciones = [
    { vista: 'directo', medida: 'prod', tabla: 'daily_podio', conflict: 'fecha,nombre', columnaHoras: 'horas_del_dia' },
    { vista: 'directo', medida: 'apr', tabla: 'daily_podio', conflict: 'fecha,nombre', columnaHoras: 'horas_aprobadas_dia' },
  ];

  let totalEscritos = 0;
  let totalErrores = 0;
  const fechasEscritas = new Set();

  for (const comb of combinaciones) {
    console.log(`\n▶ Vista: ${comb.vista} | Medida: ${comb.medida} → Tabla: ${comb.tabla}`);
    await clickRankingButton(page, VISTA_BTN[comb.vista]);
    await clickRankingButton(page, MEDIDA_BTN[comb.medida]);
    const items = await extraerRanking(page);
    console.log(`   Personas encontradas: ${items.length}`);
    if (items.length === 0) { console.warn(`   ⚠️ No se encontraron personas para ${comb.vista}/${comb.medida}.`); continue; }
    const filas = prepararFilasRanking(items, comb.vista, comb.medida, anioReferencia, hoy, comb.columnaHoras);
    console.log(`   Filas diarias a escribir: ${filas.length}`);
    if (filas.length === 0) { console.warn(`   ⚠️ No se generaron filas válidas.`); continue; }
    for (const f of filas) fechasEscritas.add(f.fecha);
    const resultado = await upsertPorLotes(comb.tabla, filas, comb.conflict);
    totalEscritos += resultado.escritos;
    totalErrores += resultado.errores;
    console.log(`   ✅ ${resultado.escritos} escritas | ${resultado.errores} con error en "${comb.tabla}"`);
  }

  return { escritas: totalEscritos, errores: totalErrores, fechas: [...fechasEscritas] };
}

async function procesarComercios(page, hoy, anioReferencia) {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🏢 GENTE DE SUS EMPRESAS → podio_comercios');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  await page.waitForSelector('button:has-text("Su gente directa"), button:has-text("Gente de sus empresas")', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await clickRankingButton(page, VISTA_BTN.empresa);
  const empresaIdMapDropdown = new Map();
  try {
    const opciones = await page.evaluate(() => {
      const sel = document.querySelector('select[onchange*="epxRankEmp"]');
      if (!sel) return [];
      return Array.from(sel.options).map(o => ({ id: (o.value || '').trim(), name: (o.textContent || '').trim() }));
    });
    for (const o of opciones || []) {
      if (o.id && o.name) empresaIdMapDropdown.set(o.name, o.id);
    }
    console.log(`   Empresas con ID en dropdown: ${empresaIdMapDropdown.size}`);
  } catch (e) {
    console.warn('   ⚠️ No se pudo leer el mapa de IDs de empresa:', e.message);
  }
  supabaseEmpresaMap = await cargarMapaIdsDesdeSupabase('podio_comercios', 'empresa_id', 'empresa');
  supabaseAgenteMap  = await cargarMapaIdsDesdeSupabase('podio_comercios', 'agente_id', 'nombre');
  console.log(`   Empresas con ID en Supabase: ${supabaseEmpresaMap.size} | Agentes con ID en Supabase: ${supabaseAgenteMap.size}`);
  const identidad = await resolverAsesor();
  const runId = generarRunId();
  const datosAsesores = new Map();
  const combinaciones = [
    { vista: 'empresa', medida: 'prod', tabla: 'podio_comercios', conflict: 'fecha,nombre,vista,medida' },
    { vista: 'empresa', medida: 'apr', tabla: 'podio_comercios', conflict: 'fecha,nombre,vista,medida' },
  ];
  let totalEscritos = 0;
  let totalErrores = 0;
  for (const comb of combinaciones) {
    console.log(`\n▶ Vista: ${comb.vista} | Medida: ${comb.medida} → Tabla: ${comb.tabla}`);
    await clickRankingButton(page, VISTA_BTN[comb.vista]);
    await clickRankingButton(page, MEDIDA_BTN[comb.medida]);
    const items = await extraerRanking(page);
    console.log(`   Personas encontradas: ${items.length}`);
    if (items.length === 0) { console.warn(`   ⚠️ No se encontraron personas para ${comb.vista}/${comb.medida}.`); continue; }
    const detallesMap = new Map();
    try {
      const detalles = await extraerDetallesB14(page);
      for (const d of detalles) detallesMap.set(d.nombre, d);
      console.log(`   Detalles diarios leídos: ${detallesMap.size}`);
    } catch (e) {
      console.warn(`   ⚠️ No se pudieron leer los detalles diarios: ${e.message}`);
    }
    const filas = prepararFilasRanking(items, comb.vista, comb.medida, anioReferencia, hoy, 'horas_del_dia', true, empresaIdMapDropdown, detallesMap);
    console.log(`   Filas diarias a escribir: ${filas.length}`);
    if (filas.length === 0) { console.warn(`   ⚠️ No se generaron filas válidas.`); continue; }
    const filasConVistaMedida = filas.map(f => ({ ...f, vista: comb.vista, medida: comb.medida }));
    const resultado = await upsertPorLotes(comb.tabla, filasConVistaMedida, comb.conflict);
    totalEscritos += resultado.escritos;
    totalErrores += resultado.errores;
    console.log(`   ✅ ${resultado.escritos} escritas | ${resultado.errores} con error en "${comb.tabla}"`);
    for (const f of filas) {
      if (!f.fecha) continue;
      if (!datosAsesores.has(f.fecha)) {
        datosAsesores.set(f.fecha, { horas: 0, horasAprobadas: 0, personas: new Set() });
      }
      const d = datosAsesores.get(f.fecha);
      if (comb.medida === 'apr') {
        d.horasAprobadas += (f.horas_del_dia || 0);
      } else {
        d.horas += (f.horas_del_dia || 0);
        if (f.nombre) d.personas.add(f.nombre);
      }
    }
  }
  if (datosAsesores.size > 0) {
    const filasAsesores = [];
    for (const [fecha, d] of datosAsesores) {
      const horas = Number(d.horas.toFixed(2));
      const horasAprobadas = Number(d.horasAprobadas.toFixed(2));
      filasAsesores.push({
        dedupe_key: `diario:${identidad.asesor}:${fecha}`,
        scraped_at: new Date().toISOString(),
        run_id: runId,
        row_type: 'diario',
        asesor: identidad.asesor,
        asesor_email: identidad.email,
        asesor_nombre: identidad.nombre,
        asesor_uid: identidad.uid,
        empresa_nombre: identidad.empresa,
        fecha,
        horas,
        horas_aprobadas: horasAprobadas,
        personas: d.personas.size,
        nombre: null,
        payload: { fecha, horas, horas_aprobadas: horasAprobadas, personas: d.personas.size },
      });
    }
    const resultado = await upsertPorLotes('asesores_comerciales', filasAsesores, 'dedupe_key');
    console.log(`   ✅ ${resultado.escritos} escritas en "asesores_comerciales" (diario) | ${resultado.errores} errores`);
  }
  return { escritas: totalEscritos, errores: totalErrores };
}async function procesarCalidad(page) {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🎯 CALIDAD → empowerlink_calidad');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const calidadAbierta = await abrirTab(page, 'epxTabBtn-calidad');
  if (!calidadAbierta) {
    console.warn('⚠️ No se pudo abrir la pestaña "Calidad". Saltando.');
    return { escritos: 0, errores: 0, cuentasEscritas: 0 };
  }

  const fichas = await extraerCalidad(page);
  console.log(`   Fichas de calidad encontradas: ${fichas.length}`);
  if (fichas.length === 0) {
    console.warn('⚠️ No hay fichas de calidad para escribir.');
    return { escritos: 0, errores: 0, cuentasEscritas: 0 };
  }

  const nombres = [...new Set(fichas.map((ficha) => ficha.nombre).filter(Boolean))];
  const { data: equipo, error: equipoError } = await supabase
    .from('equipo_empowerlink')
    .select('nombre, fuente')
    .in('nombre', nombres);
  if (equipoError) console.warn(`⚠️ No se pudo resolver la empresa de las fichas: ${equipoError.message}`);
  const fuentePorNombre = new Map((equipo || []).map((fila) => [normalizarClave(fila.nombre), String(fila.fuente || '').trim()]));
  for (const ficha of fichas) {
    const fuente = fuentePorNombre.get(normalizarClave(ficha.nombre));
    if (fuente && fuente !== 'Gente directa') ficha.empresa = fuente;
    else if (!ficha.empresa || ficha.empresa === 'Gente directa') ficha.empresa = null;
  }

  const cuentas = [];
  const detalleIds = [];
  for (const ficha of fichas) {
    try {
      const detalle = await extraerDetalleCalidad(page, ficha);
      if (!detalle) continue;
      Object.assign(ficha, {
        feedback_titulo: detalle.feedback_titulo,
        lo_que_pide_cliente: detalle.lo_que_pide_cliente,
        feedback_detalles: detalle.feedback_detalles,
      });
      cuentas.push(...detalle.cuentas);
      detalleIds.push(ficha.data_id);
    } catch (error) {
      console.warn(`⚠️ No se pudo leer el detalle de calidad ${ficha.data_id}: ${error.message}`);
    }
  }

  const resultado = await upsertPorLotes('empowerlink_calidad', fichas, 'data_id');
  if (detalleIds.length > 0) {
    const { error: deleteError } = await supabase
      .from('empowerlink_calidad_cuentas')
      .delete()
      .in('data_id', detalleIds);
    if (deleteError) console.warn(`⚠️ No se pudieron reemplazar las cuentas de calidad: ${deleteError.message}`);
  }
  const cuentasResultado = cuentas.length > 0
    ? await upsertPorLotes('empowerlink_calidad_cuentas', cuentas, 'data_id,cuenta_key')
    : { escritos: 0, errores: 0 };
  return {
    escritos: resultado.escritos,
    errores: resultado.errores + cuentasResultado.errores,
    cuentasEscritas: cuentasResultado.escritos,
  };
}

function sumarDiasCaracas(fechaYYYYMMDD, dias) {
  const [anio, mes, dia] = fechaYYYYMMDD.split('-').map(Number);
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  fecha.setUTCDate(fecha.getUTCDate() + dias);
  const y = fecha.getUTCFullYear();
  const m = String(fecha.getUTCMonth() + 1).padStart(2, '0');
  const d = String(fecha.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function actualizarEstadoProduccion(hoy) {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🟢 ESTADO POR PRODUCCIÓN → equipo_empowerlink.estado');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const fechaHoy = hoy;
  const fechaDesde = sumarDiasCaracas(fechaHoy, -6);
  const { data: ventana, error: errVen } = await supabase
    .from('daily_podio')
    .select('nombre, fecha, horas_del_dia')
    .gte('fecha', fechaDesde)
    .lte('fecha', fechaHoy);

  if (errVen) {
    console.warn(`⚠️ No se pudo consultar la ventana de 7 días: ${errVen.message}`);
    return { activos: 0, inactivos: 0, enProceso: 0, aceptados: 0, sinCambios: 0, escritos: 0, errores: 1 };
  }

  const sumaHoras7d = new Map();
  const horasHoyPorNombre = new Map();
  for (const fila of (ventana || [])) {
    const clave = normalizarClave(fila.nombre);
    if (!clave) continue;
    const horas = Math.max(0, aNumero(fila.horas_del_dia) || 0);
    sumaHoras7d.set(clave, (sumaHoras7d.get(clave) || 0) + horas);
    if (String(fila.fecha ?? '').slice(0, 10) === fechaHoy) {
      horasHoyPorNombre.set(clave, (horasHoyPorNombre.get(clave) || 0) + horas);
    }
  }

  const { data: equipo, error: errEq } = await supabase
    .from('equipo_empowerlink')
    .select('nombre, estado, head_mount, horas_aprobadas, en_espera_qc, no_aprobadas')
    .neq('origen', 'apply');

  if (errEq) {
    console.warn(`⚠️ No se pudo leer equipo_empowerlink: ${errEq.message}`);
    return { activos: 0, inactivos: 0, enProceso: 0, aceptados: 0, sinCambios: 0, escritos: 0, errores: 1 };
  }

  const cambiosPorEstado = new Map([
    ['activo', []],
    ['inactivo', []],
    ['en proceso', []],
    [null, []],
  ]);
  let sinCambios = 0;
  for (const miembro of (equipo || [])) {
    const nombre = miembro.nombre;
    const clave = normalizarClave(nombre);
    if (!clave) continue;

    const horas7d = Number((sumaHoras7d.get(clave) || 0).toFixed(2));
    const horasHoy = Number((horasHoyPorNombre.get(clave) || 0).toFixed(2));
    const tieneHistorial = [miembro.horas_aprobadas, miembro.en_espera_qc, miembro.no_aprobadas]
      .some((valor) => (aNumero(valor) || 0) > 0);
    const estado = calcularEstadoProduccion({
      horasHoy,
      horas7d,
      tieneHistorial,
      headMount: miembro.head_mount,
    });

    if (estado === undefined || estado === miembro.estado) {
      sinCambios++;
      continue;
    }
    cambiosPorEstado.get(estado).push(nombre);
  }

  const escribirEstado = async (nombres, estado) => {
    let escritos = 0, errores = 0;
    for (let i = 0; i < nombres.length; i += TAMANO_LOTE) {
      const lote = nombres.slice(i, i + TAMANO_LOTE);
      const { error } = await supabase
        .from('equipo_empowerlink')
        .update({ estado })
        .in('nombre', lote);
      if (!error) { escritos += lote.length; continue; }
      errores += lote.length;
      console.warn(`⚠️ Lote estado="${estado ?? 'aceptado'}" falló: ${error.message}`);
    }
    return { escritos, errores };
  };

  const resActivo = await escribirEstado(cambiosPorEstado.get('activo'), 'activo');
  const resInactivo = await escribirEstado(cambiosPorEstado.get('inactivo'), 'inactivo');
  const resEnProceso = await escribirEstado(cambiosPorEstado.get('en proceso'), 'en proceso');
  const resAceptado = await escribirEstado(cambiosPorEstado.get(null), null);
  const escritos = resActivo.escritos + resInactivo.escritos + resEnProceso.escritos + resAceptado.escritos;
  const errores = resActivo.errores + resInactivo.errores + resEnProceso.errores + resAceptado.errores;
  const activos = cambiosPorEstado.get('activo').length;
  const inactivos = cambiosPorEstado.get('inactivo').length;
  const enProceso = cambiosPorEstado.get('en proceso').length;
  const aceptados = cambiosPorEstado.get(null).length;

  console.log(`   → activo: ${activos} | inactivo: ${inactivos} | en proceso: ${enProceso} | aceptado: ${aceptados} | sin cambio: ${sinCambios}`);
  console.log(`   → escritos: ${escritos} | errores: ${errores}`);

  return { activos, inactivos, enProceso, aceptados, sinCambios, escritos, errores };
}

async function tomarSnapshot() {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('📸 SNAPSHOT → equipo_snapshot');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const hoy = hoyCaracas();
  const { data: filas, error } = await supabase
    .from('equipo_empowerlink')
    .select('nombre, horas_aprobadas, en_espera_qc, no_aprobadas, supervisor, flag');

  if (error) {
    console.warn(`⚠️ No se pudo leer equipo_empowerlink para snapshot: ${error.message}`);
    return { escritas: 0, errores: 1 };
  }

  if (!filas || filas.length === 0) {
    console.warn('⚠️ No hay filas en equipo_empowerlink para snapshot.');
    return { escritas: 0, errores: 0 };
  }

  const snapshotFilas = filas.map((f) => ({
    fecha: hoy,
    nombre: f.nombre,
    horas_aprobadas: f.horas_aprobadas,
    en_espera_qc: f.en_espera_qc,
    no_aprobadas: f.no_aprobadas,
    supervisor: f.supervisor,
    estado: f.flag,
  }));

  const resultado = await upsertPorLotes('equipo_snapshot', snapshotFilas, 'fecha,nombre');
  return resultado;
}

/**
 * Recalcula la tabla de rachas semanales (podio_semanal) y las medianas por
 * dia (daily_podio).
 *
 * POR QUE HACE FALTA AQUI
 *
 * La pagina https://bypsolutionsbpo.com/aitrainer/podio/ lee las rachas de
 * get_podio_semanal(), que sale de la tabla podio_semanal. Esa tabla solo se
 * actualiza si alguien llama a la RPC podio_calcular_semanal(): el scraper
 * unificado escribia en daily_podio pero NUNCA la llamaba, asi que la tabla se
 * quedaba congelada en el ultimo calculo que funciono (seis dias de atraso,
 * con 269,9 h donde el daily real tenia 952,8 h).
 *
 * La semana del podio va del DOMINGO de apertura al DOMINGO de cierre, ocho
 * dias de calendario, y un domingo cierra su propia semana y abre la
 * siguiente: por eso un domingo produce DOS cierres.
 *
 * @param {string[]} fechas fechas (YYYY-MM-DD) que se escribieron
 */
async function recalcularRachas(fechas) {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🧮 RECÁLCULO → rachas semanales + medianas por día');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const cierres = new Set();
  for (const fecha of fechas || []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) continue;
    const [a, m, d] = fecha.split('-').map(Number);
    const dow = new Date(Date.UTC(a, m - 1, d)).getUTCDay(); // 0 = domingo
    cierres.add(sumarDiasCaracas(fecha, (7 - dow) % 7));
    if (dow === 0) cierres.add(sumarDiasCaracas(fecha, 7));
  }
  const semanas = [...cierres].sort();
  if (!semanas.length) {
    console.log('   Sin fechas que recalcular.');
    return { semanas: 0, error: null };
  }

  // Medianas y ranking por dia (columnas que la 0053 dejo vacias).
  const { error: errMed } = await supabase.rpc('podio_recalcular', { p_fechas: fechas });
  if (errMed) console.warn(`⚠️ podio_recalcular: ${errMed.message}`);

  const { data, error } = await supabase.rpc('podio_calcular_semanal', { p_semanas: semanas });
  if (error) {
    console.warn(`⚠️ podio_calcular_semanal: ${error.message}`);
    return { semanas: 0, error: error.message };
  }
  console.log(`   ✅ ${(data || []).length} semana(s) recalculada(s): ${semanas.join(', ')}`);
  return { semanas: (data || []).length, error: null };
}

async function run() {
  const hoy = hoyCaracas();
  const anioReferencia = new Date().getFullYear();
  console.log('🚀 Iniciando scraper UNIFICADO de EmpowerLink...');
  console.log(`📅 Fecha de referencia (Caracas): ${hoy}`);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  let resumen = {};

  try {
    await login(page);

    resumen.ranking = await procesarRanking(page, hoy, anioReferencia);
    resumen.comercios = await procesarComercios(page, hoy, anioReferencia);
    resumen.calidad = await procesarCalidad(page);
    resumen.equipo = await procesarEquipo(page);
    resumen.snapshot = await tomarSnapshot();
    resumen.estado = await actualizarEstadoProduccion(hoy);
    // Las rachas semanales salen de otra tabla: sin esto, la pagina muestra
    // semanas congeladas (ver recalcularRachas).
    resumen.rachas = await recalcularRachas([
      hoy,
      ...(resumen.ranking && resumen.ranking.fechas ? resumen.ranking.fechas : []),
    ]);

    console.log('\n╔══════════════════════════════════════════╗');
    console.log('║           RESUMEN DEL SCRAPER             ║');
    console.log('╠═══════════════════════════════════════════╣');
    console.log(`║ Equipo:           ${(resumen.equipo.escritos ?? 0).toString().padEnd(10)} escritas | ${(resumen.equipo.errores ?? 0).toString().padStart(3)} errores ║`);
    if (resumen.equipo.cambiosSupervisor) console.log(`║   ↳ Cambios a "Sin supervisor": ${resumen.equipo.cambiosSupervisor} ║`);
    if (resumen.equipo.rechazadas) console.log(`║   ↳ Rechazadas:   ${(resumen.equipo.rechazadas.escritos ?? 0).toString().padEnd(10)} escritas | ${(resumen.equipo.rechazadas.errores ?? 0).toString().padStart(3)} errores ║`);
    console.log(`║ Ranking (directo): ${(resumen.ranking.escritas ?? 0).toString().padEnd(10)} escritas | ${(resumen.ranking.errores ?? 0).toString().padStart(3)} errores ║`);
    console.log(`║ Comercios:        ${(resumen.comercios.escritas ?? 0).toString().padEnd(10)} escritas | ${(resumen.comercios.errores ?? 0).toString().padStart(3)} errores ║`);
    console.log(`║ Calidad:          ${(resumen.calidad.escritos ?? 0).toString().padEnd(10)} fichas | ${(resumen.calidad.cuentasEscritas ?? 0).toString().padEnd(6)} cuentas | ${(resumen.calidad.errores ?? 0).toString().padStart(3)} errores ║`);
    console.log(`║ Snapshot:         ${(resumen.snapshot.escritos ?? 0).toString().padEnd(10)} escritas | ${(resumen.snapshot.errores ?? 0).toString().padStart(3)} errores ║`);
    console.log(`║ Estado (activo):    ${(resumen.estado.activos ?? 0).toString().padEnd(8)} miembros ║`);
    console.log(`║ Estado (inactivo):  ${(resumen.estado.inactivos ?? 0).toString().padEnd(8)} miembros ║`);
    console.log(`║ Estado (en proceso):${(resumen.estado.enProceso ?? 0).toString().padStart(8)} miembros ║`);
    console.log(`║ Estado (aceptado):  ${(resumen.estado.aceptados ?? 0).toString().padEnd(8)} miembros ║`);
    if (resumen.rachas) console.log(`║ Rachas semanales: ${(resumen.rachas.semanas ?? 0).toString().padEnd(10)} recalculadas ║`);
    console.log('╚═══════════════════════════════════════════╝');
    console.log('\n✅ Scraper unificado completado.');
  } catch (error) {
    console.error('❌ Error fatal durante el scraping:', error.message);
    process.exit(1);
  } finally {
    await browser.close();
  }

  return resumen;
}

if (require.main === module) {
  run().catch((e) => {
    console.error('ERROR:', e.message);
    process.exit(1);
  });
}

module.exports = {
  run,
  login,
  cerrarCookies,
  cerrarTutorial,
  procesarEquipo,
  procesarRanking,
  procesarComercios,
  procesarCalidad,
  tomarSnapshot,
  actualizarEstadoProduccion,
  recalcularRachas,
  sumarDiasCaracas,
  upsertPorLotes,
  extraerRanking,
  extraerCalidad,
  extraerDetalleCalidad,
  parsearDetalleCalidad,
  numeroLocal,
  parsearRectTitle,
  parsearImgAlt,
  ajustarVentana,
  resolverAsesor,
  construirMapaSupervisores,
  resolverSupervisor,
  normalizarClave,
  distanciaLevenshtein,
  aNumero,
  generarRunId,
};
