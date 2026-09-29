// =============================================================================
// generar_docs.js — produce la documentacion de tablas y el analisis top 10
// =============================================================================
//   node generar_docs.js
//
// Genera dos .txt en la raiz del proyecto:
//   TABLAS_SUPABASE.txt   -> que tablas usa el scraper y para que sirve cada una
//   TOP10_SEMANA.txt      -> quien mas horas registro en la ventana 20 -> 27
//
// El esquema se lee del proyecto REAL (endpoint OpenAPI de PostgREST) en vez de
// escribirse a mano: asi el .txt no puede quedar viejo sin que se note.
// =============================================================================
require('dotenv').config();
const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');
const { rangoSemana } = require('./podio_comun');

const SEMANA = '2026-09-27';
const { desde: DESDE, hasta: HASTA } = rangoSemana(SEMANA);

// --- Tablas que participan en el flujo del podio ---------------------------
const TABLAS = [
  {
    nombre: 'daily_podio',
    tipo: 'TABLA',
    rol: 'ORIGEN DE TODO. La escribe el scraper, una fila por persona y dia.',
    para_que:
      'Guarda el detalle diario de produccion del "Ranking de su gente". Es lo unico ' +
      'que se scrapea; todas las demas tablas se derivan de esta.',
    escribe: 'podio_scraper.js (cada hora)',
    lee: 'podio_semanal.js, verificar_podio.js, reparar_podio.js, las vistas',
  },
  {
    nombre: 'podio_semanal',
    tipo: 'TABLA',
    rol: 'SNAPSHOT SEMANAL. La escribe el rollup, una fila por persona y semana.',
    para_que:
      'Responde la pregunta de negocio: "en la semana del domingo 20:01 al domingo ' +
      '20:00, cuantas horas llevo, cuantas aprobadas y cuantas en espera de QC".',
    escribe: 'podio_semanal.js (diario y al cierre del domingo)',
    lee: 'podio_semanal.js (reportes), la vista podio_semanal_resumen',
  },
  {
    nombre: 'equipo_empowerlink',
    tipo: 'TABLA',
    rol: 'MAESTRO DE PERSONAS. La escribe index.js y la completa snapshot.js.',
    para_que:
      'Una fila por miembro: supervisor asignado, horas aprobadas/no aprobadas, el ' +
      'texto de lo que le falta y (desde la migracion 0011) el correo institucional, ' +
      'el id real del participante y el estado de buzon/head mount.',
    escribe: 'index.js (scrap hourly), snapshot.js',
    lee: 'asignar_supervisores.js, snapshot.js',
  },
  {
    nombre: 'equipo_snapshot',
    tipo: 'TABLA',
    rol: 'HISTORICO DIARIO de equipo_empowerlink. La escribe snapshot.js.',
    para_que:
      'Guarda como estaba el equipo en cada fecha, para comparar un dia con otro y ' +
      'no solo contra el estado actual.',
    escribe: 'snapshot.js',
    lee: 'reportes; el scraper del podio no la toca',
  },
  {
    nombre: 'ranking_snapshots',
    tipo: 'TABLA',
    rol: 'POSICION DE RECLUTADORES. No participa del podio.',
    para_que: 'Ranking de recruiters por periodo (position / score).',
    escribe: 'otro flujo',
    lee: 'otro flujo',
  },
  {
    nombre: 'podio_semanal_resumen',
    tipo: 'VISTA',
    rol: 'Una fila por semana, para el reporte. Se lee, no se escribe.',
    para_que:
      'Suma podio_semanal por semana: agentes, producidas, aprobadas y pendientes, ' +
      'mas cuantos agentes tienen dato de QC y cuantos no.',
    escribe: '-',
    lee: 'podio_semanal.js (imprimirResumen)',
  },
  {
    nombre: 'podio_hoy',
    tipo: 'VISTA',
    rol: 'El podio del ultimo dia, con metricas ya calculadas.',
    para_que: 'Consulta rapida del estado de hoy sin recalcular nada.',
    escribe: '-',
    lee: 'reportes y panel',
  },
  {
    nombre: 'podio_resumen_personas',
    tipo: 'VISTA',
    rol: 'Una fila por persona, con totales historicos.',
    para_que: 'Horas totales, promedio, mejor dia y dias en cero de cada quien.',
    escribe: '-',
    lee: 'reportes y panel',
  },
  {
    nombre: 'podio_evolucion_diaria',
    tipo: 'VISTA',
    rol: 'Una fila por dia, con el agregado del equipo.',
    para_que:
      'Mediana, maximo y cuantas personas produjeron cada dia. Es la base de las ' +
      'comparaciones "por encima / por debajo del resto".',
    escribe: '-',
    lee: 'reportes y panel',
  },
  {
    nombre: 'v_daily_podio',
    tipo: 'VISTA',
    rol: 'daily_podio + ventanas moviles de 14 dias ya calculadas.',
    para_que:
      'Replica en SQL lo que hacia el scraper viejo: suma y promedio de los 14 dias ' +
      'terminados en cada fecha, mas el QC efectivo a la fecha.',
    escribe: '-',
    lee: 'reportes y panel',
  },
];

