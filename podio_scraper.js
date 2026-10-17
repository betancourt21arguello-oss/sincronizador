// =============================================================================
// podio_scraper.js â€” fuente unica de verdad del "Ranking de su gente"
// =============================================================================
// QUE HACE Y POR QUE EXISTE
//
// La app de EmpowerLink llama a UNA RPC del proyecto DEL PORTAL (no el nuestro):
//
//   POST /rest/v1/rpc/partner_ranking_de_mi_gente
//   {"p_desde":"2026-09-01","p_hasta":"2026-09-28"}
//
// y por cada persona devuelve:
//
//   horas, horas_aprobadas          -> total del rango
//   serie_horas[14]                 -> produccion diaria, 14 dias que TERMINAN en p_hasta
//   serie_aprobadas[14]             -> aprobado diario, misma ventana
//   primer_dia, ultimo_dia, desde_celular, dias_con_horas, trae_aprobadas
//
// El grafico "sus 14 dias hasta hoy" que ve el usuario es `epxRankBarras(serie_horas)`
// en el JS de la app: un grafico de barras cuya altura es el valor de la serie.
// O sea que lo que hay que guardar es la serie, tal cual.
//
// POR QUE NO SE RASPA EL DOM
//
// El scraper anterior (daily_podio.js) leia el texto del tooltip del sparkline.
// Eso rompio de dos formas que ya costaron datos:
//
//   a) El DOM mete el distintivo de posicion dentro del <b> del nombre:
//      <b><span class="epx-rank-posm">6.</span>Wendy Samanthaâ€¦</b>
//      `textContent` lo include, asi que 81 personas se guardaron con el
//      prefijo ("6.Wendyâ€¦") Y con el nombre limpio, en filas distintas.
//   b) La tabla solo muestra 14 dias, y el rango del periodo la app lo recalcula
//      en el cliente: lo que se ve nunca es una foto completa del mes.
//
// La RPC evita las dos cosas: los nombres vienen sin el distintivo y la serie la
// pide el servidor para el rango que se le pida.
//
// COMO SE CUBRE UN RANGO MAS LARGO QUE 14 DIAS
//
// La serie siempre son 14 dias terminando en p_hasta. Para cubrir un mes entero
// se piden varios tramos y se cosen por fecha. Se avanza de 13 en 13 para que
// los tramos se solapen 1 dia y no quede ningun dia sin cubrir.
//
// SEGURIDAD
//
//   - Reintentos con backoff por tramo; un fallo puntual de red no puede
//     costarnos la corrida entera (el job es horario).
//   - La sesion se lee del localStorage de la propia pagina, asi que el token
//     y la CSP valen sin descifrar nada.
//   - NUNCA se escribe un dia futuro: la RPC devuelve 0 para dias que aun no
//     ocurren y sellarlos seria afirmar "no produjo" sobre un dia que no paso.
//   - Verificacion posterior: se relee lo escrito y se contrasta contra la RPC.
//     Si no cuadra, el proceso falla en vez de dejar datos malos en silencio.
// =============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');

const { hoyCaracas, sumarDias, esFechaValida, normalizarNombre } = require('./podio_comun');

// --- Configuracion -----------------------------------------------------------

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';

// Proyecto del PORTAL (hslkvkczkmewxzipyxdc), NO el nuestro. Son distintos:
// el nuestro guarda daily_podio; el del portal guarda los datos de origen.
// La apikey es publica (sb_publishable_...) y solo sirve junto al JWT del
// usuario, que se lee de la sesion.
const PORTAL_URL = process.env.EMPOWER_SUPABASE_URL || 'https://hslkvkczkmewxzipyxdc.supabase.co';
const PORTAL_REF = process.env.EMPOWER_SUPABASE_REF || 'hslkvkczkmewxzipyxdc';
const PORTAL_KEY =
  process.env.EMPOWER_SUPABASE_KEY || 'sb_publishable_fYyYqv0MJuUakZFOxhL6AA_mbg8wU64';
const LOGIN_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';

const EMAIL = process.env.EMPOWER_EMAIL;
const PASSWORD = process.env.EMPOWER_PASS;

