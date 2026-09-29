// Pruebas de dedupe.js — ejecutar con: npm test
// Sin dependencias externas: usa el runner simple de abajo + assert de Node.
const assert = require('node:assert/strict');
const {
  CAMPOS,
  limpiar,
  claveDe,
  esSinSupervisor,
  tienePasosPendientes,
  puntuarAsignacion,
  elegirAsignacion,
  prepararSupervisores,
  prepararRegistros,
  calcularFlag,
  calcularAusentes
} = require('./dedupe');

let pasadas = 0;
function prueba(nombre, fn) {
  try {
    fn();
    pasadas++;
    console.log(`✅ ${nombre}`);
  } catch (error) {
    console.error(`❌ ${nombre}\n   ${error.message}`);
    process.exitCode = 1;
  }
}

prueba('limpiar colapsa espacios y recorta', () => {
  assert.equal(limpiar('  Albany   Acosta '), 'Albany Acosta');
  assert.equal(limpiar(undefined), '');
  assert.equal(limpiar(null), '');
  assert.equal(limpiar(0), '0');
});

prueba('un lote sin repetidos queda intacto', () => {
  const entrada = [
    { nombre: 'Albany Acosta', fuente: 'Daniela', horas_aprobadas: '2', en_espera_qc: '1', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '0' },
    { nombre: 'Moira Nazari Realza Pinto', fuente: 'Daniela', horas_aprobadas: '0', en_espera_qc: '0', no_aprobadas: '0', supervisor: 'Carian Silvera', flag: 'datos bancarios' }
  ];
  const { registros, duplicados, sinNombre } = prepararRegistros(entrada);
  assert.equal(registros.length, 2);
  assert.deepEqual(duplicados, []);
  assert.equal(sinNombre, 0);
  assert.deepEqual(registros[0], entrada[0]);
});

prueba('fusiona nombres repetidos en un solo registro', () => {
  const { registros, duplicados } = prepararRegistros([
    { nombre: 'Albany Acosta', fuente: 'Daniela', horas_aprobadas: '2', en_espera_qc: '1', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '0' },
    { nombre: 'Albany Acosta', fuente: 'Francisco', horas_aprobadas: '2', en_espera_qc: '1', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '0' }
  ]);
  assert.equal(registros.length, 1);
  assert.equal(duplicados.length, 1);
  assert.equal(duplicados[0].veces, 1);           // 2 apariciones = 1 fusión
  assert.deepEqual(duplicados[0].diferencias, ['fuente: "Daniela" vs "Francisco"']);
  assert.equal(registros[0].fuente, 'Daniela');   // se conserva el primer valor no vacío
});

prueba('compara nombres sin distinguir mayúsculas ni espacios extra', () => {
  const { registros, duplicados } = prepararRegistros([
    { nombre: '  WALESKA   Carolina Arguelles Cárdenas ', fuente: 'Daniela', horas_aprobadas: '0' },
    { nombre: 'waleska carolina arguelles cárdenas', fuente: 'Daniela', horas_aprobadas: '0', flag: 'al día' }
  ]);
  assert.equal(registros.length, 1);
  assert.equal(duplicados.length, 1);
  assert.equal(registros[0].nombre, 'WALESKA Carolina Arguelles Cárdenas');
  assert.equal(registros[0].flag, 'al día'); // el valor vacío del primero se completa con el del duplicado
});

prueba('descarta filas sin nombre', () => {
  const { registros, sinNombre } = prepararRegistros([
    { nombre: '   ', supervisor: 'Nadie' },
    { nombre: '', supervisor: 'Nadie' },
    { nombre: 'Iliiannys Álvarez', supervisor: 'Carian Silvera' }
  ]);
  assert.equal(registros.length, 1);
  assert.equal(sinNombre, 2);
});

prueba('completa campos vacíos sin pisar valores presentes', () => {
  const { registros } = prepararRegistros([
    { nombre: 'Jackelin Jerez', fuente: '', horas_aprobadas: '3', en_espera_qc: '2', supervisor: '', flag: '' },
    { nombre: 'Jackelin Jerez', fuente: 'Daniela', horas_aprobadas: '9', en_espera_qc: '5', supervisor: 'Carian Silvera', flag: 'datos bancarios' }
  ]);
  assert.deepEqual(registros[0], {
    nombre: 'Jackelin Jerez',
    fuente: 'Daniela',              // estaba vacío -> se completa
    horas_aprobadas: '3',           // ya tenía valor -> no se pisa
    en_espera_qc: '2',              // ya tenía valor -> no se pisa
    no_aprobadas: '',
    supervisor: 'Carian Silvera',   // estaba vacío -> se completa
    flag: 'datos bancarios'         // estaba vacío -> se completa
  });
});

