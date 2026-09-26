// Script de sincronización: "Ranking de su gente" → Supabase (tabla daily_podio)
// 1. Inicia sesión en https://app.empowerlinkbpo.com/app
// 2. Extrae la tabla "Ranking de su gente" (.epx-card.epx-rank)
// 3. Extrae Persona, Horas por día, Frente al resto, Clasificación y los 14 días del Sparkline
// 4. Mapea cada día a una fila { fecha, nombre, horas_del_dia, horas_por_dia, frente_al_resto, clasificacion }
// 5. Upsert idempotente en Supabase por lote (onConflict: 'fecha,nombre')
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright');
const { prepararFilasDailyPodio, obtenerAnioCaracas } = require('./daily_podio_parser');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const EMPOWER_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com/app';
const EMPOWER_EMAIL = process.env.EMPOWER_EMAIL;
const EMPOWER_PASS = process.env.EMPOWER_PASS;

const TABLA_DESTINO = 'daily_podio';
const TAMANO_LOTE = 200;

if (!SUPABASE_URL || !SUPABASE_KEY || !EMPOWER_EMAIL || !EMPOWER_PASS) {
  console.error('❌ Faltan variables de entorno. Revisa el archivo .env');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// --- Cerrar el banner de cookies si aparece ---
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

  await page.evaluate(() => {
    let estilo = document.getElementById('epxTutOff');
    if (!estilo) {
      estilo = document.createElement('style');
      estilo.id = 'epxTutOff';
      estilo.textContent =
        '.tut-velo,.tut-halo{pointer-events:none !important}#tutCapa{display:none !important}';
      document.head.appendChild(estilo);
    }
    document.getElementById('tutCapa')?.remove();
  }).catch(() => {});
}

// --- Iniciar sesión en el portal ---
async function login(page) {
  console.log('→ Navegando a EmpowerLink...');
  await page.goto(EMPOWER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);

  await cerrarCookies(page);
  await page.waitForTimeout(1500);

  const tienePassword = await page.locator('input[type="password"]').count();
  if (tienePassword > 0) {
    console.log('→ Formulario de login detectado, autenticando...');
    await page.locator('#email').fill(EMPOWER_EMAIL);
    await page.locator('#password').fill(EMPOWER_PASS);

    const btn = page.locator('#btnLogin');
    if ((await btn.count()) > 0) {
      await btn.click({ timeout: 10000 });
    } else {
      await page.locator('#password').press('Enter');
    }

    await page.waitForSelector('div.epx-sect h3, #epxTabBtn-gente, table, .epx-card.epx-rank', { timeout: 60000 });
    await cerrarTutorial(page);
  } else {
    await cerrarTutorial(page);
    console.log('→ Sesión ya activa.');
  }
}