const TABLA = 'daily_podio';
const RPC = 'partner_ranking_de_mi_gente';
const DIAS_SERIE = 14;   // longitud de serie_horas / serie_aprobadas
const PASO = 13;         // 14 - 1: los tramos se solapan 1 dia, sin huecos
const TAMANO_LOTE = 500; // filas por upsert
const ESPERA_MS = 2500;  // pausa entre tramos

/** Devuelve la lista de variables de entorno faltantes (vacia = todo bien). */
function credencialesOk() {
  const faltan = [];
  if (!SUPABASE_URL) faltan.push('SUPABASE_URL');
  if (!SUPABASE_KEY) faltan.push('SUPABASE_KEY');
  if (!EMAIL) faltan.push('EMPOWER_EMAIL');
  if (!PASSWORD) faltan.push('EMPOWER_PASS');
  return faltan;
}

/** Dias inclusivos entre dos fechas ISO. */
function diasEntre(desde, hasta) {
  const d = (f) => {
    const [a, m, dd] = f.split('-').map(Number);
    return Date.UTC(a, m - 1, dd);
  };
  return Math.round((d(hasta) - d(desde)) / 86400000);
}

// --- Sesion ------------------------------------------------------------------

/**
 * Cierra el banner de cookies. Tapa el boton de login: Playwright resuelve el
 * elemento, lo ve visible, y el click igual no llega porque el banner
 * intercepta el puntero. Esto rompia TODAS las corridas horarias en produccion
 * sin que nadie lo notara.
 */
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
      /* siguiente selector */
    }
  }
  try {
    await page.evaluate(() => {
      document.querySelectorAll('#el-ck-banner, .el-ck-banner').forEach((n) => {
        n.style.display = 'none';
        n.style.pointerEvents = 'none';
      });
    });
  } catch {
    /* sin banner, sin problema */
  }
  return false;
}