prueba('fusiona flags repetidos sin perder pendientes', () => {
  // Caso real: "Kevin Eduardo Ledezma Ortega" aparece dos veces en el dashboard
  // con pendientes distintos en cada fila.
  const { registros } = prepararRegistros([
    { nombre: 'Kevin Eduardo Ledezma Ortega', flag: 'datos bancarios' },
    { nombre: 'Kevin Eduardo Ledezma Ortega', flag: 'capacitación, examen, firma, datos bancarios' }
  ]);
  assert.equal(registros.length, 1);
  assert.equal(registros[0].flag, 'capacitación, examen, firma, datos bancarios');
});

prueba('los pendientes quedan en el orden del dashboard', () => {
  assert.equal(
    calcularFlag({ faltas: ['datos bancarios', 'firma', 'examen'] }),
    'examen, firma, datos bancarios'
  );
  assert.equal(
    calcularFlag({ faltas: ['firma', 'capacitación'] }),
    'capacitación, firma'
  );
});

prueba('las filas solo llevan las columnas de la tabla', () => {
  const { registros } = prepararRegistros([
    { nombre: 'Albany Acosta', fuente: 'Daniela', extra: 'ignorado', horas_aprobadas: 2 }
  ]);
  assert.deepEqual(Object.keys(registros[0]).sort(), ['nombre', ...CAMPOS].sort());
  assert.equal(registros[0].extra, undefined);
  assert.equal(registros[0].horas_aprobadas, '2'); // números -> texto
});

prueba('incluye en_espera_qc en el payload normalizado', () => {
  const { registros } = prepararRegistros([
    { nombre: 'Albany Acosta', fuente: 'Daniela', horas_aprobadas: '2', en_espera_qc: '1.2', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '' }
  ]);
  assert.equal(CAMPOS.includes('en_espera_qc'), true);
  assert.equal(registros[0].en_espera_qc, '1.2');
});


prueba('un lote de 99 filas con repetidos queda sin nombres duplicados (seguro para el upsert)', () => {


  const entrada = [];
  for (let i = 1; i <= 89; i++) {
    entrada.push({ nombre: `Persona ${i}`, fuente: 'Daniela', horas_aprobadas: '0', en_espera_qc: '0', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '' });
  }
  // 10 filas repetidas (mismo nombre ya presente y repetido entre sí)
  for (let i = 1; i <= 10; i++) {
    entrada.push({ nombre: `Persona ${i}`, fuente: 'Daniela', horas_aprobadas: '0', en_espera_qc: '0', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '' });
  }
  assert.equal(entrada.length, 99);

  const { registros, duplicados } = prepararRegistros(entrada);
  assert.equal(registros.length, 89);
  assert.equal(new Set(registros.map((r) => r.nombre)).size, registros.length);
  assert.equal(duplicados.length, 10);
  assert.equal(duplicados.reduce((total, d) => total + d.veces, 0), 10);
});

prueba('flag: al día o vacío → sin flag', () => {
  assert.equal(calcularFlag({ faltas: [], texto_falta: 'al día', al_dia: true }), '');
  assert.equal(calcularFlag({ faltas: [], texto_falta: 'al día' }), '');   // sin el booleano
  assert.equal(calcularFlag({ faltas: [], texto_falta: '', al_dia: false }), '');
  assert.equal(calcularFlag({ faltas: ['al día'], texto_falta: 'al día' }), '');
  assert.equal(calcularFlag({}), '');
});

prueba('flag: lista exactamente los pendientes de los chips', () => {
  // Datos reales del dashboard (celda con varios <span class="epx-falta">)
  assert.equal(
    calcularFlag({ faltas: ['examen', 'firma', 'datos bancarios'], texto_falta: 'examenfirmadatos bancarios' }),
    'examen, firma, datos bancarios'
  );
  assert.equal(
    calcularFlag({ faltas: ['capacitación'], texto_falta: 'capacitación' }),
    'capacitación'
  );
  assert.equal(
    calcularFlag({ faltas: ['datos bancarios'], texto_falta: 'datos bancarios' }),
    'datos bancarios'
  );
  assert.equal(
    calcularFlag({ faltas: ['firma', 'firma', 'datos bancarios'], texto_falta: 'firmadat > bancarios' }),
    'firma, datos bancarios' // sin repetidos
  );
});

