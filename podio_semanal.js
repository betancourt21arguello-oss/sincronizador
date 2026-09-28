// =============================================================================
// podio_semanal.js — snapshot semanal por agente (domingo -> domingo)
// =============================================================================
// QUE GUARDA
//
// Por cada agente y cada semana, en podio_semanal:
//   horas_aprobadas     horas que la semana cerro aprobadas
//   horas_en_espera_qc  horas de esa semana que aun no pasaron QC
//   horas_producidas    total producido en la ventana
//   + dias con produccion, mejor dia, etc.
//
// LIMITES DE SEMANA
//
// Domingo 8:01 PM VZ (apertura) -> domingo 8:00 PM VZ (cierre). 168 horas.
// Nuestro origen solo tiene dias de calendario, asi que la ventana se materializa
// como los 7 dias que TERMINAN en el domingo de cierre (lunes..domingo). Las ~4h
// del domingo de apertura tras las 20:01 no se asignan a ninguna semana: sumarlas
// las duplicaria. Ver podio_comun.js y la migracion 0009.
//
// POR QUE EL PENDIENTE SE CALCULA SOBRE EL TOTAL Y NO DIA A DIA
//
// El QC aprueba con retraso: hay 32 filas reales donde lo aprobado de un dia
// supera lo producido de ese mismo dia (se aprobo al dia siguiente). Si se
// restara dia a dia, esas filas darian negativo y el total semanal saldria mal.
// Por eso la migracion 0009 suma primero y resta despues, con piso en 0.
//
// USO
//   node podio_semanal.js               -> recalcula todas las semanas
//   node podio_semanal.js --semanas 4   -> solo las ultimas 4
//   node podio_semanal.js --solo-leer   -> no recalcula, solo muestra
// =============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { ultimasSemanas, domingoCierre, rangoSemana } = require('./podio_comun');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const TABLA = 'podio_semanal';
const LOTE = 500;

const NOTA_LIMITES =
  'Ventana = 8 dias de calendario, del domingo de apertura (20:01 VZ) al ' +
  'domingo de cierre (20:00 VZ). Verificado contra los totales del portal.';

const r2 = (x) => Number((Number(x) || 0).toFixed(2));

/**
 * Lee daily_podio paginando.
 *
 * PostgREST corta en 1000 filas por respuesta aunque se pida mas: una sola
 * consulta devolvia 1000 de 6660 y hacia creer que el equipo era de 23 personas
 * en vez de 148. El recorrido es explicito por eso.
 */
async function leerDiario(supabase, desde, hasta) {
  const todas = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await supabase
      .from('daily_podio')
      .select('fecha,nombre,horas_del_dia,horas_aprobadas_dia')
      .gte('fecha', desde || '0000-01-01')
      .lte('fecha', hasta || '9999-12-31')
      .range(off, off + 999);
    if (error) throw new Error(`Error leyendo daily_podio: ${error.message}`);
    todas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return todas;
}

/**
 * Agrega las filas diarias en una fila por semana y persona.
 *
 * La ventana son los 8 dias de calendario que van del domingo de apertura al
 * domingo de CIERRE. Y el pendiente de QC se calcula sobre el TOTAL de la
 * semana, no dia a dia: el QC aprueba con retraso, hay dias reales donde lo
 * aprobado supera lo producido, y restar por dia daria negativos que no existen.
 *
 * @param {Array} filas filas de daily_podio
 * @returns {Array} filas listas para podio_semanal
 */
