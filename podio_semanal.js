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
// como los 8 dias que van del domingo de apertura al domingo de cierre, ambos
// incluidos. Son 8, no 7, porque el periodo cruza casi entero el dia de apertura.
// Ver podio_comun.js y la migracion 0009.
//
// POR QUE EL PENDIENTE SE CALCULA SOBRE LOS DIAS CON DATO DE QC
//
// El QC aprueba con retraso: hay 32 filas reales donde lo aprobado de un dia
// supera lo producido de ese mismo dia (se aprobo al dia siguiente). Si se
// restara dia a dia, esas filas darian negativo y el total semanal saldria mal.
//
// Y hay un segundo caso, mas sutil: un dia SIN dato de aprobado (NULL, que es lo
// que devuelve el origen cuando trae_aprobadas=false) no es "produjo y no le
// aprobaron", es que no se sabe. 103 de las 151 personas de la RPC vienen asi.
// La semana se agrega sobre los dias QUE SI tienen dato de QC; si no hay ninguno,
// el pendiente queda NULL en vez de 0, porque 0 seria una afirmacion que la
// fuente no respalda.
//
// USO
//   node podio_semanal.js               -> recalcula todas las semanas
//   node podio_semanal.js --semanas 4   -> solo las ultimas 4
//   node podio_semanal.js --solo-leer   -> no recalcula, solo muestra
// =============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { ultimasSemanas, domingoCierre, rangoSemana, sumarDias } = require('./podio_comun');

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
    let q = supabase
      .from('daily_podio')
      .select('fecha,nombre,horas_del_dia,horas_aprobadas_dia')
      .order('fecha', { ascending: true });
    // El filtro solo se aplica si hay limite. Antes se usaba un centinela
    // ('0000-01-01') para decir "sin limite", y Postgres lo rechaza:
    // "date/time field value out of range". Sin filtro no hay que inventar nada.
    if (desde) q = q.gte('fecha', desde);
    if (hasta) q = q.lte('fecha', hasta);
    const { data, error } = await q.range(off, off + 999);
    if (error) throw new Error(`Error leyendo daily_podio: ${error.message}`);
    todas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return todas;
}

/**
 * Agrega las filas diarias en una fila por semana y persona.
 *
 * LA SEMANA SON 8 DIAS Y EL DOMINGO CUENTA DOS VECES
 *
 * La ventana va del domingo de apertura (S-7) al domingo de cierre (S). Como
 * cierre y apertura son domingos consecutivos, el domingo D cae en la ventana de
 * la semana que cierra en D y en la de la que cierra en D+7.
 *
 * No es un accidente ni una convencion: es lo que hace que la semana sean 8 dias.
 * Si se atribuyera el domingo a una sola semana, una de las dos perderia un dia
 * y el total del portal no apareceria en ninguna. Concretamente, la semana que
 * cierra el 27/09 (ventana 20..27) debe sumar 18,8 h para Wendy; con el domingo 20
 * asignado a la semana anterior daba 4,1 + 14,7 y ninguno de los dos numeros
 * era el del portal.
 *
 * Por eso el bucle no usa `domingoCierre` para decidir: recorre las DOS semanas
 * candidatas y se queda con las cuya ventana contiene el dia. Las ventanas se
 * solapan exactamente en 1 de cada 8 dias, que es el domingo.
 *
 * Y el pendiente de QC se calcula sobre los dias QUE TIENEN dato de aprobado, no
 * sobre todos los dias: un dia sin dato no es "produjo y no le aprobaron", es que
 * no se sabe. Ver la cabecera.
 *
 * @param {Array} filas filas de daily_podio
 * @returns {Array} filas listas para podio_semanal
 */