/** Inicia sesion. Es idempotente: si ya hay sesion activa, no hace nada. */
async function login(page) {
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  await cerrarBannerCookies(page);

  if ((await page.locator('input[type="password"]').count()) === 0) {
    return { ok: true, yaAutenticado: true };
  }

  await page.locator('#email').fill(EMAIL);
  await page.locator('#password').fill(PASSWORD);

  // Se prueban varios botones porque el markup cambio antes y volveria a
  // cambiar. El ultimo recurso es Enter, que no depende del boton.
  let enviado = false;
  for (const sel of ['#btnLogin', 'button[type="submit"]', 'input[type="submit"]']) {
    const btn = page.locator(sel).first();
    if ((await btn.count()) === 0) continue;
    try {
      await btn.click({ timeout: 8000 });
      enviado = true;
      break;
    } catch {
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
  if (!enviado) await page.locator('#password').press('Enter');

  await page.waitForSelector('#epxTabBtn-gente, table', { timeout: 60000 });
  await page.waitForTimeout(1000);
  return { ok: true, yaAutenticado: false };
}

/** Lee el JWT de la sesion desde el localStorage de la propia app. */
async function obtenerToken(page) {
  return page.evaluate((ref) => {
    try {
      const v = JSON.parse(localStorage.getItem(`sb-${ref}-auth-token`) || 'null');
      return v?.access_token || null;
    } catch {
      return null;
    }
  }, PORTAL_REF);
}

// --- Llamada a la RPC --------------------------------------------------------

/**
 * Pide un tramo a la RPC, con reintentos.
 *
 * La llamada se hace DESDE la pagina con fetch: asi el token y la CSP valen y
 * no hay que descifrar nada de la sesion.
 */
async function pedirTramo(page, token, pDesde, pHasta, intentos = 3) {
  let ultimoError = 'desconocido';
  for (let intento = 1; intento <= intentos; intento++) {
    try {
      const r = await page.evaluate(
        async ({ url, pub, tok, rpc, desde, hasta }) => {
          const res = await fetch(`${url}/rest/v1/rpc/${rpc}`, {
            method: 'POST',
            headers: { apikey: pub, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ p_desde: desde, p_hasta: hasta }),
          });
          if (!res.ok) return { error: `${res.status} ${(await res.text()).slice(0, 200)}` };
          return { data: await res.json() };
        },
        { url: PORTAL_URL, pub: PORTAL_KEY, tok: token, rpc: RPC, desde: pDesde, hasta: pHasta }
      );
      if (!r.error) return r;

      ultimoError = r.error;
      // 401/403 = token vencido: reintentar no sirve, hay que re-loguear.
      if (/\b40[13]\b/.test(r.error)) throw new Error(`SESION_VENCIDA: ${r.error}`);
    } catch (e) {
      ultimoError = e.message;
      if (/SESION_VENCIDA/.test(e.message)) throw e;
    }
    if (intento < intentos) await page.waitForTimeout(ESPERA_MS * intento);
  }
  return { error: ultimoError };
}

/**
 * Cubre [desde, hasta] con los tramos que haga falta y devuelve las celdas
 * diarias, indexadas por "fecha|nombre" para que los tramos que se solapan se
 * pisen sin duplicar.
 *
 * @returns {Promise<{celdas: Array, fallidos: string[]}>}
 */
async function traerRango(page, token, desde, hasta) {
  const celdas = new Map();

  // La RPC puede devolver el MISMO nombre mas de una vez (hoy: 2 casos). Como la
  // clave es "fecha|nombre", la segunda fila pisa a la primera y una persona se
  // pierde en silencio. Se cuentan los choques para poder avisar en vez de
  // fingir que todo salio bien.
  // Nombres que la RPC devolvio duplicados DENTRO de una misma respuesta. Como la
  // clave de escritura es (fecha, nombre), de esas filas solo sobrevive una: se
  // avisa en vez de reportar un OK limpio.
  const repetidos = new Set();

  const tramoInicial = sumarDias(desde, DIAS_SERIE - 1);

  // El primer tramo arranca en desde+13 para cubrir desde el primer dia. Despues
  // se avanza de PASO en PASO para que los tramos se solapen y no quede ningun
  // dia sin cubrir.
  const tramos = [];
  for (let f = tramoInicial; f <= hasta; f = sumarDias(f, PASO)) tramos.push(f);
  if (tramos[tramos.length - 1] !== hasta) tramos.push(hasta);

  const fallidos = [];
  for (const pHasta of tramos) {
    const r = await pedirTramo(page, token, desde, pHasta);
    if (r.error) {
      // Un tramo caido NO debe abortar el job: los demas siguen escribiendo y
      // la siguiente corrida horaria completa lo que falte.
      console.error(`   ERROR tramo p_hasta=${pHasta}: ${r.error}`);
      fallidos.push(pHasta);
      continue;
    }

    // El conteo de nombres es POR TRAMO. Los tramos se solapan 1 dia a
    // proposito, asi que la misma persona aparece en varios tramos: llevar el
    // registro global marcaba a todo el equipo como duplicado. Lo que se busca
    // es que DENTRO de una misma respuesta haya dos filas con el mismo nombre.
    const vistosEnEsteTramo = new Set();

    for (const f of r.data || []) {
      const nombre = normalizarNombre(f.nombre);
      if (!nombre) continue;

      // Choque de nombre dentro de la misma respuesta: al escribir por
      // "fecha|nombre" solo queda una de las dos filas.
      if (vistosEnEsteTramo.has(nombre)) {
        if (!repetidos.has(nombre)) {
          repetidos.add(nombre);
          console.warn(
            `   AVISO: "${nombre}" viene 2+ veces en la misma respuesta de la RPC ` +
              `(tramo ${pHasta}). Se guardara una sola: la ultima.`
          );
        }
      }
      vistosEnEsteTramo.add(nombre);

      const s = Array.isArray(f.serie_horas) ? f.serie_horas : [];
      const sa = Array.isArray(f.serie_aprobadas) ? f.serie_aprobadas : [];
      const largo = s.length || DIAS_SERIE;

      for (let i = 0; i < largo; i++) {
        const fecha = sumarDias(pHasta, -(largo - 1 - i));
        // Solo se guarda lo que cae dentro del rango pedido.
        if (fecha < desde || fecha > hasta) continue;
        // `trae_aprobadas === false` significa que el origen no tiene el
        // aprobado de esa persona. Se guarda NULL en vez de 0: un 0 aqui
        // afirmaria "no le aprobaron nada" cuando en realidad no se sabe.
        celdas.set(`${fecha}|${nombre}`, {
          fecha,
          nombre,
          horas: Math.max(0, Number(s[i]) || 0),
          aprobadas: f.trae_aprobadas === false ? null : Math.max(0, Number(sa[i]) || 0),
        });
      }
    }
    console.log(`   tramo p_hasta=${pHasta} -> ${(r.data || []).length} personas`);
    await page.waitForTimeout(ESPERA_MS);
  }

  return { celdas: [...celdas.values()], fallidos, repetidos: [...repetidos] };
}

/**
 * Convierte las celdas en filas de daily_podio.
 *
 * El nombre se normaliza AQUI, no solo en traerRango. Es la unica funcion que
 * decide con que clave se escribe cada fila, asi que es el ultimo lugar donde
 * un "6.Wendy Samantha Lovera Hernandez" se puede convertir en una persona
 * partida en dos. Normalizar en ambos sitios es redundante a proposito: si
 * alguien llama a esta funcion con celdas de otra fuente, igual queda limpia.
 *
 * `en_espera_qc` se deriva por DIA solo para tener la columna poblada, pero el
 * valor de negocio es el SEMANAL, que calcula la migracion 0009 agregando la
 * semana primero. Dia a dia el QC se aprueba con retraso y la resta puede dar
 * negativo, asi que se pisa en 0.
 */
function prepararFilas(celdas, hoy) {
  const filas = [];
  const vistas = new Set();

  for (const c of celdas) {
    // La RPC devuelve 0 para dias que aun no ocurren. Escribir eso sellaria
    // "no produjo" sobre un dia que no paso: se descarta.
    if (c.fecha > hoy) continue;
    if (!esFechaValida(c.fecha)) continue;

    const nombre = normalizarNombre(c.nombre);
    if (!nombre) continue;

    // La clave se arma con el nombre YA normalizado: es lo que evita que la
    // variante con prefijo y la limpia ocupen filas distintas.
    const clave = `${c.fecha}|${nombre}`;
    if (vistas.has(clave)) continue;
    vistas.add(clave);

    const producidas = Math.max(0, Number(c.horas) || 0);
    const aprobada = c.aprobadas === null ? null : Math.max(0, Number(c.aprobadas) || 0);

    filas.push({
      fecha: c.fecha,
      nombre,
      horas_del_dia: Number(producidas.toFixed(2)),
      horas_aprobadas_dia: aprobada === null ? null : Number(aprobada.toFixed(2)),
      en_espera_qc:
        aprobada === null ? null : Number(Math.max(0, producidas - aprobada).toFixed(2)),
      fuente: 'empowerlink_rpc',
      fuente_verif: new Date().toISOString(),
      // El dia en curso todavia no consolida: la jornada sigue abierta.
      es_provisional: c.fecha === hoy,
    });
  }
  return filas;
}

// --- Escritura ---------------------------------------------------------------

/** Upsert por lotes. Devuelve cuantas filas quedaron escritas y cuantos fallos. */
async function escribir(supabase, filas) {
  const r = await intentarEscribir(supabase, filas);
  if (r.ok) return r;

  // La columna en_espera_qc sigue siendo NOT NULL mientras no se aplique la
  // migracion. Los datos de HORAS son lo importante y no dependen de ella, asi
  // que se reintenta sin ese campo en vez de perder la corrida entera. Queda
  // un aviso: el pendiente de QC diario quedara en su valor anterior hasta que
  // se corra la migracion (el semanal, que es el de negocio, se calcula en SQL).
  if (/en_espera_qc.*not-null|not-null.*en_espera_qc/i.test(r.error || '')) {
    console.warn(
      '\n⚠️  daily_podio.en_espera_qc sigue siendo NOT NULL: se reintenta sin ese campo.\n' +
        '    Las HORAS se guardan igual. Para activar el QC falta aplicar en el SQL Editor:\n' +
        '      ALTER TABLE daily_podio ALTER COLUMN en_espera_qc DROP NOT NULL;\n'
    );
    const sinQC = filas.map(({ en_espera_qc, ...resto }) => resto);
    const r2 = await intentarEscribir(supabase, sinQC);
    r2.avisoQC = true;
    return r2;
  }
  return r;
}

async function intentarEscribir(supabase, filas) {
  let escritas = 0;
  let errores = 0;
  let primerError = null;

  for (let i = 0; i < filas.length; i += TAMANO_LOTE) {
    const lote = filas.slice(i, i + TAMANO_LOTE);
    const { error } = await supabase.from(TABLA).upsert(lote, { onConflict: 'fecha,nombre' });
    if (error) {
      errores += lote.length;
      if (!primerError) primerError = error.message;
      if (errores === TAMANO_LOTE) break; // ya es un fallo de esquema, no de lote
    } else {
      escritas += lote.length;
    }
  }
  return { ok: errores === 0, escritas, errores, error: primerError };
}

/**
 * VERIFICACION: relee lo que se acaba de escribir y lo contrasta contra lo que
 * dijo la RPC.
 *
 * Sin esto, un upsert parcial o un nombre que no cuadra dejarian datos malos
 * sin que nadie se entere. Se comparan fecha, nombre y horas: cualquier
 * diferencia es un fallo ruidoso.
 */
async function verificar(supabase, filas, muestra = 40) {
  if (filas.length === 0) return { ok: true, revisadas: 0, diferencias: [] };

  const fechas = [...new Set(filas.map((f) => f.fecha))].sort();
  const desde = fechas[0];
  const hasta = fechas[fechas.length - 1];

  // OJO: PostgREST corta en 1000 filas por respuesta aunque se pida mas. Por eso
  // se pagina de a 1000: pedir mas sin paginar daria lecturas TRUNCADAS en
  // silencio, que es exactamente como estos diagnosticos ejercieron antes.
  const leidas = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await supabase
      .from(TABLA)
      .select('fecha,nombre,horas_del_dia,horas_aprobadas_dia')
      .gte('fecha', desde)
      .lte('fecha', hasta)
      .range(off, off + 999);
    if (error) {
      return { ok: false, revisadas: 0, diferencias: [`Error leyendo: ${error.message}`] };
    }
    leidas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }

  const indice = new Map(leidas.map((r) => [`${r.fecha}|${r.nombre}`, r]));
  const diferencias = [];

  // Se revisa una muestra: comprobar las 5.000 filas en cada corrida horaria es
  // lento y el upsert ya reporto si fallo un lote. El paso reparte los indices
  // para que la muestra cubra todo el rango de fechas.
  const paso = Math.max(1, Math.floor(filas.length / muestra));
  let revisadas = 0;
  for (let i = 0; i < filas.length; i += paso) {
    const f = filas[i];
    const guardada = indice.get(`${f.fecha}|${f.nombre}`);
    revisadas++;
    if (!guardada) {
      diferencias.push(`FALTA ${f.fecha} | ${f.nombre}`);
      continue;
    }
    const dif = Math.abs(Number(guardada.horas_del_dia) - Number(f.horas_del_dia));
    if (dif > 0.01) {
      diferencias.push(
        `DIFIERE ${f.fecha} | ${f.nombre}: esperado ${f.horas_del_dia}, guardado ${guardada.horas_del_dia}`
      );
    }
  }

  return { ok: diferencias.length === 0, revisadas, diferencias };
}