prueba('flag: soporta el texto pegado si un día cambia el layout', () => {
  assert.equal(
    calcularFlag({ texto_falta: 'capacitaciónexamenfirmadatos bancarios' }),
    'capacitación, examen, firma, datos bancarios'
  );
  assert.equal(
    calcularFlag({ texto_falta: 'examenfirmadatos bancarios' }),
    'examen, firma, datos bancarios'
  );
  assert.equal(
    calcularFlag({ texto_falta: 'pendiente desconocido' }),
    'pendiente desconocido' // texto no reconocido: se respeta tal cual
  );
});

prueba('purga: detecta los nombres que ya no están', () => {
  const { ausentes, bloqueado } = calcularAusentes(['A', 'B', 'C'], ['A', 'B', 'D'], { minimo: 1, ratio: 0.5 });
  assert.equal(bloqueado, false);
  assert.deepEqual(ausentes, ['C']);
});

prueba('purga: compara sin distinguir mayúsculas ni espacios extra', () => {
  const { ausentes } = calcularAusentes(['Albany Acosta'], ['  albany   acosta '], { minimo: 1, ratio: 0.5 });
  assert.deepEqual(ausentes, []);
});

prueba('purga: se bloquea si la corrida vino incompleta', () => {
  const pocas = calcularAusentes(['A', 'B', 'C', 'D'], ['A'], { minimo: 2, ratio: 0.5 });
  assert.equal(pocas.bloqueado, true);
  assert.deepEqual(pocas.ausentes, []);
  assert.match(pocas.motivo, /mínimo/);

  const mitad = calcularAusentes(
    Array.from({ length: 100 }, (_, i) => `P${i}`),
    Array.from({ length: 30 }, (_, i) => `P${i}`),
    { minimo: 10, ratio: 0.5 }
  );
  assert.equal(mitad.bloqueado, true);
  assert.deepEqual(mitad.ausentes, []);
  assert.match(mitad.motivo, /menos del 50%/);
});

// =============================================================================
// Duplicados de "Asignaciones y entregas": la cuenta buena debe ganar
// =============================================================================
// Caso real: "Kevin Eduardo Ledezma Ortega" aparece en DOS filas del dashboard.
//   · una con supervisor "Francisco Campos" y botón "Entregar head mount"
//   · otra con "Sin supervisor" y "Aún no ha terminado sus pasos" (a medio crear)
// Antes ganaba la SEGUNDA (última en el forEach) y se perdía el supervisor.

const KEVIN = 'Kevin Eduardo Ledezma Ortega';
const FILA_BUENA = { nombre: KEVIN, supervisor: 'Francisco Campos', pasos: 'Entregar head mount' };
const FILA_A_MEDIO_CREAR = { nombre: KEVIN, supervisor: 'Sin supervisor', pasos: 'Aún no ha terminado sus pasos' };

prueba('esSinSupervisor: el texto "Sin supervisor" no cuenta como dato', () => {
  assert.equal(esSinSupervisor('Sin supervisor'), true);
  assert.equal(esSinSupervisor('  sin   SUPERVISOR '), true);
  assert.equal(esSinSupervisor(''), true);
  assert.equal(esSinSupervisor(undefined), true);
  assert.equal(esSinSupervisor('Francisco Campos'), false);
  assert.equal(esSinSupervisor('Carian Silvera'), false);
});

prueba('tienePasosPendientes: detecta la cuenta a medio crear', () => {
  assert.equal(tienePasosPendientes('Aún no ha terminado sus pasos'), true);
  assert.equal(tienePasosPendientes('aun no ha terminado sus pasos'), true);
  assert.equal(tienePasosPendientes('Entregar head mount'), false);
  assert.equal(tienePasosPendientes(''), false);
});

prueba('puntuarAsignacion: la cuenta con supervisor vale más que la vacía', () => {
  const buena = puntuarAsignacion(FILA_BUENA);
  const aMedioCrear = puntuarAsignacion(FILA_A_MEDIO_CREAR);
  assert.ok(buena > aMedioCrear, `buena=${buena} debería ganarle a aMedioCrear=${aMedioCrear}`);
});

prueba('elegirAsignacion: gana la cuenta buena aunque venga después', () => {
  const ganador = elegirAsignacion([FILA_A_MEDIO_CREAR, FILA_BUENA]);
  assert.equal(ganador, FILA_BUENA);
});

prueba('elegirAsignacion: gana la cuenta buena aunque venga antes', () => {
  const ganador = elegirAsignacion([FILA_BUENA, FILA_A_MEDIO_CREAR]);
  assert.equal(ganador, FILA_BUENA);
});