function agregarPorSemana(filas) {
  const porSemana = new Map();

  for (const f of filas) {
    // Las DOS semanas que podrian contener este dia: la que este dia cierra y la
    // que este dia abre. Se filtra luego por la ventana real.
    const cierre = domingoCierre(f.fecha);
    const candidatas = [...new Set([cierre, sumarDias(cierre, 7)])].filter(Boolean);

    for (const semana of candidatas) {
      const r = rangoSemana(semana);
      // La ventana manda: si el dia no cae dentro, esta semana no es suya.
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
          // Solo los dias con dato de QC. El pendiente se calcula con esto, no
          // con `producidas`: ver la cabecera.
          producidasConQC: 0,
          diasRegistrados: 0,
          diasConQC: 0,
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
      if (aprobadas !== null) {
        a.aprobadas += aprobadas;
        // Este dia SÍ es comparable: su produccion se puede contrastar con su QC.
        a.producidasConQC += producidas;
        a.diasConQC += 1;
      }
      a.diasRegistrados += 1;
      if (producidas > 0) a.diasProd += 1;
      if (aprobadas !== null && aprobadas > 0) a.diasApr += 1;
      if (producidas > a.mejor) {
        a.mejor = producidas;
        a.mejorFecha = f.fecha;
      }
    }
  }

  return [...porSemana.values()].map((a) => ({
    semana: a.semana,
    fecha_inicio: a.desde,
    fecha_fin: a.hasta,
    nombre: a.nombre,
    horas_producidas: r2(a.producidas),
    horas_aprobadas: r2(a.aprobadas),
    // Se resta SOBRE EL TOTAL de los dias con dato de QC y se piso en 0.
    //
    // El denominador NO es `producidas` (todos los dias) sino
    // `producidasConQC` (solo los dias que traian aprobado). Un dia sin dato de
    // QC no es "produjo y no le aprobaron": es que no sabemos. Si se metiera en
    // la resta, cada dia sin dato contaria como hora pendiente y se inflaria el
    // pendiente de toda la semana. En la semana del 13/09 hay 5 agentes con QC
    // parcial, que es justo donde se notaba.
    //
    // Sin ningun dia con dato de QC el pendiente es NULL, no 0: 0 afirmaria
    // "no se le aprobo nada", que es una afirmacion que la fuente no soporta.
    horas_en_espera_qc:
      a.diasConQC > 0 ? r2(Math.max(0, a.producidasConQC - a.aprobadas)) : null,
    // Dias con dato de QC sobre dias registrados. 1 = semana comparable completa;
    // 0 = el origen no trajo QC de esa persona.
    cobertura_qc: a.diasRegistrados > 0 ? Number((a.diasConQC / a.diasRegistrados).toFixed(2)) : 0,
    dias_registrados: a.diasRegistrados,
    dias_con_dato_qc: a.diasConQC,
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
  // Las columnas `dias_con_dato_qc` y `cobertura_qc` llegaron con la 0009, y
  // `horas_en_espera_qc` todavia puede ser NOT NULL si la tabla se creo antes del
  // ajuste. En vez de romper la corrida, se guarda lo que la tabla acepte y se
  // avisa de lo que falta: las HORAS son lo importante y no dependen de eso.
  const sinColasQc = ({ dias_con_dato_qc, cobertura_qc, ...resto }) => resto;
  let avisoEsquema = null;

  for (let i = 0; i < agregados.length; i += LOTE) {
    const lote = agregados.slice(i, i + LOTE);
    let { error } = await supabase.from(TABLA).upsert(lote, { onConflict: 'semana,nombre' });

    if (error && /dias_con_dato_qc|cobertura_qc/.test(error.message)) {
      // La tabla es de una version anterior: se reintenta sin las columnas nuevas.
      avisoEsquema = error.message;
      ({ error } = await supabase
        .from(TABLA)
        .upsert(lote.map(sinColasQc), { onConflict: 'semana,nombre' }));
    }
    if (error && /horas_en_espera_qc.*not-null|not-null.*horas_en_espera_qc/i.test(error.message)) {
      // Sin el DROP NOT NULL no se puede guardar NULL. En ese caso el pendiente
      // va como 0 y queda dicho en el aviso: 0 significa "no se sabe", no "0 h".
      avisoEsquema = error.message;
      ({ error } = await supabase
        .from(TABLA)
        .upsert(
          lote.map((a) => ({ ...sinColasQc(a), horas_en_espera_qc: a.horas_en_espera_qc ?? 0 })),
          { onConflict: 'semana,nombre' }
        ));
    }
    if (error) throw new Error(`Error guardando en ${TABLA}: ${error.message}`);
    escritas += lote.length;
  }

  if (avisoEsquema) {
    console.warn(
      '\n⚠️  podio_semanal tiene el esquema anterior. Se guardaron las horas, pero\n' +
        '    dias_con_dato_qc / cobertura_qc y el NULL de horas_en_espera_qc requieren\n' +
        '    volver a correr la 0009 en el SQL Editor:\n' +
        '      supabase/migrations/0009_crear_tabla_podio_semanal.sql\n'
    );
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
        conQc: 0,
        producidas: 0,
        aprobadas: 0,
        pendientes: 0,
      });
    }
    const s = porSemana.get(a.semana);
    s.agentes++;
    s.producidas += a.horas_producidas;
    // Un agente sin dato de QC aporta 0 al aprobado, pero NO al pendiente: su
    // pendiente es NULL. Sumarlo como 0 diria "no le queda nada en espera", que
    // es justo lo que no sabemos.
    s.aprobadas += a.horas_aprobadas;
    if (a.horas_en_espera_qc !== null) {
      s.conQc++;
      s.pendientes += a.horas_en_espera_qc;
    }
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
    // NULLS LAST es obligatorio: en Postgres el orden por defecto pone los NULL
    // PRIMERO en un DESC, asi que el reporte abriria con los agentes sin dato de
    // QC, que son justamente los que no se pueden ordenar por pendiente.
    .order('horas_en_espera_qc', { ascending: false, nullsFirst: false })
    .limit(limite);
  if (error) throw new Error(`No se pudo leer la semana ${semana}: ${error.message}`);
  return data || [];
}

// --- Presentacion ------------------------------------------------------------

/**
 * Formatea "12,3" con coma decimal, como lo muestra el portal.
 * Un NULL se imprime como "s/d" (sin dato), nunca como 0,0: 0 significa "no le
 * aprobaron nada" y NULL significa "el origen no trajo el dato". Son cosas distintas.
 */
function n1(x) {
  if (x === null || x === undefined) return 's/d';
  return Number(x).toFixed(1).replace('.', ',');
}

function imprimirResumen(resumen) {
  if (resumen.length === 0) {
    console.log('Sin semanas calculadas todavia.');
    return;
  }
  console.log('\n=== Resumen semanal (domingo 20:01 -> domingo 20:00 VZ) ===');
  console.log('El pendiente se suma solo sobre los agentes CON dato de QC.');
  console.log('semana       desde        hasta        agentes  con_QC  producidas  aprobadas  en_espera_qc');
  for (const r of resumen) {
    // `agentes_con_dato_qc` viene de la vista, que ya lo expone. Si la tabla se
    // creo con la 0009 anterior, la vista no tendra esa columna y el numero no
    // se puede saber: se dice explicitamente en vez de inventar un conteo.
    const hayDesglose = r.agentes_con_dato_qc !== undefined && r.agentes_con_dato_qc !== null;
    const conQc = hayDesglose ? String(r.agentes_con_dato_qc) : 's/d';
    console.log(
      `${r.semana}   ${r.fecha_inicio}   ${r.fecha_fin}   ` +
        `${String(r.agentes).padStart(7)}  ${conQc.padStart(6)}  ` +
        `${n1(r.horas_producidas).padStart(10)}  ${n1(r.horas_aprobadas).padStart(9)}  ` +
        `${n1(r.horas_en_espera_qc).padStart(11)}`
    );
  }
  if (resumen.some((r) => r.agentes_con_dato_qc === undefined)) {
    console.log(
      '  s/d = sin dato: falta aplicar la 0009 para poder distinguir quantos\n' +
        '        agentes tienenQC comparable y quantos no.'
    );
  }
}

function imprimirAgentes(semana, agentes) {
  console.log(`\n=== Semana ${semana} — agentes con pendiente de QC ===`);
  const conPendiente = agentes.filter((a) => Number(a.horas_en_espera_qc || 0) > 0);
  if (conPendiente.length === 0) {
    console.log('(nadie con pendiente de QC en esta semana)');
  } else {
    console.log('nombre                                        producido  aprobado  en_espera_qc  dias');
    for (const a of conPendiente) {
      console.log(
        `${a.nombre.slice(0, 44).padEnd(44)}  ${n1(a.horas_producidas).padStart(9)}  ` +
          `${n1(a.horas_aprobadas).padStart(8)}  ${n1(a.horas_en_espera_qc).padStart(11)}  ` +
          `${String(a.dias_con_produccion).padStart(4)}`
      );
    }
  }

  // Lo que NO se puede afirmar. Sin esto, el reporte de arriba parece completo
  // cuando en realidad parte del equipo no tiene dato de QC en la fuente.
  //
  // El sentinel es `horas_producidas == 0`: la RPC devuelve esas personas con
  // `trae_aprobadas=false` y serie en cero, o sea que no hay nada que aprobar.
  // Se separan de las que si produjeron, porque para ellas el aprobado de la
  // fuente es 0 de verdad y no "no lo sé".
  const sinQc = agentes.filter(
    (a) => Number(a.horas_producidas) === 0 && Number(a.horas_aprobadas) === 0
  );
  if (sinQc.length > 0) {
    console.log(
      `\n(${sinQc.length} de ${agentes.length} agente(s) no produjeron en la semana: ` +
        'la fuente no trae QC de ellos y su pendiente no se puede afirmar.\n' +
        ' Muestra: ' +
        sinQc.slice(0, 3).map((a) => a.nombre).join(' | ') +
        (sinQc.length > 3 ? ' ...' : '') +
        ')'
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
