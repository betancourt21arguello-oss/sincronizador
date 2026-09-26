// Chequeo del estado de Supabase para daily_podio.
// 1. Lista las tablas expuestas por PostgREST (OpenAPI).
// 2. Informa si la tabla daily_podio ya existe.
require('dotenv').config();

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

async function main() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error('❌ Faltan SUPABASE_URL / SUPABASE_KEY en .env');
    process.exit(1);
  }

  console.log(`→ Proyecto Supabase: ${SUPABASE_URL}`);

  // 1. OpenAPI: paths con "rpc" indican funciones disponibles
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/`, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`
    }
  });

  if (!resp.ok) {
    console.error(`❌ No se pudo leer la especificación OpenAPI: HTTP ${resp.status}`);
    process.exit(1);
  }

  const spec = await resp.json();
  const tablas = Object.values(spec.definitions || {}).map(d => d.title).filter(Boolean).sort();
  const rpcs = Object.keys(spec.paths || {}).filter(p => p.startsWith('/rpc/')).map(p => p.replace('/rpc/', ''));

  console.log(`\n📋 Tablas expuestas (${tablas.length}):`);
  tablas.forEach(t => console.log(`   · ${t}`));

  console.log(`\n🔧 RPCs disponibles (${rpcs.length}):`);
  if (rpcs.length === 0) console.log('   (ninguno)');
  rpcs.forEach(r => console.log(`   · ${r}`));

  const existe = tablas.includes('daily_podio');
  console.log(`\n${existe ? '✅' : '⚠️'} daily_podio ${existe ? 'YA existe' : 'NO existe todavía'}`);
  console.log(existe
    ? '   → Puedes ejecutar: npm run daily:podio'
    : '   → Ejecuta la migración 0005_crear_tabla_daily_podio.sql en el SQL Editor de Supabase');
}


// ---------------------------------------------------------------------------
// Chequeo adicional: acceso real a las tablas del proyecto
// ---------------------------------------------------------------------------
(async () => {
  const { createClient } = require('@supabase/supabase-js');
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

  console.log('\n📦 Acceso a tablas del proyecto:');
  for (const tabla of ['equipo_empowerlink', 'equipo_snapshot', 'daily_podio']) {
    const { error, count } = await supabase
      .from(tabla)
      .select('*', { count: 'exact', head: true });

    if (error) {
      console.log(`   ⚠️ ${tabla}: ${error.message}`);
    } else {
      console.log(`   ✅ ${tabla}: accesible (${count ?? '?'} filas)`);
    }
  }
})();


// Verificación detallada adicional de daily_podio
(async () => {
  const { createClient } = require('@supabase/supabase-js');
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

  console.log('\n🔎 Detalle de daily_podio:');
  const { data, error } = await supabase.from('daily_podio').select('*').limit(5);
  if (error) {
    console.log('   ⚠️ Error:', error.message);
  } else {
    console.log(`   Filas leídas (limit 5): ${data.length}`);
    console.log('   Datos:', JSON.stringify(data, null, 2));
  }

  const { error: errInsert } = await supabase
    .from('daily_podio')
    .upsert([{
      fecha: '1900-01-01',
      nombre: '__PRUEBA_DAILY_PODIO__',
      horas_del_dia: 1.5,
      horas_por_dia: '1,5 h',
      frente_al_resto: 'prueba',
      clasificacion: null
    }], { onConflict: 'fecha,nombre' });

  if (errInsert) {
    console.log('   ❌ Upsert de prueba falló:', errInsert.message);
  } else {
    console.log('   ✅ Upsert de prueba OK (se borrará ahora)');
    const { error: errDel } = await supabase
      .from('daily_podio')
      .delete()
      .eq('fecha', '1900-01-01')
      .eq('nombre', '__PRUEBA_DAILY_PODIO__');
    console.log(errDel ? `   ⚠️ No se pudo borrar la prueba: ${errDel.message}` : '   🧽 Fila de prueba eliminada');
  }
})();

main().catch(e => {
  console.error('❌ Error:', e.message);
  process.exit(1);
});
