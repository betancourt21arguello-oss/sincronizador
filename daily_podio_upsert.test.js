// Prueba de la lógica de upsert por lotes de daily_podio.js usando un mock
// en memoria de @supabase/supabase-js (no toca la base real).
const assert = require('assert');
const Module = require('module');

// --- Mock del cliente Supabase ---
function crearMockSupabase({ lotesQueFallan = [], filasQueFallan = [] } = {}) {
  const llamadas = [];
  let numeroLote = 0;

  const from = (tabla) => ({
    upsert: async (datos, opciones) => {
      llamadas.push({ tabla, datos, opciones });

      if (Array.isArray(datos)) {
        const indice = numeroLote++;
        return lotesQueFallan.includes(indice)
          ? { error: { message: `fallo de lote simulado #${indice}` } }
          : { error: null };
      }

      const clave = `${datos.fecha}|${datos.nombre}`;
      return filasQueFallan.includes(clave)
        ? { error: { message: `fallo de fila simulado (${clave})` } }
        : { error: null };
    }
  });

  return { from, llamadas };
}

// Interceptar la carga del módulo de Supabase ANTES de requerir daily_podio.js
function cargarScraperConMock(mock) {
  const loadOriginal = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === '@supabase/supabase-js') {
      return { createClient: () => mock };
    }
    return loadOriginal.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve('./daily_podio')];
    return require('./daily_podio');
  } finally {
    Module._load = loadOriginal;
  }
}

function generarFilas(cantidad, desde = 0) {
  return Array.from({ length: cantidad }, (_, i) => ({
    fecha: `2026-09-${String((i % 14) + 1).padStart(2, '0')}`,
    nombre: `Persona ${desde + i}`,
    horas_del_dia: 1.5,
    horas_por_dia: '1,5 h',
    frente_al_resto: '10,0 veces la mediana',
    clasificacion: null
  }));
}

async function main() {
  console.log('🧪 Ejecutando pruebas de upsert por lotes de daily_podio...');

  // ---- Caso 1: todo va bien → 450 filas en 3 lotes (200, 200, 50) ----
  {
    const mock = crearMockSupabase();
    const { upsertDailyPodio } = cargarScraperConMock(mock);
    const filas = generarFilas(450);

    const escritos = await upsertDailyPodio(filas);

    assert.strictEqual(mock.llamadas.length, 3, 'Deben hacerse 3 llamadas (3 lotes)');
    assert.strictEqual(mock.llamadas[0].datos.length, 200, 'El primer lote debe tener 200 filas');
    assert.strictEqual(mock.llamadas[1].datos.length, 200, 'El segundo lote debe tener 200 filas');
    assert.strictEqual(mock.llamadas[2].datos.length, 50, 'El tercer lote debe tener 50 filas');
    assert.strictEqual(mock.llamadas[0].opciones.onConflict, 'fecha,nombre', 'El onConflict debe ser fecha,nombre');
    assert.strictEqual(mock.llamadas[0].tabla, 'daily_podio', 'Debe escribir en la tabla daily_podio');
    assert.strictEqual(escritos, 450, 'Deben escribirse las 450 filas');
    console.log('✅ upsert 450 filas → 3 lotes (200/200/50), onConflict fecha,nombre');
  }

  // ---- Caso 2: el segundo lote falla → reintento fila por fila ----
  {
    const mock = crearMockSupabase({ lotesQueFallan: [1] });
    const { upsertDailyPodio } = cargarScraperConMock(mock);
    const filas = generarFilas(250);

    const avisos = [];
    const warnOriginal = console.warn;
    const errorOriginal = console.error;
    console.warn = (m) => avisos.push(String(m));
    console.error = (m) => avisos.push(String(m));

    let escritos;
    try {
      escritos = await upsertDailyPodio(filas);
    } finally {
      console.warn = warnOriginal;
      console.error = errorOriginal;
    }

    // 1 lote OK (200) + 1 lote fallido (50 filas reintentadas una a una)
    assert.strictEqual(escritos, 250, 'Todas las filas deben terminar escritas');
    assert.strictEqual(mock.llamadas.length, 2 + 50, 'Debe haber 2 lotes + 50 reintentos individuales');
    assert.ok(avisos.some(a => a.includes('fallo de lote simulado')), 'Debe avisar del lote fallido');
    console.log('✅ lote fallido → 50 reintentos fila por fila, sin perder datos');
  }

  // ---- Caso 2b: el reintento paralelo respeta el total de filas ----
  {
    // 3 lotes de 200; el primero falla -> 200 reintentos individuales
    const mock = crearMockSupabase({ lotesQueFallan: [0] });
    const { upsertDailyPodio } = cargarScraperConMock(mock);
    const filas = generarFilas(600);

    const warnOriginal = console.warn;
    const errorOriginal = console.error;
    console.warn = () => {};
    console.error = () => {};
    let escritos;
    try {
      escritos = await upsertDailyPodio(filas);
    } finally {
      console.warn = warnOriginal;
      console.error = errorOriginal;
    }

    assert.strictEqual(escritos, 600, 'Los 600 registros deben escribirse pese al fallo del 1er lote');
    assert.strictEqual(mock.llamadas.length, 3 + 200,
      'Debe haber 3 lotes + 200 reintentos del lote que falló');
    console.log('✅ reintento paralelo → 200 reintentos en grupos, todas las filas guardadas');
  }

  // ---- Caso 3: fallos individuales persistentes → se cuentan y se avisan ----
  {
    const filas = generarFilas(3);
    const clavesQueFallan = [`${filas[1].fecha}|${filas[1].nombre}`];
    const mock = crearMockSupabase({ lotesQueFallan: [0], filasQueFallan: clavesQueFallan });
    const { upsertDailyPodio } = cargarScraperConMock(mock);

    const avisos = [];
    const warnOriginal = console.warn;
    const errorOriginal = console.error;
    console.warn = (m) => avisos.push(String(m));
    console.error = (m) => avisos.push(String(m));

    let escritos;
    try {
      escritos = await upsertDailyPodio(filas);
    } finally {
      console.warn = warnOriginal;
      console.error = errorOriginal;
    }

    assert.strictEqual(escritos, 2, 'Solo deben escribirse 2 de 3 filas');
    assert.ok(avisos.some(a => a.includes('1 registro(s) no se pudieron escribir')), 'Debe avisar del total de errores');
    assert.ok(avisos.some(a => a.includes('fallo de fila simulado')), 'Debe loguear la fila problemática');
    console.log('✅ fallos individuales → contados, avisados y el resto se escribe igual');
  }

  console.log('✅ Todas las pruebas de upsert de daily_podio pasaron correctamente.');
}

main().catch((e) => {
  console.error('❌ Prueba de upsert falló:', e.message);
  process.exit(1);
});