/** Descripcion de cada columna, para el bloque de estructura. */
const NOTAS = {
  'daily_podio': {
    fecha: 'Dia al que pertenece la fila (YYYY-MM-DD).',
    nombre: 'Persona. Ya normalizada: sin el "6." de posicion.',
    horas_del_dia: 'HORAS REALES de ese dia. Es el numero que multiplica el grafico del portal.',
    horas_por_dia: 'PROMEDIO DEL PERIODO del portal, no diario. No usar para sumar.',
    frente_al_resto: 'RATIO DEL PERIODO del portal, no diario. No usar para comparar por dia.',
    clasificacion: 'Etiqueta del portal (ej: "Bajo el resto").',
    periodo_dias: 'Cuantos dias abarca el periodo historico del portal (2 a 26).',
    periodo_total_horas: 'Total del periodo del portal.',
    total_14d: 'Total de la ventana de 14 dias que termina en esta fecha.',
    mejor_dia_14d: 'Su mejor dia dentro de esa ventana de 14 dias.',
    suma_ventana_14d: 'Suma de las 14 posiciones de la serie (calculada aqui).',
    promedio_ventana_14d: 'Esa misma suma dividida entre 14.',
    dias_con_produccion: 'Cuantos de esos 14 dias produjo algo.',
    mediana_equipo_dia: 'Mediana de TODO el equipo ese dia. Suele ser 0.',
    ratio_vs_mediana_dia: 'Sus horas / esa mediana. NULL si la mediana es 0.',
    delta_vs_mediana_dia: 'Diferencia en horas contra la mediana.',
    rank_dia: 'Posicion ese dia; 1 = mas horas. Los empates comparten posicion.',
    total_equipo_dia: 'Suma de horas de todo el equipo ese dia.',
    mediana_activa_dia: 'Mediana solo entre quienes SI produjeron. Es la referencia util.',
    ratio_vs_mediana_activa_dia: 'Sus horas / la mediana activa. 0 = no produjo.',
    personas_activas_dia: 'Cuantas personas produjeron ese dia.',
    en_espera_qc: 'produccion menos aprobado DEL DIA, con piso en 0. Valor diario, no de negocio.',
    horas_aprobadas_dia: 'Horas APROBADAS del dia. NULL = la fuente NO trae el dato de esa persona.',
    es_provisional: 'true si el dia aun no consolidaba (normalmente el dia en curso).',
    fuente: 'De donde salio la fila.',
    fuente_verif: 'Cuándo se escribio desde la RPC del portal. NULL = solo scraper viejo.',
    capturado_at: 'Momento en que se leyo del portal.',
  },
  'podio_semanal': {
    semana: 'DOMINGO DE CIERRE de la semana.',
    nombre: 'Persona.',
    fecha_inicio: 'Primer dia de la ventana (domingo de apertura).',
    fecha_fin: 'Ultimo dia de la ventana (domingo de cierre).',
    horas_producidas: 'Suma de las horas del dia en la ventana. El total de la semana.',
    horas_aprobadas: 'Suma de lo aprobado en los dias CON dato de QC.',
    horas_en_espera_qc: 'produccion de los dias con QC menos lo aprobado, con piso en 0. NULL = sin dato de QC.',
    dias_registrados: 'Filas que caiaron en la ventana.',
    dias_con_produccion: 'Cuantos de esos dias produjo mas de 0 horas.',
    dias_con_aprobacion: 'Cuantos dias tienen aprobado mayor que 0.',
    mejor_dia: 'Su mejor dia dentro de la semana.',
    mejor_fecha: 'Que dia fue ese.',
    calculado_at: 'Cuándo se calculo este snapshot.',
    nota_limites: 'Criterio de limites usado, para auditar una fila vieja.',
  },
};