// --- Extracción de la tabla "Ranking de su gente" ---
async function extraerRanking(page) {
  console.log('→ Buscando tarjeta y tabla "Ranking de su gente"...');
  await cerrarTutorial(page);
  await page.waitForSelector('.epx-card.epx-rank, table.epx-rank-t', { timeout: 60000 });

  const items = await page.evaluate(() => {
    const limpiar = (t = '') => t.replace(/\s+/g, ' ').trim();
    const contenedor = document.querySelector('.epx-card.epx-rank') || document;
    const tabla = contenedor.querySelector('table.epx-rank-t') ||
      Array.from(document.querySelectorAll('table')).find(t => {
        const thead = t.querySelector('thead');
        return thead && thead.textContent.toLowerCase().includes('horas por día') && thead.textContent.toLowerCase().includes('14 días');
      });

    if (!tabla) return [];

    const filas = Array.from(tabla.querySelectorAll('tbody tr'));
    const resultados = [];

    for (const tr of filas) {
      const tdQuien = tr.querySelector('td.epx-rank-quien') || tr.querySelectorAll('td')[0];
      const nombreB = tdQuien ? tdQuien.querySelector('b') : null;
      const nombre = limpiar(nombreB ? nombreB.textContent : tdQuien?.textContent);
      if (!nombre) continue;

      // Nota de perfil bajo el nombre, ej: "con el celular desde el 11 sep"
      const nota = limpiar(tdQuien?.querySelector('.ps')?.textContent || '');

      const tdHoras = tr.querySelector('td.epx-rank-num, td[data-l="Horas por día"]') || tr.querySelectorAll('td')[1];
      const horasB = tdHoras ? tdHoras.querySelector('b') : null;
      const horasPorDia = limpiar(horasB ? horasB.textContent : tdHoras?.textContent);
      // Total historico con ventana variable (2 a 26 dias segun ingreso)
      const horasNota = limpiar(tdHoras?.querySelector('.ps')?.textContent || '');

      const tdFrente = tr.querySelector('td[data-l="Frente al resto"]') || tr.querySelectorAll('td')[2];
      let frenteAlResto = '';
      let clasificacion = '';
      if (tdFrente) {
        const pill = tdFrente.querySelector('.pill, .epx-rank-baja');
        if (pill) clasificacion = limpiar(pill.textContent.replace(/[▼▲]/g, ''));
        // Clonar la celda y quitar la píldora para quedarnos sólo con la razón
        const clon = tdFrente.cloneNode(true);
        clon.querySelectorAll('.pill, .epx-rank-baja').forEach(p => p.remove());
        frenteAlResto = limpiar(clon.textContent);
      }

      const tdSpark = tr.querySelector('td[data-l="Últimos 14 días"]') || tr.querySelectorAll('td')[3];
      const titles = [];
      if (tdSpark) {
        const rects = tdSpark.querySelectorAll('svg.epx-spark rect, rect');
        rects.forEach(r => {
          const titleEl = r.querySelector('title');
          const titleAttr = r.getAttribute('title');
          const texto = titleEl ? titleEl.textContent : titleAttr;
          if (texto && texto.includes(':')) {
            titles.push(limpiar(texto));
          }
        });
      }

      resultados.push({
        nombre,
        nota,
        horas_por_dia: horasPorDia,
        horas_nota: horasNota,
        frente_al_resto: frenteAlResto,
        clasificacion,
        aria: tdSpark?.querySelector('svg.epx-spark')?.getAttribute('aria-label') || null,
        sparkline_titles: titles
      });
    }

    return resultados;
  });

  return items;
}

// --- Recalcular métricas diarias en Postgres (mediana, ratio, delta, rank) ---
// Se hace del lado de la base para que las 14 fechas queden consistentes entre
// sí con el equipo completo, y no dependan del estado de corridas anteriores.
async function recalcularMetricas(filas) {
  const fechas = [...new Set(filas.map(f => f.fecha))].sort();
  if (fechas.length === 0) return null;

  console.log(`→ Recalculando mediana/ratio/rank de ${fechas.length} día(s) en Postgres...`);
  const { data, error } = await supabase.rpc('podio_recalcular', { p_fechas: fechas });

  if (error) {
    // No debe abortar el proceso: las filas base ya quedaron guardadas.
    // Pero SÍ debe quedar registrado como advertencia visible.
    console.warn(`⚠️ No se pudieron recalcular las métricas diarias: ${error.message}`);
    console.warn('   Revisa que las migraciones 0006/0007 estén aplicadas en Supabase.');
    console.warn('   Las columnas mediana_equipo_dia / rank_dia / ratio_vs_mediana_dia');
    console.warn('   quedarán en NULL hasta que se corrija.');
    return { ok: false, error: error.message };
  }

  // Validar que realmente se recalculó algo. Antes esto se reportaba como
  // éxito aunque la función no hubiera procesado ninguna fila.
  const fechasProcesadas = Array.isArray(data) ? data.length : 0;
  const filasProcesadas = Array.isArray(data)
    ? data.reduce((acc, r) => acc + (r.filas_procesadas || 0), 0)
    : 0;

  if (fechasProcesadas === 0 || filasProcesadas === 0) {
    console.warn('⚠️ La función podio_recalcular respondió sin procesar filas.');
    console.warn('   Las columnas calculadas (mediana, rank, ratio) siguen sin valores.');
    return { ok: false, error: 'sin filas procesadas' };
  }

  console.log(`✅ Métricas diarias recalculadas: ${fechasProcesadas} día(s), ${filasProcesadas} fila(s).`);
  return { ok: true, fechas: fechasProcesadas, filas: filasProcesadas };
}

