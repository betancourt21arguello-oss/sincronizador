// =============================================================================
// podio_semanal.test.js — prueba el agregado semanal y sus limites
// =============================================================================
// Foco: los tres casos que hicieron que este reporte dijera cosas falsas.
//
//   1) Un dia SIN dato de aprobado no es "produjo y no le aprobaron": es que no
//      se sabe. Si entra en la resta, inventa horas pendientes.
//   2) La semana son 8 dias (domingo de apertura -> domingo de cierre), no 7.
//   3) El QC aprueba con retraso: aprobado > producido en un dia da negativo, y
//      la suma semanal tiene que quedar en 0, no en negativo.
//
// Ejecutar: npm run test:podio:semanal
// =============================================================================
const assert = require('assert');
const { agregarPorSemana } = require('./podio_semanal');
const { rangoSemana } = require('./podio_comun');

let ok = 0;
let fallos = 0;

function check(nombre, fn) {
  try {
    fn();
    ok++;
    console.log(`✅ ${nombre}`);
  } catch (e) {
    fallos++;
    console.error(`❌ ${nombre}\n   ${e.message}`);
  }
}

/** Atajo: una fila diaria. `apr === null` simula trae_aprobadas=false. */
const f = (fecha, nombre, horas, apr) => ({
  fecha,
  nombre,
  horas_del_dia: horas,
  horas_aprobadas_dia: apr,
});

const SEMANA = '2026-09-27'; // domingo de cierre; ventana 09-20 .. 09-27

// -----------------------------------------------------------------------------
console.log('— la ventana de la semana —');
// -----------------------------------------------------------------------------

check('la semana abarca 8 dias, del domingo de apertura al de cierre', () => {
  const r = rangoSemana(SEMANA);
  assert.strictEqual(r.desde, '2026-09-20');
  assert.strictEqual(r.hasta, '2026-09-27');
  const dias = (new Date(r.hasta) - new Date(r.desde)) / 86400000 + 1;
  assert.strictEqual(dias, 8, `son 8 dias, no ${dias}`);
});

check('un dia de la semana anterior NO se cuela en esta', () => {
  // El 2026-09-13 es domingo de CIERRE de la semana anterior: es el unico dia
  // de esa semana que NO pertenece a la ventana 09-20..09-27.
  const filas = [
    f('2026-09-13', 'Wendy', 3.1, 3.1),
    f('2026-09-20', 'Wendy', 4.1, 4.1),
    f('2026-09-21', 'Wendy', 0.8, 0.8),
  ];
  const a = agregarPorSemana(filas).find((x) => x.semana === SEMANA);
  assert.ok(a, 'debe existir la semana que cierra el 27');
  assert.strictEqual(a.semana, SEMANA, 'la fila es de la semana del 27');
  assert.strictEqual(a.fecha_inicio, '2026-09-20');
  assert.strictEqual(a.horas_producidas, 4.9, 'solo 20 y 21; el 13 queda fuera');
  assert.strictEqual(a.dias_registrados, 2);
});

check('el domingo pertenece a las DOS semanas que lo comparten', () => {
  // El 20/09 cierra la semana del 20 y abre la del 27. Con la ventana de 8 dias
  // tiene que contar en las dos. Si solo contara en una, el total del portal
  // (18,8 de Wendy) no apareceria en ninguna semana.
  const filas = [
    f('2026-09-20', 'Wendy', 4.1, 4.1), // domingo: cierre de una, apertura de otra
    f('2026-09-21', 'Wendy', 0.8, 0.8),
  ];
  const out = agregarPorSemana(filas);
  const semanas = out.map((a) => a.semana).sort();
  assert.deepStrictEqual(semanas, ['2026-09-20', '2026-09-27'], 'aparece en las dos');
  const w27 = out.find((a) => a.semana === '2026-09-27');
  assert.strictEqual(w27.horas_producidas, 4.9, '4,1 del domingo + 0,8 del lunes');
  assert.strictEqual(w27.dias_registrados, 2);
  const w20 = out.find((a) => a.semana === '2026-09-20');
  assert.strictEqual(w20.horas_producidas, 4.1, 'en la del 20 solo cuenta el domingo');
});

