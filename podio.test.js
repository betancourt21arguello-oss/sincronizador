// Pruebas de podio_comun.js y de la preparacion de filas de podio_scraper.js.
// Todo offline: no toca Supabase ni la red.
const assert = require('assert');

const {
  sumarDias,
  diaSemana,
  esFechaValida,
  normalizarNombre,
  claveComparacion,
  domingoCierre,
  rangoSemana,
  ultimasSemanas,
  hoyCaracas,
} = require('./podio_comun');
const { prepararFilas, diasEntre } = require('./podio_scraper');

console.log('🧪 Pruebas de podio_comun + podio_scraper\n');

let ok = 0;
const check = (nombre, fn) => {
  try {
    fn();
    ok++;
    console.log(`     ${nombre}`);
  } catch (e) {
    console.error(`  âŒ ${nombre}\n     ${e.message}`);
    process.exitCode = 1;
  }
};

// =============================================================================
console.log('— normalizarNombre (el bug que duplico a 81 personas) —');
// =============================================================================

check('quita el distintivo de posicion del ranking', () => {
  // Asi viene el DOM: el <span> del puesto esta DENTRO del <b> del nombre.
  assert.strictEqual(
    normalizarNombre('6.Wendy Samantha Lovera Hernandez'),
    'Wendy Samantha Lovera Hernandez'
  );
  assert.strictEqual(normalizarNombre('1.Maite Lorena Chacon Macias'), 'Maite Lorena Chacon Macias');
  assert.strictEqual(
    normalizarNombre('81.Waleska Carolina Arguelles Cárdenas'),
    'Waleska Carolina Arguelles Cárdenas'
  );
});

check('no toca nombres que NO llevan distintivo', () => {
  assert.strictEqual(normalizarNombre('Luis Diaz'), 'Luis Diaz');
  assert.strictEqual(normalizarNombre('Asesor Comercial 001'), 'Asesor Comercial 001');
  assert.strictEqual(normalizarNombre("Siulangel D'alto"), "Siulangel D'alto");
  assert.strictEqual(normalizarNombre('María José Márquez Rea'), 'María José Márquez Rea');
});

check('no rompe algo que empiece con digito pero no sea un puesto', () => {
  // Sin texto despues del punto no es un distintivo de posicion.
  assert.strictEqual(normalizarNombre('7.'), '7.');
  assert.strictEqual(normalizarNombre('2026.er'), '2026.er');
});

check('normaliza espacios y espacios duros', () => {
  assert.strictEqual(normalizarNombre('  Ana   Maria\u00a0 Lopez  '), 'Ana Maria Lopez');
  assert.strictEqual(normalizarNombre('Ana\n\tMaria'), 'Ana Maria');
});

check('sabe manejar null/vacio sin explotar', () => {
  assert.strictEqual(normalizarNombre(null), '');
  assert.strictEqual(normalizarNombre(undefined), '');
  assert.strictEqual(normalizarNombre(''), '');
  assert.strictEqual(normalizarNombre('   '), '');
});

check('claveComparacion ignora mayusculas y acentos', () => {
  assert.strictEqual(claveComparacion('José Pérez'), claveComparacion('JOSE PEREZ'));
  // pero normalizarNombre los conserva: la tabla no fusiona sin revision
  assert.notStrictEqual(normalizarNombre('José'), normalizarNombre('Jose'));
});

// =============================================================================
console.log('\n— fechas en Caracas —');
// =============================================================================

