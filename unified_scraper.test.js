const assert = require('assert');

process.env.SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.SUPABASE_KEY = 'test-key';
process.env.EMPOWER_EMAIL = 'test@example.com';
process.env.EMPOWER_PASS = 'test-password';

const { numeroLocal, parsearDetalleCalidad } = require('./unified_scraper');

const ficha = {
  data_id: 'persona-1',
  nombre: 'Jesus Rodriguez Rodriguez',
  empresa: '+58Cars',
  feedback_titulo: null,
};

const parsed = parsearDetalleCalidad({
  avisos: [{
    titulo: 'Cámara mal puesta',
    lo_que_pide_cliente: 'Ponte la cámara en la cabeza, graba en primera persona y revisa que se vean tus manos y la tarea.',
  }],
  cuentas: [{
    etiqueta: 'Cuenta actual',
    es_actual: true,
    estado: 'Activa',
    metricas: [
      '39,4 h subidas',
      '20,4 h aceptadas',
      '19,0 h pendientes',
      '0,0 h rechazadas',
      '0 % rechazado',
      '0 rechazos en 14 días',
      'última actividad 28 oct, 19:39',
    ],
  }],
}, ficha);

assert.strictEqual(numeroLocal('18,8 h'), 18.8);
assert.strictEqual(parsed.feedback_titulo, 'Cámara mal puesta');
assert.strictEqual(parsed.lo_que_pide_cliente, 'Ponte la cámara en la cabeza, graba en primera persona y revisa que se vean tus manos y la tarea.');
assert.strictEqual(parsed.feedback_detalles.length, 1);
assert.deepStrictEqual(parsed.cuentas[0], {
  data_id: 'persona-1',
  cuenta_key: '58cars:cuenta actual:0',
  empresa: '+58Cars',
  etiqueta: 'Cuenta actual',
  es_actual: true,
  estado: 'Activa',
  horas_subidas: 39.4,
  horas_aceptadas: 20.4,
  horas_pendientes: 19,
  horas_rechazadas: 0,
  porcentaje_rechazado: '0 %',
  rechazos_14d: 0,
  ultima_actividad: '28 oct, 19:39',
});

console.log('Calidad detail parsing tests passed');