const n = (x, d = 2) =>
  x === null || x === undefined ? 's/d' : Number(x).toFixed(d).replace('.', ',');

/** Parte un texto largo en lineas de ancho fijo, para el .txt. */
function envolver(txt, ancho = 72, sangria = '    ') {
  const out = [];
  for (const parrafo of txt.split('\n')) {
    const linea = parrafo.trim();
    if (!linea) { out.push(''); continue; }
    let actual = '';
    for (const palabra of linea.split(/\s+/)) {
      if (!actual.length) actual = palabra;
      else if (actual.length + 1 + palabra.length <= ancho) actual += ' ' + palabra;
      else { out.push(sangria + actual); actual = palabra; }
    }
    if (actual) out.push(sangria + actual);
  }
  return out;
}

async function esquemaReal() {
  const r = await fetch(process.env.SUPABASE_URL + '/rest/v1/', {
    headers: {
      apikey: process.env.SUPABASE_KEY,
      Authorization: 'Bearer ' + process.env.SUPABASE_KEY,
    },
  });
  if (!r.ok) throw new Error('No se pudo leer el esquema: HTTP ' + r.status);
  const spec = await r.json();
  const out = {};
  for (const [t, def] of Object.entries(spec.definitions || {})) {
    out[t] = Object.entries(def.properties || {}).map(([col, d]) => ({
      col,
      tipo: d.format || d.type || '?',
      // La descripcion de PostgREST trae el COMMENT de la columna y luego las
      // marcas de clave: "Note:\nThis is a Primary Key.<pk/>". Se corta en el
      // primer salto de linea, con lo que el "Note:" desaparece, y despues se
      // limpian los tags <pk/> y <fk .../> que quedan pegados al texto.
      desc: (d.description || '')
        .split('\n')[0]
        .replace(/<[^>]*>/g, '')
        .replace(/^Note:\s*/, '')
        .trim(),
      pk: /<pk\/>/.test(d.description || ''),
    }));
  }
  return out;
}

async function contar(sb, t) {
  const r = await sb.from(t).select('*', { count: 'exact', head: true });
  if (r.error) return 'n/d';
  return String(r.count);
}

