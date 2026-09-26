// Verificación de los datos guardados en la tabla daily_podio.
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

(async () => {
  console.log('🔎 Verificando datos en daily_podio...\n');

  // 1. Total de filas
  const { count: total, error: errTotal } = await supabase
    .from('daily_podio')
    .select('*', { count: 'exact', head: true });
  if (errTotal) return console.error('❌ Error contando filas:', errTotal.message);
  console.log(`📦 Total de filas: ${total}`);

  // 2. Muestra de las primeras filas
  const { data: muestra, error: errMuestra } = await supabase
    .from('daily_podio')
    .select('fecha, nombre, horas_del_dia, horas_por_dia, frente_al_resto, clasificacion, updated_at')
    .order('fecha', { ascending: true })
    .order('nombre', { ascending: true })
    .limit(3);
  if (errMuestra) return console.error('❌ Error leyendo muestra:', errMuestra.message);
  console.log('\n📋 Primeras filas:');
  muestra.forEach(f => console.log('  ', JSON.stringify(f)));

  // 3. Últimas fechas y personas distintas (paginado para más de 1000 filas)
  const fechas = new Set();
  const personas = new Set();
  let desde = 0;
  const TAM = 1000;
  for (;;) {
    const { data, error } = await supabase
      .from('daily_podio')
      .select('fecha, nombre')
      .range(desde, desde + TAM - 1);
    if (error) return console.error('❌ Error paginando:', error.message);
    data.forEach(r => { fechas.add(r.fecha); personas.add(r.nombre); });
    if (data.length < TAM) break;
    desde += TAM;
  }

  const fechasOrdenadas = [...fechas].sort();
  console.log(`\n🗓️ Fechas distintas: ${fechasOrdenadas.length} (${fechasOrdenadas[0]} → ${fechasOrdenadas[fechasOrdenadas.length - 1]})`);
  console.log(`👥 Personas distintas: ${personas.size}`);

  // 4. Detalle de una persona (series diaria)
  const personaEjemplo = 'Maite Lorena Chacon Macias';
  const { data: serie, error: errSerie } = await supabase
    .from('daily_podio')
    .select('fecha, horas_del_dia, horas_por_dia, frente_al_resto, clasificacion')
    .eq('nombre', personaEjemplo)
    .order('fecha', { ascending: true });
  if (errSerie) return console.error('❌ Error leyendo serie:', errSerie.message);
  console.log(`\n📈 Serie de ${personaEjemplo} (${serie.length} días):`);
  serie.forEach(f => console.log(`   ${f.fecha}  ${String(f.horas_del_dia).padStart(5)} h   (${f.horas_por_dia} · ${f.frente_al_resto})`));

  // 5. Suma de horas del día más reciente (control de cuadre con el total del periodo)
  const ultimaFecha = fechasOrdenadas[fechasOrdenadas.length - 1];
  const { data: delDia, error: errDia } = await supabase
    .from('daily_podio')
    .select('horas_del_dia')
    .eq('fecha', ultimaFecha);
  if (errDia) return console.error('❌ Error leyendo día:', errDia.message);
  const suma = delDia.reduce((acc, r) => acc + Number(r.horas_del_dia || 0), 0);
  console.log(`\n🧮 Personas con registro el ${ultimaFecha}: ${delDia.length} · suma de horas: ${suma.toFixed(2)}`);
  console.log(`   (el sitio mostraba 0,0 h producidas el último día para varias personas, así que puede ser bajo)`);
})();