function agregarPorSemana(filas) {
  const porSemana = new Map();

  for (const f of filas) {
    const semana = domingoCierre(f.fecha);
    const r = rangoSemana(semana);
    // Solo entra lo que cae dentro de la ventana de SU semana.
    if (f.fecha < r.desde || f.fecha > r.hasta) continue;

    const clave = `${semana}|${f.nombre}`;
    if (!porSemana.has(clave)) {
      porSemana.set(clave, {
        semana,
        desde: r.desde,
        hasta: r.hasta,
        nombre: f.nombre,
        producidas: 0,
        aprobadas: 0,
        diasRegistrados: 0,
        diasProd: 0,
        diasApr: 0,
        mejor: 0,
        mejorFecha: null,
      });
    }
    const a = porSemana.get(clave);

    const producidas = Number(f.horas_del_dia) || 0;
    // NULL en aprobado significa "el origen no lo trae" (trae_aprobadas=false).
    // No es 0, asi que no se resta como si fuera cero.
    const aprobadas =
      f.horas_aprobadas_dia === null || f.horas_aprobadas_dia === undefined
        ? null
        : Number(f.horas_aprobadas_dia) || 0;

    a.producidas += producidas;
    if (aprobadas !== null) a.aprobadas += aprobadas;
    a.diasRegistrados += 1;
    if (producidas > 0) a.diasProd += 1;
    if (aprobadas !== null && aprobadas > 0) a.diasApr += 1;
    if (producidas > a.mejor) {
      a.mejor = producidas;
      a.mejorFecha = f.fecha;
    }
  }

  return [...porSemana.values()].map((a) => ({
    semana: a.semana,
    fecha_inicio: a.desde,
    fecha_fin: a.hasta,
    nombre: a.nombre,
    horas_producidas: r2(a.producidas),
    horas_aprobadas: r2(a.aprobadas),
    // Se resta SOBRE EL TOTAL y se piso en 0 (ver nota de la cabecera).
    horas_en_espera_qc: r2(Math.max(0, a.producidas - a.aprobadas)),
    dias_registrados: a.diasRegistrados,
    dias_con_produccion: a.diasProd,
    dias_con_aprobacion: a.diasApr,
    mejor_dia: r2(a.mejor),
    mejor_fecha: a.mejorFecha,
    nota_limites: NOTA_LIMITES,
  }));
}


/**
 * Calcula y guarda los snapshots semanales.
 *
 * El agregado se calcula en Node y no en SQL, a proposito: asi se puede probar
 * y verificar contra los totales del portal sin depender del SQL Editor. La
 * funcion podio_calcular_semanal() sigue existiendo para quien prefiera correrla
 * ahi, pero el camino de Node es el que usa el job horario.
 *
 * Es idempotente: siempre recalcula desde daily_podio y pisa el snapshot.
 *
 * @param {number} [cuantasSemanas] cuantas semanas atras recalcular (0 = todas)
 */
async function calcularSemanal(cuantasSemanas = 0) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Faltan SUPABASE_URL / SUPABASE_KEY en el entorno.');
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

  const diario = await leerDiario(supabase);
  if (diario.length === 0) throw new Error('daily_podio no tiene filas.');

  let agregados = agregarPorSemana(diario);

  // Con --semanas N se acota a las N ultimas. Sin argumento, todas.
  if (cuantasSemanas > 0) {
    const pedidas = new Set(ultimasSemanas(cuantasSemanas).map((s) => s.semana));
    agregados = agregados.filter((a) => pedidas.has(a.semana));
    if (agregados.length === 0) throw new Error('Ninguna de las semanas pedidas tiene datos.');
  }

  let escritas = 0;
  for (let i = 0; i < agregados.length; i += LOTE) {
    const lote = agregados.slice(i, i + LOTE);
    const { error } = await supabase.from(TABLA).upsert(lote, { onConflict: 'semana,nombre' });
    if (error) throw new Error(`Error guardando en ${TABLA}: ${error.message}`);
    escritas += lote.length;
  }

  // Resumen por semana para el reporte.
  const porSemana = new Map();
  for (const a of agregados) {
    if (!porSemana.has(a.semana)) {
      porSemana.set(a.semana, {
        semana: a.semana,
        desde: a.fecha_inicio,
        hasta: a.fecha_fin,
        agentes: 0,
        producidas: 0,
        aprobadas: 0,
        pendientes: 0,
      });
    }
    const s = porSemana.get(a.semana);
    s.agentes++;
    s.producidas += a.horas_producidas;
    s.aprobadas += a.horas_aprobadas;
    s.pendientes += a.horas_en_espera_qc;
  }
  const resumen = [...porSemana.values()].sort((a, b) => a.semana.localeCompare(b.semana));

  return { ok: true, escritas, semanas: resumen };
}

// --- Lectura -----------------------------------------------------------------

