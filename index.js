// Script de sincronización: EmpowerLink BPO Dashboard → Supabase
// 1. Login automático en https://app.empowerlinkbpo.com/app
// 2. Extrae las tablas del dashboard ("Asignaciones y entregas" y "Su equipo")
// 3. Cruza datos: asigna el Supervisor (tabla 1) a cada miembro del Equipo (tabla 2)
// 4. Calcula el Flag con los pendientes exactos de "Qué le falta"
//    (capacitación, examen, firma, datos bancarios; vacío = al día)
// 5. Deduplica por nombre (PostgreSQL rechaza un upsert que toque la misma
//    fila dos veces dentro de un mismo lote) y escribe en Supabase sin duplicar
// 6. Marca estado = 'inactivo' en quien aparece sin supervisor
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');
const { limpiar, prepararRegistros, prepararSupervisores, prepararBuzones, calcularFlag, calcularAusentesProtegidos, nombresInactivos, ESTADO_INACTIVO } = require('./dedupe');
const { tomarSnapshot } = require('./snapshot');
const { leerBuzones } = require('./buzones');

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
const TAMANO_BORRADO = 50;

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

// --- Marcar `estado = 'inactivo'` en quien aparece sin supervisor ---------
// Va DESPUÉS del upsert y como UPDATE separado, no como una columna más del
// lote.  Razón: la columna `estado` también la edita el usuario a mano con
// valores que el scraper no conoce ("en proceso", "debe entregar headmount").
// Incluirla en el upsert los pisaría en cada corrida.  Aquí solo se escribe la
// única transición que el scraper es dueño de: poner 'inactivo'.
//
// Es idempotente: el filtro de estado deja fuera las filas ya marcadas, así
// que no se vuelve a disparar el trigger de updated_at ni se cuentan como
// cambio en cada corrida.
//
// DOS DETALLES QUE IMPORTAN (verificados contra Supabase, no supuestos):
//
//  1) No se puede filtrar solo con `.neq('estado','inactivo')`.  En SQL,
//     `estado <> 'inactivo'` es NULL —ni verdadero ni falso— cuando `estado`
//     es NULL, así que PostgREST omite esas filas y nunca se marcarían.  Y las
//     filas nuevas o sin `estado` justo vienen en NULL.  Por eso el filtro es
//     `.or('estado.is.null,estado.neq.inactivo')`: incluye el NULL a mano.
//  2) Este PostgREST no devuelve la cabecera de conteo: `count` sale null
//     aunque pidas `count:'exact'`.  La cantidad real se saca de `data.length`
//     (por eso el `.select('nombre')` sin `head:true`, que además da el detalle
//     de a quién se le cambió, útil si hay que auditar).
async function marcarInactivos(filas) {
  const nombres = nombresInactivos(filas);

  if (nombres.length === 0) {
    console.log(`💤 Estado: nadie sin supervisor, no hay nada que marcar.`);
    return 0;
  }

  console.log(`🚫 Marcando estado = "${ESTADO_INACTIVO}" en ${nombres.length} persona(s) sin supervisor...`);

  let marcados = 0;
  let errores = 0;

  for (let i = 0; i < nombres.length; i += TAMANO_BORRADO) {
    const lote = nombres.slice(i, i + TAMANO_BORRADO);
    const { data, error } = await supabase
      .from(TABLA_DESTINO)
      .update({ estado: ESTADO_INACTIVO })
      .in('nombre', lote)
      .or(`estado.is.null,estado.neq.${ESTADO_INACTIVO}`)
      .select('nombre');

    if (error) {
      errores += lote.length;
      console.error(`   ❌ No se pudo marcar un lote de ${lote.length}: ${error.message}`);
      continue;
    }

    // data = SOLO las filas que cambiaron; las que ya estaban en 'inactivo'
    // quedaron fuera por el filtro, así que no cuentan como cambio.
    const cambiados = (data || []).length;
    marcados += cambiados;
    if (cambiados > 0 && i === 0) {
      const muestra = data.slice(0, 5).map((r) => r.nombre).join(', ')
        + (cambiados > 5 ? ` … (+${cambiados - 5})` : '');
      console.log(`   · ${muestra}`);
    }
  }

  const yaMarcados = nombres.length - marcados - errores;
  console.log(`✅ Estado: ${marcados} marcado(s) como "${ESTADO_INACTIVO}", ${yaMarcados} ya lo estaban.`);
  if (errores > 0) {
    console.warn(`⚠️ ${errores} registro(s) no se pudieron marcar.`);
  }

  return marcados;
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

// --- Neutralizar el tutorial del panel (#tutCapa) ---
// Tras el login la app dibuja un tutorial de 13 pasos con un velo (.tut-velo)
// a pantalla completa que intercepta el puntero y bloquea cualquier clic
// (también el de la pestaña "Su gente").  Se cierra con "Saltar" y, sobre todo,
// se neutraliza por CSS: así, aunque la app lo vuelva a dibujar un momento
// después (carrera de tiempos), ya no puede bloquear nada.
async function cerrarTutorial(page) {
  const capa = page.locator('#tutCapa');
  if ((await capa.count()) > 0 && (await capa.isVisible().catch(() => false))) {
    console.log('→ Tutorial del panel detectado, cerrándolo con "Saltar"...');
    const btnSaltar = page.locator('#tutSalta');
    if ((await btnSaltar.count()) > 0) {
      await btnSaltar.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(600);
    }
  }

  // Red de seguridad: pointer-events off + display none, y se borra el nodo.
  await page.evaluate(() => {
    let estilo = document.getElementById('epxTutOff');
    if (!estilo) {
      estilo = document.createElement('style');
      estilo.id = 'epxTutOff';
      estilo.textContent =
        '.tut-velo,.tut-halo{pointer-events:none !important}#tutCapa{display:none !important}';
      document.head.appendChild(estilo);
    }

    // Puede haberse creado otro nodo después de la primera invocación.
    document.getElementById('tutCapa')?.remove();
  }).catch(() => {});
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

    // La UI nueva usa tabs; la UI anterior identificaba el dashboard por h3.
    // Si la UI volvió a cambiar, aceptamos cualquier tabla como señal de carga.
    await page.waitForSelector('div.epx-sect h3, #epxTabBtn-gente, table', { timeout: 60000 });

    // El tutorial puede dibujarse después de que aparezca el dashboard.
    // La llamada también instala una regla CSS que impide que su velo
    // bloquee los clics si vuelve a renderizarse más tarde.
    await cerrarTutorial(page);
  } else {

    // La capa del tutorial también puede estar presente si la sesión ya estaba activa.
    await cerrarTutorial(page);

    console.log('→ Sesión ya activa, sin necesidad de login.');
  }
}