/** Archivo 1: TABLAS_SUPABASE.txt */
async function escribirTablas(sb, esquema) {
  const L = [];
  const linea = '='.repeat(78);
  const linea2 = '-'.repeat(78);

  L.push(linea);
  L.push('TABLAS DE SUPABASE DEL SCRAPER DEL PODIO');
  L.push(linea);
  L.push('');
  L.push('Que es cada tabla, para que sirve y que estructura tiene.');
  L.push('Generado el ' + new Date().toISOString().slice(0, 10) + ' leyendo el esquema real');
  L.push('del proyecto (endpoint OpenAPI de PostgREST), no a mano.');
  L.push('');
  L.push(linea2);
  L.push('RESUMEN RAPIDO');
  L.push(linea2);
  L.push('');
  L.push('  daily_podio ............ lo unico que se scrapea. Todo lo demas se deriva.');
  L.push('  podio_semanal ......... la foto por semana (lo que se consulta).');
  L.push('  podio_semanal_resumen . una fila por semana, para el reporte.');
  L.push('  podio_hoy, podio_resumen_personas, podio_evolucion_diaria y');
  L.push('  v_daily_podio .......... vistas de lectura, no se escriben.');
  L.push('');
  L.push('  equipo_empowerlink, equipo_snapshot y ranking_snapshots pertenecen a');
  L.push('  OTROS flujos (supervisores y recruiters). El scraper del podio no las toca.');
  L.push('');
  L.push('  En la estructura de cada tabla, (PK) marca las columnas que forman la');
  L.push('  clave primaria. Las descripciones en blanco son columnas sin comentario.');
  L.push('');

  for (const t of TABLAS) {
    const cols = esquema[t.nombre];
    L.push(linea);
    L.push(`${t.tipo}  ${t.nombre}    [${await contar(sb, t.nombre)} filas]`);
    L.push(linea);
    L.push('');
    L.push('  PARA QUE SIRVE');
    L.push(...envolver(t.para_que));
    L.push('');
    L.push('  ROL EN EL FLUJO   ' + t.rol);
    L.push('  LA ESCRIBE        ' + t.escribe);
    L.push('  LA LEEN           ' + t.lee);
    L.push('');
    if (cols) {
      L.push('  ESTRUCTURA');
      const ancho = Math.max(...cols.map((c) => c.col.length));
      // El tipo mas largo es "timestamp with time zone" (25). Se deja margen
      // para que la descripcion no arranque pegada a la columna anterior.
      const anchoTipo = Math.max(...cols.map((c) => String(c.tipo).length)) + 2;
      for (const c of cols) {
        const desc = (NOTAS[t.nombre] || {})[c.col] || c.desc || '';
        const pk = c.pk ? ' (PK)' : '';
        L.push(
          '    ' + c.col.padEnd(ancho) + '  ' +
          String(c.tipo).padEnd(anchoTipo) +
          (desc + pk)
        );
      }
      L.push('');
    } else {
      L.push('  (no aparece en el esquema publico del proyecto)');
      L.push('');
    }
  }

  L.push(linea);
  L.push('COMO SE RELACIONAN');
  L.push(linea);
  L.push('');
  L.push('  app.empowerlinkbpo.com');
  L.push('        |');
  L.push('        v');
  L.push('  RPC partner_ranking_de_mi_gente  (serie_horas[14] + serie_aprobadas[14])');
  L.push('        |');
  L.push('        v');
  L.push('  daily_podio      una fila por persona y dia  <-- LO UNICO QUE SE SCRAPEA');
  L.push('        |');
  L.push('        +--> vistas de lectura: podio_hoy, podio_resumen_personas,');
  L.push('        |                        podio_evolucion_diaria, v_daily_podio');
  L.push('        |');
  L.push('        v');
  L.push('  podio_semanal    una fila por persona y semana');
  L.push('        |');
  L.push('        +--> podio_semanal_resumen   una fila por semana');
  L.push('');
  L.push(linea2);
  L.push('LA SEMANA: POR QUE SON 8 DIAS Y NO 7');
  L.push(linea2);
  L.push('');
  L.push('  La semana va del domingo 20:01 al domingo 20:00 hora de Venezuela,');
  L.push('  o sea 168 horas. Como el origen solo tiene dias de calendario, la');
  L.push('  ventana se materializa como 8 DIAS: del domingo de apertura al domingo');
  L.push('  de cierre, ambos incluidos.');
  L.push('');
  L.push('  Un domingo es a la vez CIERRE de una semana y APERTURA de la siguiente,');
  L.push('  asi que cuenta en las dos. Por eso las ventanas de semanas consecutivas');
  L.push('  se solapan 1 dia de cada 8. Es lo que hace cuadrar los totales.');
  L.push('');
  L.push('  Comprobado contra lo que publica el portal:');
  L.push('    ventana dom 20 -> dom 27 (8 dias) : 5 de 5 personas coinciden');
  L.push('    ventana lun 21 -> dom 27 (7 dias) : 1 de 5 coincide');
  L.push('');
  L.push(linea);
  L.push('FIN');
  L.push(linea);

  fs.writeFileSync('TABLAS_SUPABASE.txt', L.join('\n'), 'utf8');
  console.log('OK -> TABLAS_SUPABASE.txt');
}


