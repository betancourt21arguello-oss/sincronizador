// =============================================================================
// asignar_supervisores.js — Asignación automática de supervisores en EmpowerLink
// =============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');
const { limpiar, esSinSupervisor, puntuarAsignacion } = require('./dedupe');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;
const DRY_RUN = process.env.DRY_RUN === 'true'; // true = sólo informa, no cambia nada


if (!SUPABASE_URL || !SUPABASE_KEY || !EMPOWER_EMAIL || !EMPOWER_PASS) {
  console.error('❌ Faltan variables de entorno.');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

function normalizarTexto(str = '') {
  return limpiar(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function determinarSupervisorPorFuente(fuente = '') {
  const f = normalizarTexto(fuente);
  if (f === 'daniela') return 'Daniela Paez';
  if (f === 'francisco') return 'Francisco Campos';
  if (f === 'empresa') return 'Daniela Paez';
  if (f === 'doris') return 'Doris Otalvaro';
  if (f === 'carian') return 'Carian Silvera';
  if (f === 'gledys') return 'Gledys Reyes';
  return 'Daniela Paez';
}

// Evalúa si una fila de "Asignaciones y entregas" está sin supervisor: el
// dropdown vacío (valor "") o el texto "Sin supervisor" del dashboard.
function estaSinSupervisor(item = {}) {
  return item.valorActual === '' || esSinSupervisor(item.textoActual);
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

  await page.waitForFunction(
    () => {
      const b = document.querySelector('#el-ck-banner');
      return !b || b.offsetParent === null || getComputedStyle(b).display === 'none';
    },
    { timeout: 10000 }
  ).catch(() => {});
}

// --- Neutralizar el tutorial del panel (#tutCapa) ---
// Tras el login la app dibuja un tutorial de 13 pasos con un velo (.tut-velo)
// a pantalla completa que intercepta el puntero y bloquea cualquier clic
// (también el de la pestaña "Su gente").  Se cierra con "Saltar" y, sobre todo,
// se neutraliza por CSS: así, aunque la app lo vuelva a dibujar un momento
// después (carrera de tiempos), ya no puede bloquear nada.
async function cerrarTutorial(page) {
  const capa = page.locator('#tutCapa');
  if ((await capa.count()) > 0 && (await capa.isVisible().catch(() => false))) {
    console.log('→ Tutorial del panel detectado, cerrando con "Saltar"...');
    const btnSaltar = page.locator('#tutSalta');
    if ((await btnSaltar.count()) > 0) {
      await btnSaltar.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(600);
    }
  }

  await page.evaluate(() => {
    if (document.getElementById('epxTutOff')) return;
    const estilo = document.createElement('style');
    estilo.id = 'epxTutOff';
    estilo.textContent =
      '.tut-velo,.tut-halo{pointer-events:none !important}#tutCapa{display:none !important}';
    document.head.appendChild(estilo);
    document.getElementById('tutCapa')?.remove();
  }).catch(() => {});
}

async function login(page) {
  console.log(`→ Navegando a ${EMPOWER_URL}...`);
  await page.goto(EMPOWER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);

  await cerrarCookies(page);
  await page.waitForTimeout(1500);

  const tienePassword = await page.locator('input[type="password"]').count();
  if (tienePassword > 0) {
    console.log('→ Iniciando sesión...');
    await page.locator('#email').fill(EMPOWER_EMAIL);
    await page.locator('#password').fill(EMPOWER_PASS);

    const btn = page.locator('#btnLogin');
    if ((await btn.count()) > 0) {
      await btn.click({ timeout: 10000 });
    } else {
      await page.locator('#password').press('Enter');
    }

    try {
      await page.waitForSelector('div.epx-sect h3, #epxTabBtn-gente', { timeout: 60000 });
      console.log('✓ Sesión iniciada.');
      await cerrarTutorial(page);
    } catch (e) {
      // El dashboard no cargó: casi siempre es credenciales rechazadas.
      // Se reporta el motivo real que muestra la página (si lo hay) y se
      // guarda una captura para poder revisarla desde el workflow.
      const aviso = await page
        .getByText(/correo o contrase|incorrect|inv[aá]lid|demasiados intentos/i)
        .first()
        .textContent({ timeout: 3000 })
        .catch(() => '');
      await page.screenshot({ path: 'login-error.png' }).catch(() => {});
      throw new Error(
        `El login no llevó al dashboard${aviso ? ` — la página dice: "${limpiar(aviso)}"` : ''}. ` +
          'Revisa EMPOWER_EMAIL / EMPOWER_PASS (captura: login-error.png).'
      );
    }
  } else {
    console.log('→ Sesión ya activa.');
  }
}

async function abrirTabGente(page) {
  const tab = page.locator('#epxTabBtn-gente');
  if ((await tab.count()) > 0) {
    await tab.waitFor({ state: 'visible', timeout: 60000 });
    if ((await tab.getAttribute('aria-selected')) !== 'true') {
      console.log('→ Abriendo la pestaña "Su gente"...');
      await cerrarTutorial(page); // el velo del tutorial intercepta el clic
      await tab.click({ timeout: 10000 });
    }

    const panel = page.locator('#epxTabPan-gente');
    await panel.waitFor({ state: 'visible', timeout: 60000 });
    await panel.locator('table').first().waitFor({ state: 'visible', timeout: 60000 });
    await page.waitForTimeout(1500);
  }
}

async function extraerTablas(page) {
  return await page.evaluate(() => {
    const limpiarInterno = (t = '') => String(t || '').replace(/\s+/g, ' ').trim();
    const todasLasTablas = Array.from(document.querySelectorAll('table'));

    let tablaEquipo = null;
    let headersEquipo = [];
    for (const tabla of todasLasTablas) {
      if (tabla.offsetParent === null) continue;
      const thead = tabla.querySelector('thead');
      if (!thead) continue;
      const headers = Array.from(thead.querySelectorAll('th')).map((th) =>
        limpiarInterno(th.textContent).toLowerCase()
      );
      if (headers.includes('nombre') && headers.includes('fuente')) {
        tablaEquipo = tabla;
        headersEquipo = headers;
        break;
      }
    }

    const fuentesPorPersona = [];
    if (tablaEquipo) {
      const colNombre = headersEquipo.indexOf('nombre');
      const colFuente = headersEquipo.indexOf('fuente');
      tablaEquipo.querySelectorAll('tbody tr').forEach((tr) => {
        const tds = tr.querySelectorAll('td');
        if (tds.length >= headersEquipo.length) {
          const nom = limpiarInterno(tds[colNombre]?.textContent);
          const fue = limpiarInterno(tds[colFuente]?.textContent);
          if (nom) fuentesPorPersona.push({ nombre: nom, fuente: fue });
        }
      });
    }

    let tablaAsig = null;
    for (const tabla of todasLasTablas) {
      const thead = tabla.querySelector('thead');
      if (!thead) continue;
      const headers = Array.from(thead.querySelectorAll('th')).map((th) =>
        limpiarInterno(th.textContent).toLowerCase()
      );
      if (
        headers.length >= 4 &&
        headers[0] === 'nombre' &&
        headers[1] === 'celular' &&
        headers[2] === 'supervisor'
      ) {
        tablaAsig = tabla;
        break;
      }
    }

    const asignaciones = [];
    let opcionesSupervisor = [];

    if (tablaAsig) {
      tablaAsig.querySelectorAll('tbody tr').forEach((tr, indexFila) => {
        const tds = tr.querySelectorAll('td');
        if (tds.length >= 4) {
          const nombre = limpiarInterno(tds[0]?.textContent);
          const select = tds[2]?.querySelector('select.eqsel');
          if (select && nombre) {
            // El id de la persona va en el onchange: epxAsignaSup('<uuid>', this.value).
            // Sirve para volver a encontrar este select aunque la tabla se
            // re-dibuje (la app la re-renderiza después de cada cambio).
            const coincide = /epxAsignaSup\(\s*'([^']+)'/.exec(select.getAttribute('onchange') || '');
            const optionSelected =
              select.querySelector('option:checked') || select.querySelector('option[selected]');

            if (opcionesSupervisor.length === 0) {
              opcionesSupervisor = Array.from(select.options).map((opt) => ({
                value: opt.value,
                text: limpiarInterno(opt.textContent)
              }));
            }

            asignaciones.push({
              indexFila,
              nombre,
              personaId: coincide ? coincide[1] : '',
              valorActual: select.value || '',
              textoActual: limpiarInterno(optionSelected?.textContent),
              // Columna "Head mount": avisa "Aún no ha terminado sus pasos" cuando
              // la cuenta existe pero quedó a medio crear.  Sirve para no
              // asignarle supervisor a una cuenta duplicada/incompleta.
              pasos: limpiarInterno(tds[3]?.textContent)
            });
          }
        }
      });
    }

    return {
      fuentes: fuentesPorPersona,
      asignaciones,
      opcionesSupervisor
    };
  });
}

// Relee las tablas con reintentos: la app re-dibuja el panel después de cada
// cambio y durante ese rato la tabla de asignaciones puede quedar vacía.
async function leerTablas(page, intentos = 40) {
  for (let i = 0; i < intentos; i++) {
    const datos = await extraerTablas(page).catch(() => null);
    if (datos && datos.asignaciones.length > 0) return datos;
    await page.waitForTimeout(500);
  }
  return { fuentes: [], asignaciones: [], opcionesSupervisor: [] };
}

async function ejecutar() {
  console.log('====================================================');
  console.log('🚀 Iniciando proceso de asignación de supervisores');
  console.log('====================================================');

  console.log('→ Consultando tabla public.descalificados en Supabase...');
  const { data: descalificadosData, error: errDescal } = await supabase
    .from('descalificados')
    .select('name');

  if (errDescal) {
    throw new Error(`Error al leer tabla descalificados: ${errDescal.message}`);
  }

  const setDescalificados = new Set(
    (descalificadosData || [])
      .map((d) => normalizarTexto(d.name))
      .filter(Boolean)
  );
  console.log(`✓ Se cargaron ${setDescalificados.size} persona(s) descalificada(s) de la base de datos.`);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await login(page);
    await abrirTabGente(page);

    const domData = await extraerTablas(page);
    console.log(`📊 Tabla "Su equipo": ${domData.fuentes.length} registros encontrados.`);
    console.log(`📊 Tabla "Asignaciones y entregas": ${domData.asignaciones.length} selects encontrados.`);

    if (domData.asignaciones.length === 0) {
      console.warn('⚠️ No se encontraron filas en la tabla "Asignaciones y entregas".');
      return;
    }

    const mapaFuentes = new Map();
    domData.fuentes.forEach((item) => {
      mapaFuentes.set(normalizarTexto(item.nombre), item.fuente);
    });

    const mapaOpciones = new Map();
    domData.opcionesSupervisor.forEach((opt) => {
      mapaOpciones.set(normalizarTexto(opt.text), opt.value);
    });
    mapaOpciones.set('sin supervisor', '');

    console.log('📋 Opciones de supervisor disponibles en el dropdown:');
    domData.opcionesSupervisor.forEach((opt) => {
      console.log(`   - "${opt.text}" (value: "${opt.value}")`);
    });

    let conteoDescalificadosRespetados = 0;
    let conteoYaAsignadosRespetados = 0;
    let conteoNuevasAsignaciones = 0;
    let conteoErrores = 0;

    // ---- Un solo registro por nombre: el que gana es la fila más completa ----
    // Si el mismo nombre aparece en varias filas de "Asignaciones y entregas"
    // (la cuenta real y una cuenta a medio crear), el plan debe trabajar sobre
    // UNA sola de ellas.  Antes se iteraban todas: la cuenta a medio crear
    // ("Sin supervisor" + "Aún no ha terminado sus pasos") entraba al plan y
    // recibía un supervisor que la cuenta real ya tenía.
    const filasPorNombre = new Map();   // nombre normalizado -> filas
    for (const item of domData.asignaciones) {
      const clave = normalizarTexto(item.nombre);
      if (!filasPorNombre.has(clave)) filasPorNombre.set(clave, []);
      filasPorNombre.get(clave).push(item);
    }

    const asignaciones = [];
    for (const [clave, filas] of filasPorNombre) {
      if (filas.length === 1) {
        asignaciones.push(filas[0]);
        continue;
      }

      // Puntúa cada fila como "eligeAsignacion", pero conservando el objeto
      // original (con su personaId) para poder escribir en el dropdown.
      let mejor = null;
      let mejorPuntos = -1;
      for (const fila of filas) {
        const puntos = puntuarAsignacion({ supervisor: fila.textoActual, pasos: fila.pasos });
        if (puntos > mejorPuntos) {
          mejor = fila;
          mejorPuntos = puntos;
        }
      }
      asignaciones.push(mejor);

      console.warn(
        `⚠️ "${mejor.nombre}" aparece en ${filas.length} filas de "Asignaciones y entregas"; ` +
        `se trabaja sobre la más completa (personaId ${mejor.personaId || 's/desconocido'}).`
      );
    }

    // ---- Armar el plan de cambios a partir de la foto inicial ----
    // REGLA: el script SÓLO escribe sobre dropdowns cuyo valor real actual es
    // "Sin supervisor".  Cualquier dropdown que ya tenga un supervisor elegido
    // se deja intacto, sin importar el motivo (incluidos los descalificados).
    const plan = [];
    for (const item of asignaciones) {
      const nombreNorm = normalizarTexto(item.nombre);
      const sinSupervisor = estaSinSupervisor(item);

      // Descalificado: nunca se le asigna supervisor.  Si ya tiene uno
      // asignado no se toca (no se le quita), sólo se cuenta como respetado.
      if (setDescalificados.has(nombreNorm)) {
        conteoDescalificadosRespetados++;
        continue;
      }

      // No descalificados: nunca se toca un supervisor ya asignado
      if (!sinSupervisor) {
        conteoYaAsignadosRespetados++;
        continue;
      }

      // Sin supervisor: se asigna según la Fuente leída de "Su equipo"
      const fuente = mapaFuentes.get(nombreNorm) || 'sin fuente';
      const supervisorObjetivo = determinarSupervisorPorFuente(fuente);
      const valorObjetivo = mapaOpciones.get(normalizarTexto(supervisorObjetivo));

      if (!valorObjetivo) {
        console.warn(`⚠️ No se encontró la opción "${supervisorObjetivo}" en el dropdown para ${item.nombre}.`);
        conteoErrores++;
        continue;
      }

      plan.push({ item, fuente, supervisorObjetivo, valorObjetivo });
    }

    console.log(plan.length > 0 ? `📝 Plan: ${plan.length} cambio(s) por aplicar.` : '📝 Plan: no hay cambios por aplicar.');

    // ---- Aplicar el plan ----
    for (const paso of plan) {
      const { item } = paso;

      // La app re-dibuja la tabla después de cada cambio: se relee antes de
      // cada paso y se vuelve a ubicar la persona por su id (el del onchange).
      // El id es OBLIGATORIO: si un nombre está duplicado, buscar por nombre
      // podría devolver la otra cuenta (la a medio crear) y escribir sobre ella.
      const estado = await leerTablas(page);
      const actual = estado.asignaciones.find((a) => a.personaId && a.personaId === item.personaId);

      if (!actual) {
        console.warn(`⚠️ No se encontró a "${item.nombre}" en "Asignaciones y entregas".`);
        conteoErrores++;
        continue;
      }

      // Doble protección: si al releer la tabla el dropdown ya no está en
      // "Sin supervisor" (otro proceso lo cambió primero), se respeta el valor
      // existente y no se escribe.
      if (!estaSinSupervisor(actual)) {
        conteoYaAsignadosRespetados++;
        continue;
      }

      console.log(`→ ${actual.nombre}: fuente "${paso.fuente}" → supervisor "${paso.supervisorObjetivo}"`);

      if (DRY_RUN) {
        conteoNuevasAsignaciones++;
        continue;
      }

      if (!actual.personaId) {
        console.warn(`⚠️ "${actual.nombre}" no tiene id de persona en el onchange; no se puede cambiar.`);
        conteoErrores++;
        continue;
      }

      const valor = paso.valorObjetivo;
      const selectLoc = page.locator(`select.eqsel[onchange*="${actual.personaId}"]`).first();

      try {
        // selectOption dispara los eventos input/change: el onchange inline
        // (epxAsignaSup) se ejecuta solo, no hace falta forzarlo.
        await selectLoc.selectOption({ value: valor });
        await page.waitForTimeout(900);
        conteoNuevasAsignaciones++;
        console.log(`   ✓ Asignación guardada para ${actual.nombre}.`);
      } catch (e) {
        console.error(`   ❌ Error al cambiar "${actual.nombre}": ${e.message}`);
        conteoErrores++;
      }
    }

    await page.waitForTimeout(2000);

    // ---- Verificación final: relee la tabla y reporta cómo quedó ----
    if (!DRY_RUN) {
      const revision = await extraerTablas(page);
      const pendientes = revision.asignaciones.filter(
        (a) =>
          (a.valorActual === '' || normalizarTexto(a.textoActual) === 'sin supervisor') &&
          !setDescalificados.has(normalizarTexto(a.nombre))
      );
      if (pendientes.length === 0) {
        console.log('✅ Verificación: no quedan personas sin supervisor (fuera de descalificados).');
      } else {
        console.warn(`⚠️ Verificación: ${pendientes.length} persona(s) siguen sin supervisor:`);
        pendientes.slice(0, 15).forEach((p) => console.warn(`   · ${p.nombre}`));
      }
    }

    console.log('\n====================================================');
    console.log(`📈 RESUMEN DE LA ASIGNACIÓN${DRY_RUN ? ' (DRY_RUN: sin cambios reales)' : ''}`);
    console.log('====================================================');
    console.log(`• Descalificados respetados (nunca se les asigna ni se les quita): ${conteoDescalificadosRespetados}`);
    console.log(`• Personas con supervisor previo (respetadas sin cambios): ${conteoYaAsignadosRespetados}`);
    console.log(`• Nuevas asignaciones realizadas ("Sin supervisor" -> Asignado): ${conteoNuevasAsignaciones}`);
    if (conteoErrores > 0) {
      console.log(`• Errores durante la ejecución: ${conteoErrores}`);
    }
    console.log('====================================================\n');

  } catch (error) {
    console.error('❌ Error durante la asignación de supervisores:', error.message);
    process.exit(1);
  } finally {
    await browser.close();
  }
}

ejecutar().catch((err) => {
  console.error('Error fatal:', err);
  process.exit(1);
});
