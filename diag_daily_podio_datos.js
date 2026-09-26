// Validación de calidad de las métricas calculadas en daily_podio.
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const f2 = (n) => (n === null || n === undefined ? '  --  ' : String(n).padStart(6));

(async () => {
  console.log('🔎 VALIDACIÓN DE CALIDAD — daily_podio\n');

  // ---- 1. Cobertura real: contar NO-NULOS, no filas ----
  // OJO: .select(col, {count, head}) cuenta FILHAS, no valores no nulos.
  // Hay que traer los datos y filtrar en JS para medir la cobertura real.
  console.log('\n─── 1) Cobertura real de columnas (no nulos) ───');

  // Seleccionar solo las columnas que ya existen: asi la validacion sirve
  // tanto antes como despues de aplicar una migracion nueva.
  const CANDIDATAS = [
    'rank_dia', 'mediana_equipo_dia', 'total_equipo_dia', 'delta_vs_mediana_dia',
    'ratio_vs_mediana_dia', 'periodo_dias', 'nota_perfil',
    'mediana_activa_dia', 'ratio_vs_mediana_activa_dia', 'personas_activas_dia'
  ];
  const { data: sonda, error: eSonda } = await supabase.from('daily_podio').select('*').limit(1);
  if (eSonda) { console.log('  ERROR:', eSonda.message); return; }
  const existentes = Object.keys(sonda[0] || {});
  const aUsar = CANDIDATAS.filter(c => existentes.includes(c));
  const faltantes = CANDIDATAS.filter(c => !existentes.includes(c));
  if (faltantes.length) {
    console.log('  Columnas pendientes de migracion: ' + faltantes.join(', ') + '\n');
  }
  // PostgREST devuelve maximo 1000 filas por peticion: paginar para no
  // medir la cobertura sobre un subconjunto y obtener un falso "100%".
  const todo = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabase
      .from('daily_podio').select(aUsar.join(', ')).range(desde, desde + 999);
    todo.push(...data);
    if (data.length < 1000) break;
  }

  const total = todo.length;
  console.log(`📦 Total de filas analizadas: ${total}\n`);
  const noNulos = (c) => todo.filter(r => r[c] !== null && r[c] !== undefined).length;
  const linea = (c, nota) => {
    // Si la columna aún no existe en la BD se marca como pendiente, en vez
    // de romper toda la validación.
    if (!(c in todo[0])) {
      console.log(`  ${c.padEnd(30)}   PENDIENTE (aun no existe; aplica su migracion)`);
      return;
    }
    const v = noNulos(c);
    const pct = ((v / total) * 100).toFixed(1);
    console.log(`  ${c.padEnd(30)} ${String(v).padStart(4)}/${total}  ${pct.padStart(5)}%  ${nota}`);
  };
  linea('rank_dia', '');
  linea('mediana_equipo_dia', '(0 = mayoría del equipo sin producción)');
  linea('total_equipo_dia', '');
  linea('delta_vs_mediana_dia', '');
  linea('ratio_vs_mediana_dia', 'NULL cuando la mediana del día es 0');
  linea('mediana_activa_dia', 'referencia útil entre quienes produjeron');
  linea('ratio_vs_mediana_activa_dia', '');
  linea('personas_activas_dia', '');
  linea('periodo_dias', '');
  linea('nota_perfil', '');

  // ---- 2. Consistencia: ¿rank 1 = máximo de horas del día? ----
  console.log('\n─── 2) Consistencia del rank con las horas reales ───');
  const { data: dia } = await supabase
    .from('daily_podio')
    .select('nombre, horas_del_dia, rank_dia')
    .eq('fecha', '2026-09-25')
    .order('rank_dia', { ascending: true })
    .limit(6);
  console.log('  Top 6 del 2026-09-25:');
  (dia || []).forEach(r =>
    console.log(`    #${String(r.rank_dia).padStart(2)}  ${f2(r.horas_del_dia)} h  ${r.nombre.slice(0, 34)}`));

  const { data: todos } = await supabase
    .from('daily_podio').select('horas_del_dia, rank_dia').eq('fecha', '2026-09-25');
  if (todos && todos.length) {
    const maxH = Math.max(...todos.map(r => Number(r.horas_del_dia)));
    const minH = Math.min(...todos.map(r => Number(r.horas_del_dia)));
    const rankDelMax = todos.find(r => Number(r.horas_del_dia) === maxH)?.rank_dia;
    const ranks = todos.map(r => r.rank_dia);
    const minRank = Math.min(...ranks), maxRank = Math.max(...ranks);
    console.log(`\n  Maximo del dia: ${maxH} h -> rank ${rankDelMax} ${rankDelMax === 1 ? 'OK correcto' : 'INCORRECTO'}`);
    console.log(`  Minimo del dia: ${minH} h -> rank ${minRank} (peor = mayor rank: ${maxRank})`);
    console.log(`  Rango de ranks: ${minRank} ... ${maxRank} sobre ${todos.length} personas`);
    console.log(`  ${minRank === 1 && maxRank > 1 ? 'OK: el rank ordena correctamente (1 = mas horas)' : 'Rank inconsistente'}`);
  }

  // ---- 3. La mediana calculada coincide con el cálculo en JS ----
  console.log('\n--- 3) Verificacion cruzada de la mediana (Postgres vs local) ---');
  const { data: todas } = await supabase
    .from('daily_podio').select('horas_del_dia, mediana_equipo_dia').eq('fecha', '2026-09-25');
  if (todas && todas.length) {
    const vals = todas.map(r => Number(r.horas_del_dia)).sort((a, b) => a - b);
    const k = vals.length;
    const medianaLocal = k % 2 ? vals[(k - 1) / 2] : (vals[k / 2 - 1] + vals[k / 2]) / 2;
    const medianaDB = Number(todas[0].mediana_equipo_dia);
    console.log(`  Mediana calculada en JS: ${medianaLocal}`);
    console.log(`  Mediana en Postgres:     ${medianaDB}`);
    console.log(`  ${Math.abs(medianaLocal - medianaDB) < 0.01 ? 'OK: coinciden' : 'NO coinciden'}`);
  }

  // ---- 4. Resumen por persona ----
  console.log('\n--- 4) podio_resumen_personas (top 5) ---');
  const { data: resumen } = await supabase
    .from('podio_resumen_personas')
    .select('nombre, horas_total, horas_promedio, mejor_dia, dias_con_produccion, dias_en_cero')
    .order('horas_total', { ascending: false }).limit(5);
  (resumen || []).forEach(r => console.log(
    `    ${String(r.horas_total).padStart(6)} h total | prom ${f2(r.horas_promedio)} | ` +
    `mejor ${f2(r.mejor_dia)} | ${r.dias_con_produccion} con / ${r.dias_en_cero} en cero  ${r.nombre.slice(0, 26)}`));

  // ---- 5. Evolución diaria del equipo ----
  console.log('\n--- 5) podio_evolucion_diaria ---');
  const { data: evo } = await supabase
    .from('podio_evolucion_diaria').select('*').order('fecha');
  console.log('    fecha        pers  total   prom  mediana   max  conProd  enCero');
  (evo || []).forEach(d => console.log(
    `    ${d.fecha}  ${String(d.personas).padStart(3)}  ${String(d.horas_totales).padStart(6)}  ` +
    `${String(d.horas_promedio).padStart(5)}  ${String(d.mediana).padStart(6)}  ${String(d.maximo).padStart(4)}  ` +
    `${String(d.personas_con_produccion).padStart(7)}  ${String(d.personas_en_cero).padStart(6)}`));

  // ---- 6. Un día de una persona, para ver el detalle completo ----
  console.log('\n--- 6) Serie completa de una persona (14 dias) ---');
  const { data: serie } = await supabase
    .from('daily_podio')
    .select('fecha, horas_del_dia, rank_dia, delta_vs_mediana_dia, suma_ventana_14d, es_provisional')
    .eq('nombre', 'Maite Lorena Chacon Macias').order('fecha');
  (serie || []).forEach(r => console.log(
    `    ${r.fecha}  ${f2(r.horas_del_dia)} h  rank ${String(r.rank_dia).padStart(3)}  ` +
    `delta ${f2(r.delta_vs_mediana_dia)}  suma14d ${String(r.suma_ventana_14d).padStart(5)}` +
    `${r.es_provisional ? '  (provisional)' : ''}`));
})();
