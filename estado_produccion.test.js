const assert = require('node:assert/strict');
const { calcularEstadoProduccion } = require('./estado_produccion');

const casos = [
  ['con horas hoy se activa aunque sean menos de tres', { horasHoy: 0.25, horas7d: 0.25 }, 'activo'],
  ['con tres horas en siete días se activa', { horasHoy: 0, horas7d: 3 }, 'activo'],
  ['sin horas recientes pero con historial se inactiva', { horasHoy: 0, horas7d: 0, tieneHistorial: true, headMount: 'entregado' }, 'inactivo'],
  ['sin historial y con headmount entregado queda en proceso', { horasHoy: 0, horas7d: 0, headMount: 'Entregado' }, 'en proceso'],
  ['sin historial y sin headmount entregado queda aceptado', { horasHoy: 0, horas7d: 0, headMount: 'por_enviar' }, null],
  ['entre cero y tres horas sin producción hoy conserva el estado', { horasHoy: 0, horas7d: 2.5 }, undefined],
];

let fallas = 0;
for (const [nombre, datos, esperado] of casos) {
  try {
    assert.equal(calcularEstadoProduccion(datos), esperado);
    console.log(`OK ${nombre}`);
  } catch (error) {
    fallas++;
    console.error(`FALLO ${nombre}: ${error.message}`);
  }
}

if (fallas > 0) process.exitCode = 1;
else console.log(`${casos.length} casos correctos.`);