/** Lee el resumen semanal para mostrarlo. */
async function leerResumen(semanasPedidas = 0) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Faltan SUPABASE_URL / SUPABASE_KEY en el entorno.');
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

  let q = supabase
    .from('podio_semanal_resumen')
    .select('*')
    .order('semana', { ascending: false });
  if (semanasPedidas > 0) q = q.limit(semanasPedidas);

  const { data, error } = await q;
  if (error) throw new Error(`No se pudo leer el resumen: ${error.message}`);
  return data || [];
}

/** Detalle por agente de una semana concreta. */
async function leerAgentes(semana, limite = 200) {
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
  const { data, error } = await supabase
    .from('podio_semanal')
    .select('nombre,horas_producidas,horas_aprobadas,horas_en_espera_qc,dias_con_produccion,mejor_dia')
    .eq('semana', semana)
    .order('horas_en_espera_qc', { ascending: false })
    .limit(limite);
  if (error) throw new Error(`No se pudo leer la semana ${semana}: ${error.message}`);
  return data || [];
}

// --- Presentacion ------------------------------------------------------------

/** Formatea "12,3" con coma decimal, como lo muestra el portal. */
function n1(x) {
  return Number(x || 0).toFixed(1).replace('.', ',');
}

function imprimirResumen(resumen) {
  if (resumen.length === 0) {
    console.log('Sin semanas calculadas todavia.');
    return;
  }
  console.log('\n=== Resumen semanal (domingo 20:01 -> domingo 20:00 VZ) ===');
  console.log('semana       desde        hasta        agentes  producidas  aprobadas  en_espera_qc');
  for (const r of resumen) {
    console.log(
      `${r.semana}   ${r.fecha_inicio}   ${r.fecha_fin}   ` +
        `${String(r.agentes).padStart(7)}  ${n1(r.horas_producidas).padStart(10)}  ` +
        `${n1(r.horas_aprobadas).padStart(9)}  ${n1(r.horas_en_espera_qc).padStart(11)}`
    );
  }
}

function imprimirAgentes(semana, agentes) {
  console.log(`\n=== Semana ${semana} — agentes con pendiente de QC ===`);
  if (agentes.length === 0) {
    console.log('(sin datos)');
    return;
  }
  console.log('nombre                                        producido  aprobado  en_espera_qc  dias');
  for (const a of agentes) {
    if (Number(a.horas_en_espera_qc) <= 0) break;
    console.log(
      `${a.nombre.slice(0, 44).padEnd(44)}  ${n1(a.horas_producidas).padStart(9)}  ` +
        `${n1(a.horas_aprobadas).padStart(8)}  ${n1(a.horas_en_espera_qc).padStart(11)}  ` +
        `${String(a.dias_con_produccion).padStart(4)}`
    );
  }
}

if (require.main === module) {
  (async () => {
    const i = process.argv.indexOf('--semanas');
    const cuantas = i >= 0 ? Number(process.argv[i + 1]) : 0;
    const soloLeer = process.argv.includes('--solo-leer');

    if (!soloLeer) {
      console.log(
        cuantas > 0
          ? `> Calculando las ultimas ${cuantas} semana(s)...`
          : '> Calculando todas las semanas con datos...'
      );
      const r = await calcularSemanal(cuantas);
      console.log(`Semanas procesadas: ${r.semanas.length} | filas escritas: ${r.escritas}`);
      for (const s of r.semanas) {
        console.log(
          `  ${s.semana} (${s.desde} -> ${s.hasta}): ${s.agentes} agentes | ` +
            `producidas ${n1(s.producidas)} | aprobadas ${n1(s.aprobadas)} | ` +
            `en espera QC ${n1(s.pendientes)}`
        );
      }
    }

    const resumen = await leerResumen(6);
    imprimirResumen(resumen);
    if (resumen.length) imprimirAgentes(resumen[0].semana, await leerAgentes(resumen[0].semana));
  })().catch((e) => {
    console.error('ERROR:', e.message);
    process.exit(1);
  });
}

module.exports = { calcularSemanal, leerResumen, leerAgentes, agregarPorSemana, leerDiario };
