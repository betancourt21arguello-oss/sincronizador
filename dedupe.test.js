// Pruebas de dedupe.js — ejecutar con: npm test
// Sin dependencias externas: usa el runner simple de abajo + assert de Node.
const assert = require('node:assert/strict');
const {
  CAMPOS,
  CAMPOS_BUZON,
  CAMPOS_BOOL,
  CAMPOS_TODOS,
  limpiar,
  claveDe,
  esSinSupervisor,
  calcularEstado,
  nombresInactivos,
  tienePasosPendientes,
  puntuarAsignacion,
  elegirAsignacion,
  prepararSupervisores,
  prepararBuzones,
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
  // Se compara solo lo que venía: los campos nuevos se rellenan vacíos/false.
  const { nombre, ...resto } = registros[0];
  assert.equal(nombre, entrada[0].nombre);
  for (const campo of Object.keys(entrada[0])) {
    if (campo === 'nombre') continue;
    assert.equal(resto[campo], entrada[0][campo], `cambió ${campo}`);
  }
  assert.equal(resto.correo_institucional, '');
  assert.equal(resto.buzon_creado, false);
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
    flag: 'datos bancarios',        // estaba vacío -> se completa
    // Campos de la RPC de buzones: ninguna de las dos filas los traía
    correo_institucional: '',
    participante_id: '',
    head_mount: '',
    que_falta: '',
    buzon_creado: false,
    clave_lista: false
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
  assert.deepEqual(Object.keys(registros[0]).sort(), ['nombre', ...CAMPOS_TODOS].sort());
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

// =============================================================================
// Datos de la RPC de buzones: correo institucional, id real y onboarding
// =============================================================================
// La RPC `partner_buzones_de_mi_gente` trae datos que el DOM no muestra:
//   correo_institucional, participante_id, head_mount, que_falta,
//   buzon_creado y clave_lista.
// A diferencia del resto, trae el ID REAL (uuid) del participante: con él,
// dos cuentas del mismo nombre dejan de confundirse.

const FILA_CON_BUZON = {
  nombre: 'Albany Acosta',
  participante_id: '0ed3d9fd-17ee-41d3-8596-cbc5333839ae',
  correo_institucional: 'albany.acosta@empowerlinkbpo.net',
  head_mount: 'entregado',
  que_falta: 'listo',
  buzon_creado: true,
  clave_lista: true
};
const FILA_SIN_BUZON = {
  nombre: 'Ana Izquierdo',
  participante_id: 'ae0361bf-4ffa-4770-8fd9-142c5fe1b701',
  correo_institucional: '',
  head_mount: 'por_enviar',
  que_falta: 'su correo corporativo se esta creando',
  buzon_creado: false,
  clave_lista: false
};

prueba('prepararBuzones: guarda el correo institucional por persona', () => {
  const { porNombre, sinNombre } = prepararBuzones([FILA_CON_BUZON]);
  const fila = porNombre.get(claveDe('Albany Acosta'));
  assert.equal(fila.correo_institucional, 'albany.acosta@empowerlinkbpo.net');
  assert.equal(fila.participante_id, '0ed3d9fd-17ee-41d3-8596-cbc5333839ae');
  assert.equal(sinNombre, 0);
});

prueba('prepararBuzones: una persona sin buzón conserva su estado real', () => {
  const { porNombre } = prepararBuzones([FILA_SIN_BUZON]);
  const fila = porNombre.get(claveDe('Ana Izquierdo'));
  assert.equal(fila.correo_institucional, '');
  assert.equal(fila.buzon_creado, false);
  assert.equal(fila.clave_lista, false);
});

prueba('prepararBuzones: duplicados por nombre y cuenta incompleta', () => {
  // Mismo nombre, dos cuentas: la real tiene buzón, la otra quedó a medio crear.
  const { porNombre, duplicados } = prepararBuzones([
    { ...FILA_SIN_BUZON, nombre: 'Albany Acosta' },   // cuenta a medio crear, sin buzón
    { ...FILA_CON_BUZON }                            // cuenta real, con buzón
  ]);
  assert.equal(porNombre.get(claveDe('Albany Acosta')).correo_institucional, 'albany.acosta@empowerlinkbpo.net');
  assert.equal(duplicados.length, 1);
  assert.equal(duplicados[0].correo, 'albany.acosta@empowerlinkbpo.net');
});

prueba('prepararRegistros: los 6 campos de la RPC llegan al payload', () => {
  const { registros } = prepararRegistros([{ nombre: 'Albany Acosta', ...FILA_CON_BUZON }]);
  const r = registros[0];
  assert.equal(r.correo_institucional, 'albany.acosta@empowerlinkbpo.net');
  assert.equal(r.participante_id, '0ed3d9fd-17ee-41d3-8596-cbc5333839ae');
  assert.equal(r.head_mount, 'entregado');
  assert.equal(r.que_falta, 'listo');
  assert.equal(r.buzon_creado, true);
  assert.equal(r.clave_lista, true);
});

prueba('prepararRegistros: los booleanos son booleanos, no texto "false"', () => {
  const { registros } = prepararRegistros([{ nombre: 'Ana Izquierdo', ...FILA_SIN_BUZON }]);
  const r = registros[0];
  assert.equal(r.buzon_creado, false);
  assert.equal(r.clave_lista, false);
  assert.notEqual(r.buzon_creado, 'false'); // no debe ser la cadena
});

prueba('prepararRegistros: el correo de la cuenta buena gana al vacío', () => {
  // Nombre repetido: la cuenta a medio crear llega sin correo, la real con él.
  // El primero no vacío debe ser el bueno.
  const { registros } = prepararRegistros([
    { nombre: 'Ana Izquierdo', ...FILA_SIN_BUZON },
    { nombre: 'Ana Izquierdo', correo_institucional: 'ana.izquierdo@empowerlinkbpo.net', participante_id: 'x', buzon_creado: true, clave_lista: true }
  ]);
  assert.equal(registros.length, 1);
  assert.equal(registros[0].correo_institucional, 'ana.izquierdo@empowerlinkbpo.net');
  assert.equal(registros[0].buzon_creado, true);
});

prueba('prepararRegistros: un id/correo bueno no se pisa con uno vacío', () => {
  const { registros } = prepararRegistros([
    { nombre: 'Ana Izquierdo', correo_institucional: 'ana@empowerlinkbpo.net', participante_id: 'abc' },
    { nombre: 'Ana Izquierdo', correo_institucional: '', participante_id: '' }
  ]);
  assert.equal(registros[0].correo_institucional, 'ana@empowerlinkbpo.net');
  assert.equal(registros[0].participante_id, 'abc');
});

prueba('flujo completo: DOM + RPC se cruzan y el id real gana', () => {
  // Reproduce index.js: equipo del DOM cruzado con las filas de la RPC.
  const rpcFilas = [FILA_CON_BUZON, FILA_SIN_BUZON];
  const { porNombre } = prepararBuzones(rpcFilas);

  const equipoDom = [
    { nombre: 'Albany Acosta', fuente: 'Daniela', horas_aprobadas: '2' },
    { nombre: 'Ana Izquierdo', fuente: 'Francisco', horas_aprobadas: '0' }
  ];

  const registros = equipoDom.map((m) => {
    const b = porNombre.get(limpiar(m.nombre).toLocaleLowerCase()) || {};
    return {
      nombre: m.nombre,
      fuente: m.fuente,
      horas_aprobadas: m.horas_aprobadas,
      supervisor: 'Sin supervisor',
      flag: '',
      correo_institucional: b.correo_institucional || '',
      participante_id: b.participante_id || '',
      head_mount: b.head_mount || '',
      que_falta: b.que_falta || '',
      buzon_creado: b.buzon_creado === true,
      clave_lista: b.clave_lista === true
    };
  });

  const { registros: filas } = prepararRegistros(registros);
  const albany = filas.find((f) => f.nombre === 'Albany Acosta');
  const ana = filas.find((f) => f.nombre === 'Ana Izquierdo');
  assert.equal(albany.correo_institucional, 'albany.acosta@empowerlinkbpo.net');
  assert.equal(albany.clave_lista, true);
  assert.equal(ana.correo_institucional, '');
  assert.equal(ana.buzon_creado, false);
});

// =============================================================================
// Estado: 'inactivo' para quien aparece sin supervisor
// =============================================================================

prueba('calcularEstado: sin supervisor devuelve "inactivo"', () => {
  assert.equal(calcularEstado('Sin supervisor'), 'inactivo');
  assert.equal(calcularEstado('sin supervisor'), 'inactivo');   // sin mayúsculas
  assert.equal(calcularEstado('  Sin Supervisor  '), 'inactivo'); // con espacios
  assert.equal(calcularEstado(''), 'inactivo');                  // vacío = sin dato
  assert.equal(calcularEstado(undefined), 'inactivo');
  assert.equal(calcularEstado(null), 'inactivo');
});

prueba('calcularEstado: con supervisor real devuelve null (NO TOCAR)', () => {
  // null y no 'activo' a propósito: la columna `estado` también la edita el
  // usuario a mano ("en proceso", "debe entregar headmount") y el scraper no
  // debe pisar esos valores.
  assert.equal(calcularEstado('Francisco Campos'), null);
  assert.equal(calcularEstado('Daniela Paez'), null);
  assert.equal(calcularEstado('Carian Silvera'), null);
});

prueba('nombresInactivos: lista solo a quien no tiene supervisor', () => {
  const salida = nombresInactivos([
    { nombre: 'Albany Acosta', supervisor: 'Sin supervisor' },
    { nombre: 'Roger Mendez', supervisor: 'Francisco Campos' },
    { nombre: 'Ana Izquierdo', supervisor: 'Sin supervisor' },
    { nombre: 'Luis Diaz', supervisor: 'Carian Silvera' }
  ]);
  assert.deepEqual(salida, ['Albany Acosta', 'Ana Izquierdo']);
});

prueba('nombresInactivos: no repite ni deja pasar nombres vacíos', () => {
  const salida = nombresInactivos([
    { nombre: 'Albany Acosta', supervisor: 'Sin supervisor' },
    { nombre: '  albany   ACOSTA  ', supervisor: 'Sin supervisor' }, // mismo nombre
    { nombre: '   ', supervisor: 'Sin supervisor' },               // sin nombre
    { nombre: undefined, supervisor: 'Sin supervisor' }
  ]);
  assert.deepEqual(salida, ['Albany Acosta']);
});

prueba('nombresInactivos: el supervisor bueno gana y NO se marca inactivo', () => {
  // Caso real: el dashboard lista dos veces a la misma persona, una con
  // supervisor real y otra a medio crear.  El lote que llega a Supabase ya
  // viene fusionado (dedupe.js), así que con el supervisor bueno no se marca.
  const { registros } = prepararRegistros([
    { nombre: KEVIN, supervisor: 'Sin supervisor' },
    { nombre: KEVIN, supervisor: 'Francisco Campos' }
  ]);
  assert.deepEqual(nombresInactivos(registros), []);
});

prueba('flujo completo: los sin supervisor salen marcados y los demás no', () => {
  const registros = prepararRegistros([
    { nombre: 'Albany Acosta', supervisor: 'Sin supervisor' },
    { nombre: 'Roger Mendez', supervisor: 'Francisco Campos' },
    { nombre: 'Kevin Eduardo Ledezma Ortega', supervisor: 'Sin supervisor' },
    { nombre: 'Kevin Eduardo Ledezma Ortega', supervisor: 'Sin supervisor' }
  ]).registros;

  const salida = nombresInactivos(registros);
  assert.equal(salida.length, 2);
  assert.ok(salida.includes('Albany Acosta'));
  assert.ok(salida.includes(KEVIN));
  assert.ok(!salida.includes('Roger Mendez'));
});

prueba('nombresInactivos: un lote vacío o sin inactivos no rompe nada', () => {
  assert.deepEqual(nombresInactivos([]), []);
  assert.deepEqual(nombresInactivos(undefined), []);
  assert.deepEqual(nombresInactivos([{ nombre: 'Roger Mendez', supervisor: 'Francisco Campos' }]), []);
});

console.log(`\n${pasadas} prueba(s) correcta(s)${process.exitCode ? ' — hay fallos ❌' : ' ✅'}`);