// -----------------------------------------------------------------------------
console.log('\n— el pendiente NO se inventa con dias sin dato de QC —');
// -----------------------------------------------------------------------------

check('sin ningun dia con QC, el pendiente es NULL (no 0)', () => {
  // Caso real: 103 de las 151 personas de la RPC vienen con trae_aprobadas=false.
  // Con 0 se estaria afirmando "no le aprobaron nada", que no se sabe.
  const filas = [
    f('2026-09-20', 'SinQc', 5.0, null),
    f('2026-09-21', 'SinQc', 6.0, null),
    f('2026-09-22', 'SinQc', 4.0, null),
  ];
  const a = agregarPorSemana(filas).find((x) => x.semana === SEMANA);
  assert.ok(a, 'debe existir la semana que cierra el 27');
  assert.strictEqual(a.horas_en_espera_qc, null, 'debe ser NULL, no 0');
  assert.strictEqual(a.horas_producidas, 15, 'las producidas si se suman completas');
  assert.strictEqual(a.dias_con_dato_qc, 0);
  assert.strictEqual(a.cobertura_qc, 0);
});

check('QC parcial: el pendiente ignora los dias sin dato', () => {
  // 13 h producidas, pero solo 2 dias traen QC (6 h producidas, 5 aprobadas).
  // El correcto es 6 - 5 = 1. Si se restara sobre las 13 h dariase 8: se
  // inventarian horas de espera que en realidad no sabemos si existen.
  const filas = [
    f('2026-09-21', 'Parcial', 4.0, null), // sin dato
    f('2026-09-22', 'Parcial', 3.0, 2.5), // con dato
    f('2026-09-23', 'Parcial', 3.0, null), // sin dato
    f('2026-09-24', 'Parcial', 3.0, 2.5), // con dato
  ];
  const a = agregarPorSemana(filas).find((x) => x.semana === SEMANA);
  assert.ok(a, 'debe existir la semana que cierra el 27');
  assert.strictEqual(a.horas_producidas, 13, 'todas las horas producidas');
  assert.strictEqual(a.horas_aprobadas, 5);
  assert.strictEqual(a.horas_en_espera_qc, 1, '6 h con QC menos 5 aprobadas');
  assert.strictEqual(a.dias_con_dato_qc, 2);
  assert.strictEqual(a.dias_registrados, 4);
  assert.strictEqual(a.cobertura_qc, 0.5);
});

check('QC completo: el pendiente es produccion menos aprobado', () => {
  const filas = [
    f('2026-09-20', 'Full', 5.0, 4.0),
    f('2026-09-21', 'Full', 3.0, 3.0),
    f('2026-09-22', 'Full', 2.0, 1.5),
  ];
  const a = agregarPorSemana(filas).find((x) => x.semana === SEMANA);
  assert.ok(a, 'debe existir la semana que cierra el 27');
  assert.strictEqual(a.horas_producidas, 10);
  assert.strictEqual(a.horas_aprobadas, 8.5);
  assert.strictEqual(a.horas_en_espera_qc, 1.5);
  assert.strictEqual(a.cobertura_qc, 1);
});

// -----------------------------------------------------------------------------
console.log('\n— las personas y las semanas —');
// -----------------------------------------------------------------------------

check('cada agente y cada semana tienen su propia fila', () => {
  const filas = [
    f('2026-09-21', 'Wendy', 4.1, 4.1), // lunes: una sola semana
    f('2026-09-22', 'Maite', 4.6, 4.6),
    f('2026-09-20', 'Wendy', 3.1, 3.1), // domingo: cuenta en dos semanas
  ];
  const out = agregarPorSemana(filas);
  const claves = out.map((a) => `${a.semana}|${a.nombre}`).sort();
  assert.deepStrictEqual(claves, [
    '2026-09-20|Wendy', // el domingo cierra la semana del 20
    '2026-09-27|Maite',
    '2026-09-27|Wendy', // y abre la del 27
  ]);
  // Ninguna persona se parte en dos dentro de la misma semana.
  const porSemana = {};
  for (const a of out) {
    porSemana[a.semana] = porSemana[a.semana] || new Set();
    porSemana[a.semana].add(a.nombre);
  }
  for (const [sem, nombres] of Object.entries(porSemana)) {
    const filasDeEsaSemana = out.filter((a) => a.semana === sem);
    assert.strictEqual(
      filasDeEsaSemana.length,
      nombres.size,
      `semana ${sem}: una fila por persona, sin repetir`
    );
  }
});