check('sumarDias cruza meses y años', () => {
  assert.strictEqual(sumarDias('2026-09-30', 1), '2026-10-01');
  assert.strictEqual(sumarDias('2026-01-01', -1), '2025-12-31');
  assert.strictEqual(sumarDias('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(sumarDias('2028-02-28', 1), '2028-02-29'); // bisiesto
  assert.strictEqual(sumarDias('2026-09-28', 0), '2026-09-28');
});

// =============================================================================
console.log('\n— limites de semana (domingo 20:01 -> domingo 20:00 VZ) —');
// =============================================================================

check('el domingo cierra su propia semana', () => {
  assert.strictEqual(domingoCierre('2026-09-27'), '2026-09-27');
});

check('lunes..sabado caen en el domingo siguiente', () => {
  assert.strictEqual(domingoCierre('2026-09-28'), '2026-10-04'); // lunes
  assert.strictEqual(domingoCierre('2026-09-29'), '2026-10-04'); // martes
  assert.strictEqual(domingoCierre('2026-10-01'), '2026-10-04'); // jueves
  assert.strictEqual(domingoCierre('2026-10-03'), '2026-10-04'); // sabado
});

check('la ventana son 8 dias: domingo de apertura -> domingo de cierre', () => {
  // Verificado contra los totales que da el portal (ver test de referencia).
  const s = rangoSemana('2026-09-27');
  assert.deepStrictEqual(s, { semana: '2026-09-27', desde: '2026-09-20', hasta: '2026-09-27' });
  assert.strictEqual(diasEntre(s.desde, s.hasta) + 1, 8);
  assert.strictEqual(diaSemana(s.desde), 0, 'empieza en domingo');
  assert.strictEqual(diaSemana(s.hasta), 0, 'termina en domingo');

  const t = rangoSemana('2026-10-04');
  // Con 8 dias, el domingo de APERTURA de esta semana es el 27 (el mismo dia
  // que cierra la anterior).
  assert.deepStrictEqual(t, { semana: '2026-10-04', desde: '2026-09-27', hasta: '2026-10-04' });
});

check('semanas consecutivas comparten SOLO el domingo de cierre', () => {
  // El domingo de cierre es el punto de traspaso: pertenece a la semana que
  // termina y es el dia que abre la siguiente. Con granularidad de dia de
  // calendario no se puede partir, asi que se documenta en vez de esconderlo.
  // Es 1 dia de 8, no un doble conteo sistematico.
  const a = rangoSemana('2026-09-27'); // 20..27
  const b = rangoSemana('2026-10-04'); // 27..04
  assert.strictEqual(a.hasta, b.desde, 'el cierre de una es el arranque de la otra');
  assert.strictEqual(diasEntre(b.desde, b.hasta) + 1, 8);
});

// =============================================================================
console.log('\n— REFERENCIA DEL USUARIO (la prueba que fija la semana) —');
// =============================================================================
// Totales que el usuario copio del portal. Son la verdad a la que hay que
// llegar, asi que se comprueban aqui. Si alguien cambia la ventana de la semana
// y esto deja de cuadrar, el fallo aparece en las pruebas y no tres semanas
// despues en un tablero.
const REFERENCIA = [
  { n: 'Diosmary', v: [5.9, 2.4, 1.6, 0.8, 0.0, 7.8, 4.8, 2.0], t: 25.3 },
  { n: 'Maite',    v: [4.6, 0.0, 2.9, 2.3, 0.0, 4.2, 7.5],       t: 21.5 },
  { n: 'Fihama',   v: [1.4, 4.4, 1.6, 5.0, 0.0, 8.9, 1.5, 0.0], t: 22.8 },
  { n: 'Brandy',   v: [1.9, 0.0, 4.0, 4.1, 0.0, 11.7, 4.0],      t: 25.7 },
  { n: 'Lina',     v: [0.7, 2.1, 0.5, 0.0, 1.4, 5.2, 2.0],       t: 11.9 },
];
// Maite, Brandy y Lina llegan con 7 valores porque el portal no lista el 0 del
// domingo de cierre. Ese dia si entra en la ventana, asi que se anade el 0.

check('la ventana de 8 dias reproduce los 5 totales del portal', () => {
  for (const ref of REFERENCIA) {
    const vals = ref.v.length === 8 ? ref.v : [...ref.v, 0];
    const suma = vals.reduce((a, b) => a + b, 0);
    assert.ok(
      Math.abs(suma - ref.t) <= 0.15,
      `${ref.n}: la ventana da ${suma.toFixed(2)} y el portal dice ${ref.t}`
    );
  }
});

check('la ventana de 7 dias NO sirve (por eso son 8)', () => {
  // Se deja a proposito: es el error que se cometio una vez.
  const diosmary = [5.9, 2.4, 1.6, 0.8, 0.0, 7.8, 4.8, 2.0];
  const conOcho = diosmary.reduce((a, b) => a + b, 0);
  const conSiete = diosmary.slice(1).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(conOcho - 25.3) <= 0.15, '8 dias = 25,3');
  assert.ok(Math.abs(conSiete - 25.3) > 1, '7 dias NO da 25,3');
});

check('las 5 personas caben en una misma ventana de 8 dias', () => {
  const s = rangoSemana('2026-09-27');
  assert.strictEqual(s.desde, '2026-09-20');
  assert.strictEqual(s.hasta, '2026-09-27');
  assert.strictEqual(REFERENCIA.length, 5);
});

check('ultimasSemanas devuelve N, de la mas antigua a la actual', () => {
  // 2026-09-28 es LUNES, asi que su semana cierra el domingo 2026-10-04.
  const ws = ultimasSemanas(3, '2026-09-28');
  assert.deepStrictEqual(ws.map((w) => w.semana), ['2026-09-20', '2026-09-27', '2026-10-04']);
  // La ultima es la que contiene a hoy.
  assert.strictEqual(ws[2].desde, '2026-09-27');
  assert.strictEqual(ws[2].hasta, '2026-10-04');
});

check('la semana actual avanza con el dia', () => {
  const a = ultimasSemanas(1, '2026-09-28')[0].semana; // lunes
  const b = ultimasSemanas(1, '2026-10-19')[0].semana; // lunes + 3 semanas
  assert.strictEqual(a, '2026-10-04');
  assert.strictEqual(b, '2026-10-25');
});

check('un domingo cierra su propia semana, no la siguiente', () => {
  // 2026-09-27 (domingo) cierra la semana del 20..27, no la del 27..04.
  const ws = ultimasSemanas(1, '2026-09-27')[0];
  assert.strictEqual(ws.semana, '2026-09-27');
  assert.strictEqual(ws.desde, '2026-09-20');
});

// =============================================================================
console.log('\n— prepararFilas (del JSON de la RPC a filas de Supabase) —');
// =============================================================================

const HOY = '2026-09-28';

check('mapea la serie a una fila por dia', () => {
  // Serie real de la RPC: 14 dias que terminan en p_hasta = 2026-09-28.
  const serie = [2.62, 2.32, 2.08, 2.43, 0, 4.08, 0.83, 0.87, 2.79, 0, 4.36, 3.11, 2.7, 0];
  const celdas = serie.map((h, i) => ({
    fecha: sumarDias('2026-09-28', -(13 - i)),
    nombre: 'Wendy Samantha Lovera Hernandez',
    horas: h,
    aprobadas: h,
  }));
  const filas = prepararFilas(celdas, HOY);

  assert.strictEqual(filas.length, 14);
  assert.strictEqual(filas[0].fecha, '2026-09-15');
  assert.strictEqual(filas[0].horas_del_dia, 2.62);
  assert.strictEqual(filas[5].fecha, '2026-09-20');
  assert.strictEqual(filas[5].horas_del_dia, 4.08);
  assert.strictEqual(filas[13].fecha, '2026-09-28');
  assert.strictEqual(filas[13].horas_del_dia, 0);

  // La suma que muestra el grafico para dom 20 -> dom 27. El portal redondea a
  // 1 decimal (18,8), asi que se acepta una diferencia de hasta 0,1.
  const suma = filas
    .filter((f) => f.fecha >= '2026-09-20' && f.fecha <= '2026-09-27')
    .reduce((a, f) => a + f.horas_del_dia, 0);
  assert.ok(
    Math.abs(suma - 18.8) <= 0.1,
    `esperaba ~18,8 (el portal muestra un decimal), la suma exacta es ${suma.toFixed(2)}`
  );
});

check('descarta dias futuros (no sellarlos en 0)', () => {
  const celdas = [
    { fecha: '2026-09-28', nombre: 'A', horas: 1, aprobadas: 1 },
    { fecha: '2026-09-29', nombre: 'A', horas: 0, aprobadas: 0 },
    { fecha: '2026-09-30', nombre: 'A', horas: 0, aprobadas: 0 },
  ];
  const filas = prepararFilas(celdas, HOY);
  assert.strictEqual(filas.length, 1);
  assert.strictEqual(filas[0].fecha, '2026-09-28');
});

check('marca es_provisional solo el dia de hoy', () => {
  const celdas = [
    { fecha: '2026-09-27', nombre: 'A', horas: 2, aprobadas: 2 },
    { fecha: '2026-09-28', nombre: 'A', horas: 1, aprobadas: 0 },
  ];
  const filas = prepararFilas(celdas, HOY);
  assert.strictEqual(filas.find((f) => f.fecha === '2026-09-27').es_provisional, false);
  assert.strictEqual(filas.find((f) => f.fecha === '2026-09-28').es_provisional, true);
});

check('trae_aprobadas=false deja NULL, no 0', () => {
  // Afirmar 0 seria decir "no le aprobaron nada" cuando en realidad no se sabe.
  const celdas = [{ fecha: '2026-09-28', nombre: 'A', horas: 3, aprobadas: null }];
  const [f] = prepararFilas(celdas, HOY);
  assert.strictEqual(f.horas_aprobadas_dia, null);
  assert.strictEqual(f.en_espera_qc, null);
  assert.strictEqual(f.horas_del_dia, 3);
});

check('en_espera_qc nunca es negativo (el QC aprueba con retraso)', () => {
  // Caso real: aprobado 5,79 > producido 2,70 porque se aprobo al dia siguiente.
  const celdas = [{ fecha: '2026-09-28', nombre: 'Wendy', horas: 2.7, aprobadas: 5.79 }];
  const [f] = prepararFilas(celdas, HOY);
  assert.strictEqual(f.en_espera_qc, 0, 'se piso en 0 en vez de dar -3,09');
});

check('en_espera_qc es la diferencia cuando tiene sentido', () => {
  const celdas = [{ fecha: '2026-09-28', nombre: 'A', horas: 4, aprobadas: 2.5 }];
  const [f] = prepararFilas(celdas, HOY);
  assert.strictEqual(f.en_espera_qc, 1.5);
});

check('normaliza el nombre aunque venga con el distintivo puesto', () => {
  const celdas = [{ fecha: '2026-09-28', nombre: '6.Wendy Samantha Lovera Hernandez', horas: 1, aprobadas: 1 }];
  const [f] = prepararFilas(celdas, HOY);
  assert.strictEqual(f.nombre, 'Wendy Samantha Lovera Hernandez');
});

check('descarta fechas invalidas y nombres vacios', () => {
  const celdas = [
    { fecha: 'basura', nombre: 'A', horas: 1, aprobadas: 1 },
    { fecha: '2026-09-28', nombre: '   ', horas: 1, aprobadas: 1 },
    { fecha: '2026-09-28', nombre: 'A', horas: 1, aprobadas: 1 },
  ];
  const filas = prepararFilas(celdas, HOY);
  assert.strictEqual(filas.length, 1);
  assert.strictEqual(filas[0].nombre, 'A');
});

check('deduplica (fecha, nombre) sin duplicar filas', () => {
  const celdas = [
    { fecha: '2026-09-28', nombre: 'A', horas: 1, aprobadas: 1 },
    { fecha: '2026-09-28', nombre: 'A', horas: 2, aprobadas: 2 },
  ];
  assert.strictEqual(prepararFilas(celdas, HOY).length, 1);
});

check('redondea a 2 decimales (la columna es NUMERIC(6,2))', () => {
  const celdas = [{ fecha: '2026-09-28', nombre: 'A', horas: 1.23456, aprobadas: 1.98765 }];
  const [f] = prepararFilas(celdas, HOY);
  assert.strictEqual(f.horas_del_dia, 1.23);
  assert.strictEqual(f.horas_aprobadas_dia, 1.99);
  assert.strictEqual(f.en_espera_qc, 0);
});

check('serie mas corta que 14 se maneja igual', () => {
  const celdas = [
    { fecha: '2026-09-27', nombre: 'A', horas: 1, aprobadas: 1 },
    { fecha: '2026-09-28', nombre: 'A', horas: 2, aprobadas: 2 },
  ];
  assert.strictEqual(prepararFilas(celdas, HOY).length, 2);
});

console.log(`\n${process.exitCode ? 'âŒ' : '  '} ${ok} pruebas correctas.`);