// --- Abrir la pestaña "Su gente" cuando el dashboard usa tabs ---
// La tabla "Su equipo" pertenece al tab "gente" y no está disponible en el
// tab inicial ("Su horas").  Seleccionamos el botón por su id estable y
// esperamos a que la tabla quede visible para no extraer el DOM oculto.
async function abrirTabGente(page) {
  const tab = page.locator('#epxTabBtn-gente');
  const adjunto = await tab.count() > 0;

  // La UI anterior no tenía tabs; en ese caso conservamos el flujo anterior.
  if (!adjunto) {
    console.log('→ El dashboard no muestra tabs; se buscará directamente la tabla "Su equipo".');
    return;
  }

  // La capa del tutorial puede aparecer con retraso después del login.
  // Neutralizarla justo antes del clic evita que #tutCapa intercepte el puntero.
  await cerrarTutorial(page);

  await tab.waitFor({ state: 'visible', timeout: 60000 });

  if (await tab.getAttribute('aria-selected') !== 'true') {
    console.log('→ Abriendo la pestaña "Su gente"...');
    await tab.click({ timeout: 10000 });
  }

  // El panel usa aria-controls="epxTabPan-gente".  Esperamos la tabla que
  // pertenece a ese panel, no sólo el botón, porque la tabla se agrega/renderiza
  // después del click.
  const panel = page.locator('#epxTabPan-gente');
  await panel.waitFor({ state: 'visible', timeout: 60000 });
  await panel.locator('table').first().waitFor({ state: 'visible', timeout: 60000 });
}