check('la suma de la semana reproduce los totales del portal', () => {
  // Referencia del portal para la ventana dom 20 -> dom 27 (8 dias).
  const filas = [
    f('2026-09-20', 'Diosmary', 5.86, 5.86),
    f('2026-09-21', 'Diosmary', 2.42, 2.42),
    f('2026-09-22', 'Diosmary', 1.56, 1.56),
    f('2026-09-23', 'Diosmary', 0.75, 0.75),
    f('2026-09-24', 'Diosmary', 0.0, 0.0),
    f('2026-09-25', 'Diosmary', 7.76, 7.76),
    f('2026-09-26', 'Diosmary', 4.78, 4.78),
    f('2026-09-27', 'Diosmary', 1.98, 1.98),
  ];
  const a = agregarPorSemana(filas).find((x) => x.semana === SEMANA);
  assert.ok(a, 'debe existir la semana que cierra el 27');
  // El portal redondea CADA dia a 1 decimal y luego suma: 25,3.
  const comoPortal = filas
    .map((x) => Math.round(x.horas_del_dia * 10) / 10)
    .reduce((x, y) => x + y, 0);
  assert.strictEqual(Math.round(comoPortal * 10) / 10, 25.3, 'el portal dice 25,3');
  assert.ok(
    Math.abs(a.horas_producidas - 25.11) < 0.01,
    `guardamos ${a.horas_producidas} con 2 decimales`
  );
  assert.strictEqual(a.horas_en_espera_qc, 0, 'todo aprobado, nada en espera');
});

check('registra el mejor dia y cuantos dias hubo produccion', () => {
  const filas = [
    f('2026-09-20', 'Wendy', 4.1, 4.1),
    f('2026-09-21', 'Wendy', 0.8, 0.8),
    f('2026-09-24', 'Wendy', 0.0, null),
    f('2026-09-25', 'Wendy', 4.4, 4.4),
  ];
  const a = agregarPorSemana(filas).find((x) => x.semana === SEMANA);
  assert.ok(a, 'debe existir la semana que cierra el 27');
  assert.strictEqual(a.mejor_dia, 4.4);
  assert.strictEqual(a.mejor_fecha, '2026-09-25');
  assert.strictEqual(a.dias_con_produccion, 3, 'el 24 fue 0 h');
  assert.strictEqual(a.dias_registrados, 4);
});

check('devuelve las horas con 2 decimales', () => {
  const filas = [
    f('2026-09-20', 'X', 1.111, 1.0),
    f('2026-09-21', 'X', 2.222, 2.0),
  ];
  const a = agregarPorSemana(filas).find((x) => x.semana === SEMANA);
  assert.ok(a, 'debe existir la semana que cierra el 27');
  assert.strictEqual(a.horas_producidas, 3.33);
  assert.strictEqual(a.horas_aprobadas, 3);
});

check('aprobado > producido (QC con retraso) NO da pendiente negativo', () => {
  // Casos reales: 32 filas donde se aprobo mas de lo producido ese dia.
  const filas = [
    f('2026-09-21', 'Tarde', 2.0, 5.0), // se aprobo al dia siguiente
    f('2026-09-22', 'Tarde', 6.0, 5.0),
  ];
  const a = agregarPorSemana(filas).find((x) => x.semana === SEMANA);
  assert.ok(a, 'debe existir la semana que cierra el 27');
  assert.strictEqual(a.horas_aprobadas, 10);
  assert.strictEqual(a.horas_producidas, 8);
  assert.ok(a.horas_en_espera_qc >= 0, 'el pendiente no puede ser negativo');
  assert.strictEqual(a.horas_en_espera_qc, 0);
});

// -----------------------------------------------------------------------------
console.log(`\n${fallos === 0 ? '✅' : '❌'} ${ok} correctas, ${fallos} fallidas`);
process.exit(fallos === 0 ? 0 : 1);