prueba('prepararSupervisores: el mapa entrega el supervisor real de Kevin', () => {
  const { porNombre, duplicados, sinNombre } = prepararSupervisores([
    FILA_A_MEDIO_CREAR,   // va primero a propósito
    FILA_BUENA
  ]);
  assert.equal(porNombre.get(claveDe(KEVIN)), 'Francisco Campos');
  assert.equal(porNombre.get(KEVIN.toLowerCase()), 'Francisco Campos');
  assert.equal(sinNombre, 0);
  assert.equal(duplicados.length, 1);
  assert.equal(duplicados[0].nombre, KEVIN);
  assert.equal(duplicados[0].veces, 1);
  assert.equal(duplicados[0].supervisor, 'Francisco Campos');
});

prueba('prepararSupervisores: no rompe los nombres sin duplicados', () => {
  const { porNombre, duplicados } = prepararSupervisores([
    { nombre: 'Albany Acosta', supervisor: 'Sin supervisor', pasos: 'Entregar head mount' },
    { nombre: 'Roger Mendez', supervisor: 'Francisco Campos', pasos: 'Entregar head mount' }
  ]);
  assert.equal(porNombre.get(claveDe('Albany Acosta')), 'Sin supervisor');
  assert.equal(porNombre.get(claveDe('Roger Mendez')), 'Francisco Campos');
  assert.deepEqual(duplicados, []);
});

prueba('prepararSupervisores: descarta filas sin nombre', () => {
  const { porNombre, sinNombre } = prepararSupervisores([
    { nombre: '   ', supervisor: 'Francisco Campos' },
    { nombre: '', supervisor: 'Daniela Paez' }
  ]);
  assert.equal(sinNombre, 2);
  assert.equal(porNombre.size, 0);
});

prueba('prepararRegistros: "Sin supervisor" NO bloquea al supervisor real', () => {
  // Réplica del bug: la fila a medio crear llegaba con "Sin supervisor" y, como
  // es un string no vacío, impedía que el duplicado trajera el supervisor bueno.
  const { registros, duplicados } = prepararRegistros([
    { nombre: KEVIN, supervisor: 'Sin supervisor', flag: 'capacitación, examen, firma' },
    { nombre: KEVIN, supervisor: 'Francisco Campos', flag: '' }
  ]);
  assert.equal(registros.length, 1);
  assert.equal(registros[0].supervisor, 'Francisco Campos');
  assert.equal(duplicados.length, 1);
  assert.ok(
    duplicados[0].diferencias.some((d) => d.startsWith('supervisor:')),
    'el log debe avisar del cambio de supervisor'
  );
});

prueba('prepararRegistros: un supervisor real nunca se pisa por "Sin supervisor"', () => {
  // Orden inverso: la buena primero. El valor bueno debe conservarse.
  const { registros } = prepararRegistros([
    { nombre: KEVIN, supervisor: 'Francisco Campos' },
    { nombre: KEVIN, supervisor: 'Sin supervisor' }
  ]);
  assert.equal(registros.length, 1);
  assert.equal(registros[0].supervisor, 'Francisco Campos');
});

prueba('prepararRegistros: dos "Sin supervisor" quedan como "Sin supervisor"', () => {
  const { registros } = prepararRegistros([
    { nombre: 'Nueva Sin Datos', supervisor: 'Sin supervisor' },
    { nombre: 'Nueva Sin Datos', supervisor: 'Sin supervisor' }
  ]);
  assert.equal(registros.length, 1);
  assert.equal(registros[0].supervisor, 'Sin supervisor');
});

prueba('flujo completo: el registro de Kevin conserva supervisor y pendientes', () => {
  // Reproduce el cruce de index.js: mapa de supervisores + tabla "Su equipo".
  const { porNombre } = prepararSupervisores([FILA_A_MEDIO_CREAR, FILA_BUENA]);
  const supervisor = porNombre.get(claveDe(KEVIN)) || 'Sin supervisor';

  const { registros } = prepararRegistros([
    { nombre: KEVIN, fuente: 'Francisco', horas_aprobadas: '0', en_espera_qc: '0', no_aprobadas: '0', supervisor, flag: 'capacitación, examen, firma' }
  ]);
  assert.equal(registros[0].supervisor, 'Francisco Campos');
  assert.equal(registros[0].flag, 'capacitación, examen, firma');
});

console.log(`\n${pasadas} prueba(s) correcta(s)${process.exitCode ? ' — hay fallos ❌' : ' ✅'}`);
