// =============================================================================
// asignar_supervisores.js — Asignación automática de supervisores en EmpowerLink
// =============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');
const { limpiar } = require('./dedupe');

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
  return 'Daniela Paez';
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

// --- Cerrar el tutorial del panel (#tutCapa) si aparece ---
// Tras el login la app muestra un tutorial de 13 pasos con un velo (.tut-velo)
// que intercepta el puntero y bloquea cualquier clic. Se cierra con "Saltar";
// si aun así siguiera ahí, se retira la capa del DOM para no quedar bloqueados.
async function cerrarTutorial(page) {
  const capa = page.locator('#tutCapa');
  const visible = (await capa.count()) > 0 && (await capa.isVisible().catch(() => false));
  if (!visible) return;

  console.log('→ Tutorial del panel detectado, cerrándolo...');
  const btnSaltar = page.locator('#tutSalta');
  if ((await btnSaltar.count()) > 0 && (await btnSaltar.isVisible().catch(() => false))) {
    await btnSaltar.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(800);
  }

  if ((await capa.count()) > 0 && (await capa.isVisible().catch(() => false))) {
    await page.evaluate(() => document.querySelector('#tutCapa')?.remove()).catch(() => {});
    console.log('   (tutorial retirado del DOM para que no bloquee los clics)');
  }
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
          if (select) {
            const valorActual = select.value || '';
            const optionSelected = select.querySelector('option:checked') || select.querySelector('option[selected]');
            const textoActual = limpiarInterno(optionSelected?.textContent) || (valorActual === '' ? 'Sin supervisor' : '');

            if (opcionesSupervisor.length === 0) {
              opcionesSupervisor = Array.from(select.options).map((opt) => ({
                value: opt.value,
                text: limpiarInterno(opt.textContent)
              }));
            }

            asignaciones.push({
              indexFila,
              nombre,
              valorActual,
              textoActual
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

// Ubica la fila del DOM de una persona de "Asignaciones y entregas".
// Prioriza el índice leído al inicio, pero valida el nombre contra el DOM vivo:
// si la tabla se re-renderizó y cambió el orden, busca la fila por nombre
// exacto para no tocar a otra persona por error.
async function localizarFila(filasLoc, item) {
  const total = await filasLoc.count();
  const nombreDe = async (i) =>
    limpiar(await filasLoc.nth(i).locator('td').first().textContent().catch(() => ''));

  if (item.indexFila < total && (await nombreDe(item.indexFila)) === item.nombre) {
    return filasLoc.nth(item.indexFila);
  }

  for (let i = 0; i < total; i++) {
    if ((await nombreDe(i)) === item.nombre) return filasLoc.nth(i);
  }
  return null;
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

    let conteoDescalificadosSinTocar = 0;
    let conteoDescalificadosReseteados = 0;
    let conteoYaAsignadosRespetados = 0;
    let conteoNuevasAsignaciones = 0;
    let conteoErrores = 0;

    // Raíz donde vive la tabla: el panel "gente" si existe, si no la página.
    const panelGente = page.locator('#epxTabPan-gente');
    const raiz = (await panelGente.count()) > 0 ? panelGente : page;
    const filasLoc = raiz
      .locator('table')
      .filter({ has: page.locator('thead th:has-text("Supervisor")') })
      .first()
      .locator('tbody tr');

    for (const item of domData.asignaciones) {
      const nombreNorm = normalizarTexto(item.nombre);
      const estaDescalificado = setDescalificados.has(nombreNorm);
      const estaSinSupervisor =
        item.valorActual === '' || normalizarTexto(item.textoActual) === 'sin supervisor';

      const fila = await localizarFila(filasLoc, item);
      if (!fila) {
        console.warn(`⚠️ No se encontró la fila de "${item.nombre}" en "Asignaciones y entregas".`);
        conteoErrores++;
        continue;
      }
      const selectLoc = fila.locator('select.eqsel').first();

      // ---- Descalificados: deben permanecer siempre en "Sin supervisor" ----
      if (estaDescalificado) {
        if (estaSinSupervisor) {
          conteoDescalificadosSinTocar++;
          continue;
        }
        console.log(`⚠️ DESCALIFICADO con supervisor ("${item.textoActual}"): ${item.nombre} → "Sin supervisor".`);
        if (DRY_RUN) {
          conteoDescalificadosReseteados++;
          continue;
        }
        try {
          await selectLoc.selectOption({ value: '' });
          await page.waitForTimeout(500);
          conteoDescalificadosReseteados++;
          console.log(`   ✓ ${item.nombre} restablecido a "Sin supervisor".`);
        } catch (e) {
          console.error(`   ❌ Error al restablecer ${item.nombre}: ${e.message}`);
          conteoErrores++;
        }
        continue;
      }

      // ---- No descalificados: NUNCA se toca un supervisor ya asignado ----
      if (!estaSinSupervisor) {
        conteoYaAsignadosRespetados++;
        continue;
      }

      // ---- Sin supervisor: se asigna según la Fuente de "Su equipo" ----
      const fuente = mapaFuentes.get(nombreNorm) || 'sin fuente';
      const supervisorObjetivo = determinarSupervisorPorFuente(fuente);
      const valorObjetivo = mapaOpciones.get(normalizarTexto(supervisorObjetivo));

      if (!valorObjetivo) {
        console.warn(`⚠️ No se encontró la opción "${supervisorObjetivo}" en el dropdown para ${item.nombre}.`);
        conteoErrores++;
        continue;
      }

      console.log(`→ ${item.nombre}: fuente "${fuente}" → supervisor "${supervisorObjetivo}"`);
      if (DRY_RUN) {
        conteoNuevasAsignaciones++;
        continue;
      }
      try {
        // selectOption dispara los eventos input/change: el onchange inline
        // (epxAsignaSup) se ejecuta solo, no hace falta forzarlo.
        await selectLoc.selectOption({ value: valorObjetivo });
        await page.waitForTimeout(600);
        conteoNuevasAsignaciones++;
        console.log(`   ✓ Asignación guardada para ${item.nombre}.`);
      } catch (e) {
        console.error(`   ❌ Error al asignar ${item.nombre}: ${e.message}`);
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
    console.log(`• Descalificados que ya estaban "Sin supervisor": ${conteoDescalificadosSinTocar}`);
    console.log(`• Descalificados restablecidos a "Sin supervisor": ${conteoDescalificadosReseteados}`);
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
