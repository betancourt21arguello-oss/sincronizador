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
const { ultimasSemanas } = require('./podio_comun');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';

/**
 * Calcula los snapshots semanales.
 *
 * El calculo vive en SQL (podio_calcular_semanal) para que se pueda repetir
 * desde cualquier lado —incluido el SQL Editor— sin depender de Node. Aqui solo
 * se le pasa el rango de semanas y se reporta el resultado.
 *
 * @param {number} [cuantasSemanas] cuantas semanas atras recalcular (0 = todas)
 * @returns {Promise<{ok: boolean, semanas: Array}>}
 */
async function calcularSemanal(cuantasSemanas = 0) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Faltan SUPABASE_URL / SUPABASE_KEY en el entorno.');
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

  // Sin argumento se recalcula TODO el historico: la funcion ya se encarga de
  // tomar las semanas que existan en daily_podio.
  const semanas = cuantasSemanas > 0
    ? ultimasSemanas(cuantasSemanas).map((s) => s.semana)
    : null;

  const { data, error } = await supabase.rpc('podio_calcular_semanal', { p_semanas: semanas });
  if (error) {
    throw new Error(
      `No se pudo ejecutar podio_calcular_semanal: ${error.message}. ` +
        'Aplica primero la migracion 0009_crear_tabla_podio_semanal.sql.'
    );
  }
  return { ok: true, semanas: data || [] };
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
      console.log(`Semanas procesadas: ${r.semanas.length}`);
      for (const s of r.semanas) {
        console.log(
          `  ${s.semana_procesada}: ${s.agentes} agentes | ` +
            `aprobadas ${n1(s.horas_aprobadas)} | en espera QC ${n1(s.horas_en_espera_qc)}`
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

module.exports = { calcularSemanal, leerResumen, leerAgentes };
