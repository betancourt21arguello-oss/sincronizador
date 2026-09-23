// Script de sincronización: EmpowerLink BPO Dashboard → Supabase
// 1. Login automático en https://app.empowerlinkbpo.com/app
// 2. Extrae las tablas del dashboard ("Asignaciones y entregas" y "Su equipo")
// 3. Cruza datos: asigna el Supervisor (tabla 1) a cada miembro del Equipo (tabla 2)
// 4. Calcula el Flag según la regla "al día"
// 5. Deduplica por nombre (PostgreSQL rechaza un upsert que toque la misma
//    fila dos veces dentro de un mismo lote) y escribe en Supabase sin duplicar
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');
const { limpiar, prepararRegistros } = require('./dedupe');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

const TABLA_DESTINO = 'equipo_empowerlink';

if (!SUPABASE_URL || !SUPABASE_KEY || !EMPOWER_EMAIL || !EMPOWER_PASS) {
  console.error('❌ Faltan variables de entorno. Revisa el archivo .env');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// --- Upsert por lotes: cada lote llega ya sin nombres repetidos (dedupe.js).
//     Si un lote falla, se reintenta fila por fila para que un solo registro
//     problemático no tumbe toda la sincronización (el workflow de GitHub
//     Actions terminaría con exit code 1). ---
const TAMANO_LOTE = 200;

async function upsertPorLotes(filas) {
  let escritos = 0;
  let errores = 0;

  for (let i = 0; i < filas.length; i += TAMANO_LOTE) {
    const lote = filas.slice(i, i + TAMANO_LOTE);
    const { error } = await supabase
      .from(TABLA_DESTINO)
      .upsert(lote, { onConflict: 'nombre' });

    if (!error) {
      escritos += lote.length;
      continue;
    }

    const numeroLote = Math.floor(i / TAMANO_LOTE) + 1;
    console.warn(`⚠️ El lote ${numeroLote} falló (${error.message}). Reintentando fila por fila...`);

    for (const fila of lote) {
      const { error: errorFila } = await supabase
        .from(TABLA_DESTINO)
        .upsert(fila, { onConflict: 'nombre' });

      if (errorFila) {
        errores++;
        console.error(`   ❌ ${fila.nombre}: ${errorFila.message}`);
      } else {
        escritos++;
      }
    }
  }

  if (errores > 0) {
    console.warn(`⚠️ ${errores} registro(s) no se pudieron escribir.`);
  }
  if (escritos === 0) {
    throw new Error('No se pudo escribir ningún registro en Supabase.');
  }
  return escritos;
}

// --- Cerrar el banner de cookies (Elfsight Cookie Consent) si aparece ---
// El widget usa #el-ck-banner como contenedor y #ck1-ok como botón de aceptar.
async function cerrarCookies(page) {
  const banner = page.locator('#el-ck-banner');
  const visible = await banner.count() > 0 && await banner.isVisible().catch(() => false);
  if (!visible) return;

  console.log('→ Banner de cookies detectado, cerrándolo...');

  // Botón de aceptar del widget Elfsight Cookie Consent
  const btnAceptar = page.locator('#ck1-ok, #ck1-ok button, button#ck1-ok').first();
  if (await btnAceptar.count() > 0) {
    await btnAceptar.click({ timeout: 5000 }).catch(() => {});
  } else {
    // Fallback: cualquier botón dentro del banner
    const btnFallback = banner.locator('button').first();
    if (await btnFallback.count() > 0) {
      await btnFallback.click({ timeout: 5000 }).catch(() => {});
    }
  }

  // Esperar a que el banner desaparezca (oculto o eliminado del DOM)
  await page.waitForFunction(
    () => {
      const b = document.querySelector('#el-ck-banner');
      return !b || b.offsetParent === null || getComputedStyle(b).display === 'none';
    },
    { timeout: 10000 }
  ).catch(() => {});
}

// --- Login robusto: navega y, si aparece el formulario, inicia sesión ---
async function login(page) {
  console.log('→ Navegando al dashboard...');
  await page.goto(EMPOWER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

  // Esperar un poco a que la app decida si muestra login o dashboard
  await page.waitForTimeout(2500);

  // Cerrar el banner de cookies antes de interactuar con el login
  await cerrarCookies(page);

  // Dar tiempo al DOM para que se asiente después de cerrar cookies
  await page.waitForTimeout(1500);

  const tienePassword = await page.locator('input[type="password"]').count();
  if (tienePassword > 0) {
    console.log('→ Formulario de login detectado, iniciando sesión...');

    const emailInput = page.locator('#email');
    const passInput = page.locator('#password');

    await emailInput.fill(EMPOWER_EMAIL);
    await passInput.fill(EMPOWER_PASS);

    // Click en el botón de ingreso - el botón "Entrar" tiene id="btnLogin"
    const btn = page.locator('#btnLogin');

    if (await btn.count() > 0) {
      await btn.click({ timeout: 10000 });
    } else {
      await passInput.press('Enter');
    }

    // Esperar a que cargue el dashboard (login exitoso vía SPA)
    // La URL no cambia, pero aparecen las secciones del dashboard
    await page.waitForSelector('div.epx-sect h3', { timeout: 60000 });
  } else {
    console.log('→ Sesión ya activa, sin necesidad de login.');
  }
}

async function scrape() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await login(page);

    // Esperar a que cargue el dashboard: buscamos el título de la sección "Su panel de partner"
    // o cualquiera de las secciones del dashboard
    await page.waitForSelector('div.epx-sect h3', { timeout: 60000 });
    console.log('✅ Dashboard cargado. Extrayendo datos...');

    const datos = await page.evaluate(() => {
      // Función auxiliar para limpiar texto
      const limpiar = (texto = '') => texto.replace(/\s+/g, ' ').trim();

      // Extraer datos identificando tablas por sus headers únicos (máximo robustez)
      const datos = { asignaciones: [], equipo: [] };

      // Obtener todas las tablas de la página
      const todasLasTablas = Array.from(document.querySelectorAll('table'));

      // ---- Identificar la tabla "Asignaciones y entregas" ----
      // Tiene headers: ["nombre", "celular", "supervisor", "head mount"]
      let tablaAsig = null;
      for (const tabla of todasLasTablas) {
        const thead = tabla.querySelector('thead');
        if (!thead) continue;
        const headers = Array.from(thead.querySelectorAll('th')).map(th => 
          th.textContent.trim().toLowerCase()
        );
        // Verificar si coincide con el patrón de "Asignaciones y entregas"
        // Esta tabla tiene exactamente 4 columnas de datos y el tercer header es "supervisor"
        if (headers.length >= 4 && 
            headers[0] === 'nombre' && 
            headers[1] === 'celular' && 
            headers[2] === 'supervisor') {
          tablaAsig = tabla;
          break;
        }
      }

      // ---- Identificar la tabla "Su equipo" ----
      // Tiene headers: ["nombre", "fuente", "celular", "horas aprobadas", "no aprobadas", "qué le falta"]
      let tablaEquipo = null;
      for (const tabla of todasLasTablas) {
        const thead = tabla.querySelector('thead');
        if (!thead) continue;
        const headers = Array.from(thead.querySelectorAll('th')).map(th => 
          th.textContent.trim().toLowerCase()
        );
        // Verificar si coincide con el patrón de "Su equipo"
        // Esta tabla tiene 6 columnas y el segundo header es "fuente"
        if (headers.length >= 6 && 
            headers[0] === 'nombre' && 
            headers[1] === 'fuente' && 
            headers[2] === 'celular') {
          tablaEquipo = tabla;
          break;
        }
      }

      // ---- Procesar Tabla 1: "Asignaciones y entregas" ----
      // Columnas: [0] Nombre, [1] Celular, [2] Supervisor (dropdown), [3] Head mount
      if (tablaAsig) {
        tablaAsig.querySelectorAll('tbody tr').forEach((tr) => {
          const tds = tr.querySelectorAll('td');
          if (tds.length >= 4) {
            const nombre = tds[0]?.textContent.trim() || '';
            // Supervisor: extraer el option selected del select con clase eqsel
            const select = tds[2]?.querySelector('select.eqsel');
            const optionElegida = select ? select.querySelector('option[selected]') : null;
            const supervisor = optionElegida ? optionElegida.textContent.trim() : 'Sin supervisor';
            datos.asignaciones.push({ nombre, supervisor });
          }
        });
      }

      // ---- Procesar Tabla 2: "Su equipo" ----
      // Columnas: [0] Nombre, [1] Fuente, [2] Celular, [3] Horas aprobadas, [4] No aprobadas, [5] Qué le falta
      if (tablaEquipo) {
        tablaEquipo.querySelectorAll('tbody tr').forEach((tr) => {
          const tds = tr.querySelectorAll('td');
          if (tds.length >= 6) {
            const nombre = tds[0]?.textContent.trim() || '';
            const fuente = limpiar(tds[1]?.textContent) || '';
            const horasAprobadas = limpiar(tds[3]?.textContent) || '0';
            const noAprobadas = limpiar(tds[4]?.textContent) || '0';

            // "Qué le falta": puede contener <span class="epx-falta"> uno o varios, o texto "al día"
            const quintaColumna = tds[5];
            let textoFalta = '';
            const spansFalta = quintaColumna.querySelectorAll('span.epx-falta');
            if (spansFalta.length > 0) {
              // Extraer texto de todos los spans de falta
              textoFalta = Array.from(spansFalta).map(span => span.textContent.trim()).join(', ');
            } else {
              // Si no hay spans, usar el texto directo
              textoFalta = limpiar(quintaColumna.textContent);
            }

            // Regla Flag: si es "al día" o vacío -> flag = null/ vacío; si tiene faltas -> concatenarlas
            let flag = '';
            const lowerFalta = textoFalta.toLowerCase();
            if (lowerFalta.includes('al día')) {
              flag = ''; // al día = sin flag
            } else if (textoFalta === '') {
              flag = ''; // vacío = sin flag
            } else {
              // Concatenar las faltas separadas por comas
              flag = textoFalta;
            }

            datos.equipo.push({ nombre, fuente, horas_aprobadas: horasAprobadas, no_aprobadas: noAprobadas, flag });
          }
        });
      }

      return datos;
    });

    // ---- Cruce de datos: asignar Supervisor (tabla 1) a cada miembro (tabla 2) ----
    const supervisorPorNombre = new Map();
    datos.asignaciones.forEach((a) => {
      const nombre = limpiar(a.nombre);
      if (nombre && a.supervisor) {
        supervisorPorNombre.set(nombre.toLocaleLowerCase(), limpiar(a.supervisor));
      }
    });

    const registros = datos.equipo.map((m) => {
      const nombre = limpiar(m.nombre);
      const supervisor = supervisorPorNombre.get(nombre.toLocaleLowerCase()) || 'Sin supervisor';
      return {
        nombre,
        fuente: limpiar(m.fuente),
        horas_aprobadas: limpiar(m.horas_aprobadas),
        no_aprobadas: limpiar(m.no_aprobadas),
        supervisor,
        flag: limpiar(m.flag)
      };
    });

    console.log(`📊 Asignaciones: ${datos.asignaciones.length} · Miembros del equipo: ${registros.length}`);
    if (registros.length > 0) {
      console.log('Ejemplo:', JSON.stringify(registros[0], null, 2));
    }

    if (registros.length === 0) {
      console.warn('⚠️ No se encontraron filas en la tabla "Su equipo". No se hará upsert.');
      return;
    }

    // ---- Deduplicar por nombre antes de escribir ----
    // PostgreSQL no permite que un mismo INSERT ... ON CONFLICT DO UPDATE toque
    // la misma fila dos veces ("cannot affect row a second time"), así que el
    // lote debe llegar sin nombres repetidos.
    const { registros: filas, duplicados, sinNombre } = prepararRegistros(registros);

    if (sinNombre > 0) {
      console.warn(`⚠️ ${sinNombre} fila(s) sin nombre descartada(s).`);
    }
    if (duplicados.length > 0) {
      console.warn(`⚠️ ${duplicados.length} nombre(s) repetido(s) fusionado(s) en un solo registro:`);
      duplicados.slice(0, 10).forEach((d) => {
        const detalle = d.diferencias.length > 0 ? ` → ${d.diferencias.join(' | ')}` : '';
        console.warn(`   · ${d.nombre} (x${d.veces + 1})${detalle}`);
      });
      if (duplicados.length > 10) {
        console.warn(`   · … y ${duplicados.length - 10} nombre(s) más.`);
      }
    }

    if (filas.length === 0) {
      console.warn('⚠️ Tras deduplicar no quedaron registros para escribir.');
      return;
    }

    // ---- Upsert en Supabase (match por nombre, sin duplicar) ----
    console.log(`→ Escribiendo ${filas.length} registros en "${TABLA_DESTINO}" (match por nombre)...`);
    const escritos = await upsertPorLotes(filas);
    console.log(`✅ Sincronización completada: ${escritos}/${filas.length} registros escritos.`);

  } catch (error) {
    console.error('❌ Error durante la sincronización:', error.message);
    process.exit(1);
  } finally {
    await browser.close();
  }
}

scrape().catch((e) => {
  console.error('Error fatal:', e);
  process.exit(1);
});