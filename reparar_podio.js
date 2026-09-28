// =============================================================================
// reparar_podio.js â€” sanea daily_podio usando SOLO la API REST (sin DDL)
// =============================================================================
// QUE HACE
//
// La migracion 0010 hace lo mismo, pero ademas necesita DDL (ALTER COLUMN).
// Este script resuelve por REST la parte de DATOS, que es la que esta
// corrompiendo los agregados hoy:
//
//   1. Funde los nombres contaminados ("6.Wendy...") con los limpios.
//   2. Borra las filas de 2025 (bug de anio, todas en 0).
//   3. Rellena en_espera_qc con produccion - aprobada (piso 0).
//
// Lo unico que queda para el SQL Editor es
// `ALTER TABLE daily_podio ALTER COLUMN en_espera_qc DROP NOT NULL` (para poder
// distinguir "no se sabe" de 0) y la creacion de podio_semanal.
//
// ES IDEMPOTENTE: se puede correr las veces que haga falta.
//
//   node reparar_podio.js            -> corrige y muestra el antes/despues
//   node reparar_podio.js --simular   -> solo muestra el plan, no escribe
// =============================================================================
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { normalizarNombre } = require('./podio_comun');

const TABLA = 'daily_podio';
const LOTE = 500;
const ANIOS_BASURA = ['2025-09-27', '2025-09-28'];

/** Lee TODAS las filas paginando: PostgREST corta en 1000 por respuesta. */
async function leerTodo(supabase, columnas = '*') {
  const todas = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await supabase.from(TABLA).select(columnas).range(off, off + 999);
    if (error) throw new Error(`Error leyendo: ${error.message}`);
    todas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return todas;
}

async function aplicarLotes(supabase, filas, etiqueta) {
  let ok = 0;
  let errores = 0;
  for (let i = 0; i < filas.length; i += LOTE) {
    const lote = filas.slice(i, i + LOTE);
    const { error } = await supabase.from(TABLA).upsert(lote, { onConflict: 'fecha,nombre' });
    if (error) {
      errores += lote.length;
      console.error(`   ERROR ${etiqueta} lote ${i / LOTE}: ${error.message}`);
    } else {
      ok += lote.length;
    }
  }
  return { ok, errores };
}

/** Calcula (sin escribir) el plan de reparacion. */
function planificar(filas) {
  const nombres = [...new Set(filas.map((f) => f.nombre))];
  const limpios = new Set(nombres.filter((n) => !/^\d{1,3}\.\s*\S/.test(n)));
  const sucios = nombres.filter((n) => /^\d{1,3}\.\s*\S/.test(n));

  // Solo se funde cuando el nombre limpio YA existe: inventar una identidad
  // seria peor que dejar la fila sucia para que un humano la revise.
  const mapa = new Map();
  for (const n of sucios) {
    const destino = normalizarNombre(n);
    if (destino !== n && limpios.has(destino)) mapa.set(n, destino);
  }

  const existentes = new Set(filas.map((f) => `${f.fecha}|${f.nombre}`));
  const aRenombrar = [];
  const aBorrarDup = [];
  for (const f of filas) {
    const destino = mapa.get(f.nombre);
    if (!destino) continue;
    // Si el par (fecha, nombre limpio) ya existe, renombrar crearia un
    // conflicto de PK: esa fila es un duplicado puro y se descarta.
    if (existentes.has(`${f.fecha}|${destino}`)) aBorrarDup.push(f);
    else aRenombrar.push({ ...f, nombre: destino });
  }

  const conAprobado = filas.filter(
    (f) => f.horas_aprobadas_dia !== null && f.horas_aprobadas_dia !== undefined
  );
  const aQC = conAprobado.filter((f) => {
    const esperado = Math.max(0, Number(f.horas_del_dia || 0) - Number(f.horas_aprobadas_dia || 0));
    return Math.abs(Number(f.en_espera_qc || 0) - esperado) > 0.005;
  });

  return {
    nombres,
    sucios,
    mapa,
    aRenombrar,
    aBorrarDup,
    aQC,
    basura2025: filas.filter((f) => ANIOS_BASURA.includes(String(f.fecha).slice(0, 10))),
  };
}