/** Archivo 2: TOP10_SEMANA.txt */
async function escribirTop10(sb) {
  const s = await sb
    .from('podio_semanal')
    .select('nombre,horas_producidas,horas_aprobadas,horas_en_espera_qc,dias_con_produccion,dias_registrados,mejor_dia,mejor_fecha')
    .eq('semana', SEMANA)
    .gt('horas_producidas', 0)
    .order('horas_producidas', { ascending: false })
    .limit(10);
  if (s.error) throw new Error(s.error.message);

  // Detalle diario de cada uno, para poder ver de donde sale el total.
  const detalle = {};
  for (const a of s.data) {
    const q = await sb
      .from('daily_podio')
      .select('fecha,horas_del_dia,horas_aprobadas_dia')
      .eq('nombre', a.nombre)
      .gte('fecha', DESDE)
      .lte('fecha', HASTA)
      .order('fecha');
    detalle[a.nombre] = q.data || [];
  }

  const tot = s.data.reduce((x, a) => x + Number(a.horas_producidas), 0);
  const totDia = {};
  for (const a of s.data) {
    for (const d of detalle[a.nombre]) {
      totDia[d.fecha] = (totDia[d.fecha] || 0) + Number(d.horas_del_dia || 0);
    }
  }
  const dias = Object.keys(totDia).sort();

  const P = [];
  const linea = '='.repeat(78);
  const linea2 = '-'.repeat(78);
  const dow = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];
  const nombreDia = (f) => dow[new Date(f + 'T00:00:00Z').getUTCDay()];

  P.push(linea);
  P.push(`TOP 10 - horas de la semana ${DESDE} -> ${HASTA}`);
  P.push(linea);
  P.push('');
  P.push('  Semana que cierra el domingo ' + SEMANA + '. Ventana de 8 dias:');
  P.push('  apertura ' + DESDE + ' 20:01  ->  cierre ' + HASTA + ' 20:00 (Venezuela).');
  P.push('');
  P.push('  Fuente: tabla podio_semanal, calculada desde daily_podio.');
  P.push('  Generado el ' + new Date().toISOString().slice(0, 10) + '.');
  P.push('');
  P.push(linea2);
  P.push('RESULTADO');
  P.push(linea2);
  P.push('');
  P.push('  #  nombre                                 producido  aprobado  pend_QC  dias');
  P.push('  ' + '-'.repeat(74));
  s.data.forEach((a, i) => {
    P.push(
      '  ' + String(i + 1).padStart(2) + '. ' +
      a.nombre.slice(0, 40).padEnd(40) +
      n(a.horas_producidas).padStart(9) +
      n(a.horas_aprobadas).padStart(10) +
      n(a.horas_en_espera_qc).padStart(9) +
      String(a.dias_con_produccion).padStart(6)
    );
  });
  P.push('  ' + '-'.repeat(74));
  P.push('     ' + 'SUMA DEL TOP 10'.padEnd(40) + n(tot).padStart(9) + '   producidas');
  P.push('');
  P.push('  dias = quantos dias de la ventana produjo mas de 0 horas.');
  P.push('  pend_QC = produccion menos aprobado. 0,00 = todo aprobado;');
  P.push('            "s/d" = la fuente no trae dato de QC de esa persona.');
  P.push('');

  P.push(linea2);
  P.push('DESGLOSE DIARIO (horas de cada dia de la ventana)');
  P.push(linea2);
  P.push('');
  P.push('  ' + 'persona'.padEnd(40) + dias.map((d) => d.slice(5).padStart(6)).join('') + '   total');
  P.push('  ' + '-'.repeat(74));
  for (const a of s.data) {
    const celdas = dias.map((d) => {
      const v = detalle[a.nombre].find((x) => x.fecha === d);
      return (v ? n(v.horas_del_dia, 1) : '-').padStart(6);
    });
    P.push('  ' + a.nombre.slice(0, 40).padEnd(40) + celdas.join('') + n(a.horas_producidas).padStart(9));
  }
  P.push('  ' + '-'.repeat(74));
  P.push(
    '  ' + 'TOTAL (estos 10)'.padEnd(40) +
    dias.map((d) => n(totDia[d], 1).padStart(6)).join('') + n(tot).padStart(9)
  );
  P.push('');
  P.push('  dias: ' + dias.map((d) => d.slice(5) + '=' + nombreDia(d)).join('  '));
  P.push('');

  P.push(linea2);
  P.push('COMO LEER ESTOS NUMEROS');
  P.push(linea2);
  P.push('');
  P.push('  · El portal redondea CADA dia a 1 decimal y LUEGO suma. Aqui se guarda');
  P.push('    el valor exacto a 2 decimales, asi que la suma puede diferir en 0,1-0,2');
  P.push('    de la que muestra el portal. El numero guardado es el mas preciso.');
  P.push('  · "aprobado" se suma solo sobre los dias que traen dato de QC. Un dia');
  P.push('    sin dato no es "produjo y no le aprobaron": es que no se sabe.');
  P.push('  · De las 151 personas que devuelve el portal, 103 vienen sin dato de QC');
  P.push('    (produjeron 0 horas esa semana). Para ellas el pendiente NO se puede');
  P.push('    afirmar, y por eso la columna puede salir como "s/d".');
  P.push('  · Esta ventana pisa con la del 13 al 20 en el dia 20: un domingo es');
  P.push('    cierre de una semana y apertura de la siguiente. Es lo que hace que la');
  P.push('    semana tenga 8 dias y no 7.');
  P.push('');
  P.push(linea);
  P.push('FIN');
  P.push(linea);

  fs.writeFileSync('TOP10_SEMANA.txt', P.join('\n'), 'utf8');
  console.log('OK -> TOP10_SEMANA.txt');
}

async function main() {
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
  const esquema = await esquemaReal();
  await escribirTablas(sb, esquema);
  await escribirTop10(sb);
}

main().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});

