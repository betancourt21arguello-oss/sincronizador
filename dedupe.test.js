// Pruebas de dedupe.js — ejecutar con: npm test
// Sin dependencias externas: usa el runner simple de abajo + assert de Node.
const assert = require('node:assert/strict');
const { CAMPOS, limpiar, prepararRegistros } = require('./dedupe');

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
    { nombre: 'Albany Acosta', fuente: 'Daniela', horas_aprobadas: '2', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '0' },
    { nombre: 'Moira Nazari Realza Pinto', fuente: 'Daniela', horas_aprobadas: '0', no_aprobadas: '0', supervisor: 'Carian Silvera', flag: 'datos bancarios' }
  ];
  const { registros, duplicados, sinNombre } = prepararRegistros(entrada);
  assert.equal(registros.length, 2);
  assert.deepEqual(duplicados, []);
  assert.equal(sinNombre, 0);
  assert.deepEqual(registros[0], entrada[0]);
});

prueba('fusiona nombres repetidos en un solo registro', () => {
  const { registros, duplicados } = prepararRegistros([
    { nombre: 'Albany Acosta', fuente: 'Daniela', horas_aprobadas: '2', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '0' },
    { nombre: 'Albany Acosta', fuente: 'Francisco', horas_aprobadas: '2', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '0' }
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
    { nombre: 'Jackelin Jerez', fuente: '', horas_aprobadas: '3', supervisor: '', flag: '' },
    { nombre: 'Jackelin Jerez', fuente: 'Daniela', horas_aprobadas: '9', supervisor: 'Carian Silvera', flag: 'datos bancarios' }
  ]);
  assert.deepEqual(registros[0], {
    nombre: 'Jackelin Jerez',
    fuente: 'Daniela',              // estaba vacío -> se completa
    horas_aprobadas: '3',           // ya tenía valor -> no se pisa
    no_aprobadas: '',
    supervisor: 'Carian Silvera',   // estaba vacío -> se completa
    flag: 'datos bancarios'         // estaba vacío -> se completa
  });
});

prueba('las filas solo llevan las columnas de la tabla', () => {
  const { registros } = prepararRegistros([
    { nombre: 'Albany Acosta', fuente: 'Daniela', extra: 'ignorado', horas_aprobadas: 2 }
  ]);
  assert.deepEqual(Object.keys(registros[0]).sort(), ['nombre', ...CAMPOS].sort());
  assert.equal(registros[0].extra, undefined);
  assert.equal(registros[0].horas_aprobadas, '2'); // números -> texto
});

prueba('un lote de 99 filas con repetidos queda sin nombres duplicados (seguro para el upsert)', () => {
  const entrada = [];
  for (let i = 1; i <= 89; i++) {
    entrada.push({ nombre: `Persona ${i}`, fuente: 'Daniela', horas_aprobadas: '0', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '' });
  }
  // 10 filas repetidas (mismo nombre ya presente y repetido entre sí)
  for (let i = 1; i <= 10; i++) {
    entrada.push({ nombre: `Persona ${i}`, fuente: 'Daniela', horas_aprobadas: '0', no_aprobadas: '0', supervisor: 'Doris Otalvaro', flag: '' });
  }
  assert.equal(entrada.length, 99);

  const { registros, duplicados } = prepararRegistros(entrada);
  assert.equal(registros.length, 89);
  assert.equal(new Set(registros.map((r) => r.nombre)).size, registros.length);
  assert.equal(duplicados.length, 10);
  assert.equal(duplicados.reduce((total, d) => total + d.veces, 0), 10);
});

console.log(`\n${pasadas} prueba(s) correcta(s)${process.exitCode ? ' — hay fallos ❌' : ' ✅'}`);