// --- Upsert por lotes en Supabase con clave primaria compuesta (fecha, nombre) ---
async function upsertDailyPodio(filas) {
  let escritos = 0;
  let errores = 0;

  for (let i = 0; i < filas.length; i += TAMANO_LOTE) {
    const lote = filas.slice(i, i + TAMANO_LOTE);
    const { error } = await supabase
      .from(TABLA_DESTINO)
      .upsert(lote, { onConflict: 'fecha,nombre' });

    if (!error) {
      escritos += lote.length;
      continue;
    }

    const numLote = Math.floor(i / TAMANO_LOTE) + 1;
    console.warn(`⚠️ Lote ${numLote} de daily_podio falló (${error.message}). Reintentando fila por fila...`);

    // Reintento en paralelo (limitado) en vez de uno por uno: con 1134 filas
    // secuenciales la corrida tardaba más de 3 minutos.
    const CONCURRENCIA = 10;
    for (let j = 0; j < lote.length; j += CONCURRENCIA) {
      const grupo = lote.slice(j, j + CONCURRENCIA);
      const resultados = await Promise.all(
        grupo.map(async (fila) => {
          const { error: errFila } = await supabase
            .from(TABLA_DESTINO)
            .upsert(fila, { onConflict: 'fecha,nombre' });
          return { fila, error: errFila };
        })
      );
      for (const r of resultados) {
        if (r.error) {
          errores++;
          console.error(`   ❌ [${r.fila.fecha}] ${r.fila.nombre}: ${r.error.message}`);
        } else {
          escritos++;
        }
      }
    }
  }

  if (errores > 0) {
    console.warn(`⚠️ ${errores} registro(s) no se pudieron escribir en daily_podio.`);
  }

  return escritos;
}

// --- Flujo Principal ---
async function runDailyPodio() {
  console.log('🚀 Iniciando scraper daily_podio...');
  const anioCaracas = obtenerAnioCaracas();
  console.log(`📅 Año de referencia para fechas: ${anioCaracas}`);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await login(page);

    const items = await extraerRanking(page);
    console.log(`📊 Personas encontradas en el ranking: ${items.length}`);

    if (items.length === 0) {
      console.warn('⚠️ No se encontraron filas en el Ranking de su gente.');
      return;
    }

    const filas = prepararFilasDailyPodio(items, anioCaracas);
    console.log(`📈 Registros diarios a upsertar (14 días por persona): ${filas.length}`);

    if (filas.length === 0) {
      console.warn('⚠️ No se generaron filas de fechas válidas para guardar.');
      return;
    }

    console.log('Ejemplo de registro a guardar:', JSON.stringify(filas[0], null, 2));

    console.log(`→ Escribiendo registros en la tabla "${TABLA_DESTINO}"...`);
    const escritos = await upsertDailyPodio(filas);

    if (escritos === 0) {
      throw new Error(
        `No se pudo escribir ningún registro en "${TABLA_DESTINO}". ` +
        'Verifica que la tabla exista (migración 0005) y que la key tenga permisos de escritura.'
      );
    }

    console.log(`✅ Finalizado con éxito: ${escritos}/${filas.length} registros guardados en "${TABLA_DESTINO}".`);

    // Métricas derivadas (mediana del equipo, ratio, delta, rank) en Postgres.
    // Si fallan, la corrida se marca como error: las filas base ya están
    // guardadas, pero el paso siguiente (corregir y recalcular) es necesario
    // para que el dataset quede completo.
    const recalculo = await recalcularMetricas(filas);
    if (!recalculo || !recalculo.ok) {
      throw new Error(
        'Las métricas diarias no se pudieron recalcular. ' +
        'Revisa las migraciones 0006/0007 y ejecuta ' +
        'SELECT * FROM podio_recalcular(NULL); en Supabase. ' +
        `Detalle: ${recalculo ? recalculo.error : 'sin respuesta'}`
      );
    }

    // Resumen corto de lo que quedó en la base
    const fechas = [...new Set(filas.map(f => f.fecha))].sort();
    console.log(`🗓️  Ventana guardada: ${fechas[0]} → ${fechas[fechas.length - 1]} (${fechas.length} días)`);
    console.log(`ℹ️  Consultas rápidas: SELECT * FROM podio_hoy;`);
    console.log(`ℹ️  Por persona:       SELECT * FROM podio_resumen_personas ORDER BY horas_total DESC;`);
    console.log(`ℹ️  Evolución diaria:  SELECT * FROM podio_evolucion_diaria ORDER BY fecha;`);

  } catch (error) {
    console.error('❌ Error fatal en daily_podio:', error.message);
    process.exit(1);
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  runDailyPodio().catch((err) => {
    console.error('❌ Error no controlado:', err);
    process.exit(1);
  });
}

module.exports = {
  runDailyPodio,
  extraerRanking,
  upsertDailyPodio,
  recalcularMetricas,
  login,
  cerrarCookies,
  cerrarTutorial
};