async function scrape() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await login(page);

    // La UI nueva usa tabs; la UI anterior identificaba el dashboard por h3.
    // Si la UI volvió a cambiar, aceptamos cualquier tabla como señal de carga.
    await page.waitForSelector('div.epx-sect h3, #epxTabBtn-gente, table', { timeout: 60000 });
    await abrirTabGente(page);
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
      // Las columnas del dashboard cambian con el tiempo.  Hoy son 7:
      //   nombre · fuente · celular · horas aprobadas · en espera del QC ·
      //   rechazadas · qué le falta
      // (antes eran 6, sin "en espera del QC"), por eso la tabla se identifica
      // por sus headers y cada dato se ubica por NOMBRE de columna y no por
      // posición fija: un cambio de orden o una columna nueva ya no rompe nada.
      let tablaEquipo = null;
      let headersEquipo = [];
      for (const tabla of todasLasTablas) {
        // El dashboard puede conservar paneles ocultos con tablas antiguas.
        // Sólo la tabla visible del tab activo debe extraerse.
        if (tabla.offsetParent === null) continue;
        const thead = tabla.querySelector('thead');
        if (!thead) continue;
        const headers = Array.from(thead.querySelectorAll('th')).map(th => 
          th.textContent.trim().toLowerCase()
        );
        if (headers.includes('nombre') && headers.includes('fuente') && headers.some(h => h.includes('falta'))) {
          tablaEquipo = tabla;
          headersEquipo = headers;
          break;
        }
      }

      // Ubica una columna por nombre de header (primero alias exactos, luego parciales)
      const indiceColumna = (...alias) => {
        for (const nombre of alias) {
          const exacto = headersEquipo.findIndex(h => h === nombre);
          if (exacto !== -1) return exacto;
        }
        for (const nombre of alias) {
          const parcial = headersEquipo.findIndex(h => h.includes(nombre));
          if (parcial !== -1) return parcial;
        }
        return -1;
      };

      const col = {
        nombre: indiceColumna('nombre'),
        fuente: indiceColumna('fuente'),
        horasAprobadas: indiceColumna('horas aprobadas', 'aprobadas'),
        enEsperaQc: indiceColumna(
          'en espera del qc',
          'en espera de qc',
          'espera del qc',
          'espera de qc',
          'qc'
        ),
        noAprobadas: indiceColumna('no aprobadas', 'rechazadas'),
        falta: indiceColumna('qué le falta', 'que le falta', 'falta')
      };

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
            // Columna "Head mount": si la cuenta no terminó sus pasos, el
            // dashboard lo avisa con un texto en vez del botón de entrega.
            // Sirve para distinguir una cuenta a medio crear de la cuenta real
            // cuando el mismo nombre aparece en dos filas.
            const pasos = tds[3]?.textContent.trim() || '';
            datos.asignaciones.push({ nombre, supervisor, pasos });
          }
        });
      }

      // ---- Procesar Tabla 2: "Su equipo" ----
      // Cada dato se toma de su columna (ver `col`) y "Qué le falta" se lee de
      // los chips de la celda: un <span class="epx-falta"> por pendiente
      // (capacitación, examen, firma, datos bancarios) o un
      // <span class="epx-ok">al día</span> cuando no falta nada.
      if (tablaEquipo) {
        tablaEquipo.querySelectorAll('tbody tr').forEach((tr) => {
          const tds = tr.querySelectorAll('td');
          if (tds.length < headersEquipo.length) return;

          const nombre = limpiar(tds[col.nombre]?.textContent);
          const fuente = limpiar(tds[col.fuente]?.textContent);
          const horasAprobadas = limpiar(tds[col.horasAprobadas]?.textContent) || '0';
          const enEsperaQc = limpiar(tds[col.enEsperaQc]?.textContent) || '0';
          const noAprobadas = limpiar(tds[col.noAprobadas]?.textContent) || '0';

          const celdaFalta = col.falta >= 0 ? tds[col.falta] : null;
          const faltas = celdaFalta
            ? Array.from(celdaFalta.querySelectorAll('span.epx-falta'))
                .map(span => limpiar(span.textContent))
                .filter(Boolean)
            : [];
          const textoFalta = limpiar(celdaFalta?.textContent);
          const alDia = !!celdaFalta?.querySelector('span.epx-ok') || /^al\s*d[ií]a$/i.test(textoFalta);

          datos.equipo.push({
            nombre,
            fuente,
            horas_aprobadas: horasAprobadas,
            en_espera_qc: enEsperaQc,
            no_aprobadas: noAprobadas,
            faltas,
            texto_falta: textoFalta,
            al_dia: alDia
          });
        });
      }

      return datos;
    });

    // ---- Cruce de datos: asignar Supervisor (tabla 1) a cada miembro (tabla 2) ----
    // Un mismo nombre puede aparecer en VARIAS filas de "Asignaciones y entregas":
    // la cuenta real (con supervisor asignado) y una cuenta a medio crear que el
    // dashboard lista como "Sin supervisor" + "Aún no ha terminado sus pasos".
    // Antes ganaba la ÚLTIMA fila (por eso se perdía el supervisor bueno).
    // Ahora gana la más completa; ver prepararSupervisores() en dedupe.js.
    const {
      porNombre: supervisorPorNombre,
      duplicados: supervisoresDuplicados
    } = prepararSupervisores(datos.asignaciones);

    if (supervisoresDuplicados.length > 0) {
      console.warn(`⚠️ ${supervisoresDuplicados.length} nombre(s) con varias filas en "Asignaciones y entregas":`);
      supervisoresDuplicados.forEach((d) => {
        console.warn(
          `   · ${d.nombre} (x${d.veces + 1}) → se toma "${d.supervisor || 'Sin supervisor'}"` +
          ` · se descarta: ${d.descartados.join(' | ')}`
        );
      });
    }

    // ---- Datos de la RPC de buzones: correo y estado de onboarding ----
    // El DOM NO trae el correo corporativo (la columna "Celular" es solo un chip
    // de estado). Ese dato vive en `partner_buzones_de_mi_gente`, la RPC que el
    // propio panel ya usa. Se pide desde la misma página con la sesión abierta.
    // Si falla, el scraper sigue igual que antes: son campos que se pueden
    // rellenar en la próxima corrida.
    let buzonesPorNombre = new Map();
    try {
      const filasBuzon = await leerBuzones(page);
      const prep = prepararBuzones(filasBuzon);
      buzonesPorNombre = prep.porNombre;

      console.log(`📬 Buzones: ${filasBuzon.length} persona(s) leída(s) de la RPC.`);
      if (prep.duplicados.length > 0) {
        console.warn(`⚠️ ${prep.duplicados.length} nombre(s) con varias cuentas en la RPC:`);
        prep.duplicados.forEach((d) => {
          console.warn(`   · ${d.nombre} (${d.veces} cuentas) → id ${d.elegido || 's/id'}${d.correo ? ` · ${d.correo}` : ''}`);
        });
      }
    } catch (e) {
      console.warn(`⚠️ No se pudieron leer los datos de buzón: ${e.message}`);
      console.warn('   El correo institucional quedará vacío hasta la próxima corrida.');
    }

    const registros = datos.equipo.map((m) => {
      const nombre = limpiar(m.nombre);
      const supervisor = supervisorPorNombre.get(nombre.toLocaleLowerCase()) || 'Sin supervisor';
      const buzon = buzonesPorNombre.get(nombre.toLocaleLowerCase()) || {};

      return {
        nombre,
        fuente: limpiar(m.fuente),
        horas_aprobadas: limpiar(m.horas_aprobadas),
        en_espera_qc: limpiar(m.en_espera_qc),
        no_aprobadas: limpiar(m.no_aprobadas),
        supervisor,
        flag: calcularFlag(m),
        // De la RPC de buzones (pueden venir vacíos si la RPC falló)
        correo_institucional: buzon.correo_institucional || '',
        participante_id: buzon.participante_id || '',
        head_mount: buzon.head_mount || '',
        que_falta: buzon.que_falta || '',
        buzon_creado: buzon.buzon_creado === true,
        clave_lista: buzon.clave_lista === true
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

    // ---- Limpieza: borra los que ya no aparecen en el dashboard ----
    // La tabla queda espejo del dashboard.  Si la corrida vino incompleta
    // (pocas filas), la limpieza se cancela sola para no vaciar la tabla.
    // El histórico de equipo_snapshot NO se toca: los snapshots ya guardados
    // quedan como están.
    //
    // ATENCION: las filas del formulario de apply (`origen = 'apply'`) y las
    // que ya tienen `payment_token` se EXCLUYEN del borrado (ver
    // `calcularAusentesProtegidos` en dedupe.js).  No vienen del dashboard,
    // son candidatos con su Binance ID: borrarlas perderia el pago y el link
    // que ya se repartio.  De ahi el `select('nombre, origen, payment_token')`.
    const { data: actualesDB, error: errorLectura } = await supabase
      .from(TABLA_DESTINO)
      .select('nombre, origen, payment_token');

    if (errorLectura) {
      console.warn(`⚠️ No se pudo leer "${TABLA_DESTINO}" para la limpieza: ${errorLectura.message}`);
    } else {
      const { ausentes, bloqueado, motivo } = calcularAusentesProtegidos(
        actualesDB || [],
        filas.map((f) => f.nombre)
      );

      if (bloqueado) {
        console.warn(`⚠️ Limpieza cancelada: ${motivo}. Revisa la corrida antes de borrar registros.`);
      } else if (ausentes.length === 0) {
        console.log('🧽 Limpieza: no hay registros obsoletos.');
      } else {
        let borrados = 0;
        for (let i = 0; i < ausentes.length; i += TAMANO_BORRADO) {
          const lote = ausentes.slice(i, i + TAMANO_BORRADO);
          const { error: errorBorrado, count } = await supabase
            .from(TABLA_DESTINO)
            .delete({ count: 'exact' })
            .in('nombre', lote);

          if (errorBorrado) {
            console.error(`❌ No se pudieron borrar ${lote.length} registro(s): ${errorBorrado.message}`);
          } else {
            borrados += count ?? lote.length;
          }
        }
        const muestra = ausentes.slice(0, 10).join(', ') + (ausentes.length > 10 ? ' …' : '');
        console.log(`🗑️ ${borrados}/${ausentes.length} registro(s) eliminado(s) por ya no estar en el dashboard: ${muestra}`);
        if (borrados === 0) {
          console.warn('⚠️ No se borró nada: revisa que la key de Supabase tenga permiso de DELETE.');
        }
      }
    }

    // ---- Estado: 'inactivo' para quien aparece sin supervisor ----
    // Va al final, después de la limpieza: así solo se marcan las filas que de
    // verdad quedaron en la tabla, y no se pierde una llamada de red marcando
   // alguien que acto seguido se borra por estar fuera del dashboard.
    await marcarInactivos(filas);

  } catch (error) {
    console.error('❌ Error durante la sincronización:', error.message);
    process.exit(1);
  } finally {
    await browser.close();
  }
}

(async () => {
  try {
    await scrape();
    await tomarSnapshot();
  } catch (error) {
    console.error('❌ Error fatal:', error);
    process.exit(1);
  }
})();