/** Devuelve los nombres que siguen con el distintivo de posicion del portal. */
async function auditarNombres(supabase) {
  const { data } = await supabase.from(TABLA).select('nombre').limit(2000);
  return [...new Set((data || []).map((r) => r.nombre).filter((n) => /^\d{1,3}\.\s*\S/.test(n)))];
}



// --- Flujo principal ---------------------------------------------------------

/**
 * Corre el scraper.
 *
 * Por defecto sincroniza desde el primer dia del mes en curso hasta hoy.
 * Opciones:
 *   --desde YYYY-MM-DD   arranque explicito (para backfills)
 *   --mes YYYY-MM        atajo para el mes completo
 *   --dias N             ultimos N dias en vez de desde el 1 del mes
 *   --sin-verificar      omite la verificacion posterior (no recomendado)
 */
async function run(opciones = {}) {
  const faltan = credencialesOk();
  if (faltan.length) throw new Error(`Faltan variables de entorno: ${faltan.join(', ')}`);

  const argv = opciones.argv || process.argv;
  const valorDe = (n) => {
    const i = argv.indexOf(n);
    return i >= 0 ? argv[i + 1] : null;
  };

  const hoy = hoyCaracas();
  const vMes = valorDe('--mes');
  const vDesde = valorDe('--desde');
  const vDias = valorDe('--dias');

  let desde;
  if (vDesde) desde = vDesde;
  else if (vDias) desde = sumarDias(hoy, -(Number(vDias) - 1));
  else if (vMes) desde = `${vMes}-01`;
  else desde = `${hoy.slice(0, 7)}-01`;

  if (!esFechaValida(desde)) throw new Error(`--desde invalido: ${desde}`);
  if (desde > hoy) {
    console.log(`El rango empieza despues de hoy (${desde} > ${hoy}). Nada que hacer.`);
    return { ok: true, escritas: 0, filas: 0 };
  }

  console.log(`> Podio: ${desde} -> ${hoy} (${diasEntre(desde, hoy) + 1} dias)`);

  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    const sesion = await login(page);
    console.log(sesion.yaAutenticado ? '-> Sesion ya activa.' : '-> Autenticado.');

    const token = await obtenerToken(page);
    if (!token) throw new Error('No se encontro el token de sesion en localStorage.');

    const { celdas, fallidos, repetidos } = await traerRango(page, token, desde, hoy);
    if (celdas.length === 0) throw new Error('La RPC no devolvio ninguna celda.');

    const filas = prepararFilas(celdas, hoy);
    console.log(
      `Celdas de la RPC: ${celdas.length} | a escribir: ${filas.length} | ` +
        `futuras descartadas: ${celdas.length - filas.length}`
    );
    if (filas.length === 0) throw new Error('No quedo ninguna fila valida para escribir.');

    const { escritas, errores } = await escribir(supabase, filas);
    console.log(`${escritas} escritas | ${errores} con error`);
    if (errores > 0) throw new Error(`${errores} fila(s) no se pudieron escribir.`);

    if (!argv.includes('--sin-verificar')) {
      const v = await verificar(supabase, filas);
      console.log(`Verificacion: ${v.revisadas} filas revisadas -> ${v.ok ? 'OK' : 'FALLO'}`);
      if (!v.ok) {
        v.diferencias.slice(0, 10).forEach((d) => console.error(`   ${d}`));
        throw new Error(`La verificacion fallo con ${v.diferencias.length} diferencia(s).`);
      }
    }

    const sucios = await auditarNombres(supabase);
    if (sucios.length) {
      console.warn(
        `ATENCION: ${sucios.length} nombre(s) siguen con el distintivo de posicion. ` +
          'Aplica la migracion 0010_reparar_daily_podio.sql.'
      );
      sucios.slice(0, 5).forEach((n) => console.warn(`   ${n}`));
    }
    if (fallidos.length) {
      console.warn(
        `ATENCION: ${fallidos.length} tramo(s) fallaron y quedan huecos: ${fallidos.join(', ')}`
      );
    }
    if (repetidos.length) {
      // La RPC devolvio el mismo nombre mas de una vez. Como la clave de
      // escritura es (fecha, nombre), solo se guarda una de las dos filas y la
      // otra se pierde. Se avisa en vez de reportar un OK limpio.
      console.warn(
        `ATENCION: ${repetidos.length} nombre(s) vinieron duplicados en la RPC; ` +
          'se guardo una sola version de cada uno. Revisar en el portal:\n     - ' +
          repetidos.join('\n     - ')
      );
    }

    console.log(`OK. ${escritas} filas en daily_podio (${desde} -> ${hoy}).`);
    return { ok: true, escritas, filas: filas.length, fallidos };
  } finally {
    // Se cierra el browser SIEMPRE, incluso al fallar: con un throw antes del
    // close, Chromium queda huerfano en el runner.
    await browser.close();
  }
}

if (require.main === module) {
  run()
    .then((r) => process.exit(r.ok ? 0 : 1))
    .catch((e) => {
      console.error('ERROR:', e.message);
      process.exit(1);
    });
}

module.exports = {
  run,
  login,
  obtenerToken,
  pedirTramo,
  traerRango,
  prepararFilas,
  escribir,
  verificar,
  auditarNombres,
  credencialesOk,
  diasEntre,
};