async function main() {
  const soloSimular = process.argv.includes('--simular');
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

  console.log('Leyendo daily_podio (paginado, sin el corte de 1000)...');
  const filas = await leerTodo(supabase);
  const p = planificar(filas);

  console.log(`Filas: ${filas.length}`);
  console.log(`Nombres limpios: ${filas.length ? p.nombres.length - p.sucios.length : 0} | con distintivo de posicion: ${p.sucios.length}`);
  console.log(`\n1) Nombres a fundir: ${p.mapa.size} | filas a renombrar: ${p.aRenombrar.length} | duplicados a borrar: ${p.aBorrarDup.length}`);
  console.log(`2) Filas de 2025 a borrar: ${p.basura2025.length}`);
  console.log(`3) en_espera_qc a corregir: ${p.aQC.length}`);

  if (soloSimular) {
    console.log('\n--simular: no se escribio nada.');
    return;
  }

  // El pendiente DIARIO se deriva para tener la columna poblada. El valor de
  // negocio es el semanal (migracion 0009), que suma la semana antes de restar:
  // el QC aprueba con retraso y la resta diaria puede dar negativos falsos.
  if (p.aQC.length) {
    const cambios = p.aQC.map((f) => ({
      fecha: f.fecha,
      nombre: f.nombre,
      en_espera_qc: Number(
        Math.max(0, Number(f.horas_del_dia || 0) - Number(f.horas_aprobadas_dia || 0)).toFixed(2)
      ),
      fuente: 'empowerlink_rpc',
    }));
    const r = await aplicarLotes(supabase, cambios, 'en_espera_qc');
    console.log(`\nen_espera_qc: ${r.ok} corregidas | ${r.errores} con error`);
  }

  // Se mandan las filas completas para no perder columnas al renombrar.
  if (p.aRenombrar.length) {
    const r = await aplicarLotes(supabase, p.aRenombrar, 'renombre');
    console.log(`nombres: ${r.ok} renombradas | ${r.errores} con error`);
  }

  if (p.aBorrarDup.length) {
    const { error } = await supabase
      .from(TABLA)
      .delete()
      .in('nombre', [...new Set(p.aBorrarDup.map((f) => f.nombre))]);
    console.log(error ? `   ERROR borrando duplicados: ${error.message}` : `duplicados: ${p.aBorrarDup.length} filas borradas`);
  }

  if (p.basura2025.length) {
    const { error } = await supabase.from(TABLA).delete().in('fecha', ANIOS_BASURA);
    console.log(error ? `   ERROR borrando 2025: ${error.message}` : `2025: ${p.basura2025.length} filas borradas`);
  }

  // --- Verificacion ----------------------------------------------------------
  console.log('\n=== VERIFICACION ===');
  const despues = await leerTodo(supabase, 'fecha,nombre');
  const nombres2 = [...new Set(despues.map((f) => f.nombre))];
  const sucios2 = nombres2.filter((n) => /^\d{1,3}\.\s*\S/.test(n));
  const y2025 = despues.filter((f) => String(f.fecha).startsWith('2025'));

  console.log(`filas: ${filas.length} -> ${despues.length}`);
  console.log(`nombres con distintivo: ${p.sucios.length} -> ${sucios2.length}`);
  console.log(`filas de 2025: ${p.basura2025.length} -> ${y2025.length}`);
  if (sucios2.length) console.log('  quedan:', sucios2.slice(0, 5));

  console.log('\nSiguiente paso (necesita el SQL Editor):');
  console.log('  1) ALTER TABLE daily_podio ALTER COLUMN en_espera_qc DROP NOT NULL;');
  console.log('  2) supabase/migrations/0009_crear_tabla_podio_semanal.sql');
  console.log('  3) node podio_semanal.js');
}

if (require.main === module) {
  main().catch((e) => {
    console.error('ERROR:', e.message);
    process.exit(1);
  });
}

module.exports = { leerTodo, planificar, main };
