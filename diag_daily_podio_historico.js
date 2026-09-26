// Prueba de idempotencia y preservación de histórico en daily_podio.
// Uso:
//   node diag_daily_podio_historico.js insertar   -> inserta una fila "antigua" simulada
//   node diag_daily_podio_historico.js verificar  -> comprueba totales y que la antigua sigue
//   node diag_daily_podio_historico.js limpiar    -> elimina la fila simulada
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const FECHA_ANTIGUA = '2026-09-01';
const NOMBRE = 'Maite Lorena Chacon Macias';
const HORAS_ANTIGUAS = 7.5;

async function total() {
  const { count, error } = await supabase
    .from('daily_podio')
    .select('*', { count: 'exact', head: true });
  if (error) throw new Error(error.message);
  return count;
}

async function insertar() {
  const { error } = await supabase
    .from('daily_podio')
    .upsert([{
      fecha: FECHA_ANTIGUA,
      nombre: NOMBRE,
      horas_del_dia: HORAS_ANTIGUAS,
      horas_por_dia: '7,5 h',
      frente_al_resto: 'fila histórica simulada (prueba)',
      clasificacion: null
    }], { onConflict: 'fecha,nombre' });

  if (error) {
    console.error('❌ No se pudo insertar la fila histórica:', error.message);
    process.exit(1);
  }
  console.log(`✅ Fila histórica simulada insertada: ${FECHA_ANTIGUA} · ${NOMBRE} · ${HORAS_ANTIGUAS} h`);
  console.log(`   Total actual de filas: ${await total()}`);
}

async function verificar() {
  const t = await total();
  const { data, error } = await supabase
    .from('daily_podio')
    .select('fecha, horas_del_dia, frente_al_resto, updated_at')
    .eq('nombre', NOMBRE)
    .order('fecha', { ascending: true });

  if (error) {
    console.error('❌ Error leyendo:', error.message);
    process.exit(1);
  }

  const antigua = data.find(r => r.fecha === FECHA_ANTIGUA);
  const ventana = data.filter(r => r.fecha !== FECHA_ANTIGUA);

  console.log(`📦 Total de filas en daily_podio: ${t}`);
  console.log(`🗓️ Días de ${NOMBRE}: ${data.length} (incluye la histórica simulada: ${!!antigua})`);
  console.log(`\n🧓 Fila histórica (no debe ser tocada por el scraper):`);
  console.log(antigua ? `   ${JSON.stringify(antigua)}` : '   ❌ NO EXISTE (se perdió)');
  console.log(`\n🆕 Ventana de 14 días (debe haber ${ventana.length} filas):`);
  console.log(`   Primer día: ${JSON.stringify(ventana[0])}`);
  console.log(`   Último día: ${JSON.stringify(ventana[ventana.length - 1])}`);

  const okAntigua = !!antigua && Number(antigua.horas_del_dia) === HORAS_ANTIGUAS;
  console.log(`\n${okAntigua ? '✅' : '❌'} Preservación del histórico: ${okAntigua ? 'CORRECTA (la fila antigua sigue intacta)' : 'FALLÓ'}`);
}

async function limpiar() {
  const { error } = await supabase
    .from('daily_podio')
    .delete()
    .eq('fecha', FECHA_ANTIGUA)
    .eq('nombre', NOMBRE);
  if (error) {
    console.error('❌ No se pudo limpiar:', error.message);
    process.exit(1);
  }
  console.log(`🧽 Fila histórica simulada eliminada. Total actual: ${await total()}`);
}

const modo = process.argv[2];
(async () => {
  try {
    if (modo === 'insertar') await insertar();
    else if (modo === 'verificar') await verificar();
    else if (modo === 'limpiar') await limpiar();
    else console.log('Uso: node diag_daily_podio_historico.js [insertar|verificar|limpiar]');
  } catch (e) {
    console.error('❌ Error:', e.message);
    process.exit(1);
  }
})();
