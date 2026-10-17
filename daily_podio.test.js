const assert = require('assert');
const {
  parsearRectTitle,
  prepararFilasDailyPodio,
  ajustarAnioVentana,
  obtenerHoyCaracas,
  parsearNotaPeriodo,
  parsearAriaSparkline,
  MESES
} = require('./daily_podio_parser');

console.log('🧪 Ejecutando pruebas unitarias para daily_podio...');

// Test 1: Mapeo de meses
assert.strictEqual(MESES.sep, 9, 'sep debe ser mes 9');
assert.strictEqual(MESES.dic, 12, 'dic debe ser mes 12');
assert.strictEqual(MESES.ene, 1, 'ene debe ser mes 1');

// Test 2: parsearRectTitle estándar
const r1 = parsearRectTitle('sáb 26 sep: 0,0 h', 2026);
assert.deepStrictEqual(r1, { fecha: '2026-09-26', horas: 0 });

const r2 = parsearRectTitle('vie 25 sep: 11,7 h', 2026);
assert.deepStrictEqual(r2, { fecha: '2026-09-25', horas: 11.7 });

const r3 = parsearRectTitle('mié 23 sep: 0,5 h', 2026);
assert.deepStrictEqual(r3, { fecha: '2026-09-23', horas: 0.5 });

const r4 = parsearRectTitle('dom 13 sep: 2,4 h', 2026);
assert.deepStrictEqual(r4, { fecha: '2026-09-13', horas: 2.4 });

// Test 3: Caracteres con tilde y variaciones
const r5 = parsearRectTitle('miércoles 16 sep: 1,5 h', 2026);
assert.deepStrictEqual(r5, { fecha: '2026-09-16', horas: 1.5 });

// Test 4: Entrada inválida o corrupta
assert.strictEqual(parsearRectTitle(''), null);
assert.strictEqual(parsearRectTitle(null), null);
assert.strictEqual(parsearRectTitle('texto sin horas ni dos puntos'), null);

// Test 5: prepararFilasDailyPodio con datos simulados del DOM
const mockItems = [
  {
    nombre: 'Arianna Jose Suarez Silva',
    horas_por_dia: '0,0 h',
    frente_al_resto: '0,0 veces la mediana',
    clasificacion: 'Bajo el resto',
    sparkline_titles: [
      'dom 13 sep: 0,0 h',
      'lun 14 sep: 0,0 h',
      'vie 25 sep: 0,0 h',
      'sáb 26 sep: 0,0 h'
    ]
  },
  {
    nombre: 'Brandy Yuleixy Cudris Álvarez',
    horas_por_dia: '1,7 h',
    frente_al_resto: '124,2 veces la mediana',
    clasificacion: '',
    sparkline_titles: [
      'dom 13 sep: 0,0 h',
      'lun 14 sep: 2,5 h',
      'vie 25 sep: 11,7 h',
      'sáb 26 sep: 0,0 h'
    ]
  }
];

const filas = prepararFilasDailyPodio(mockItems, 2026);
assert.strictEqual(filas.length, 8, 'Debe haber 8 filas (4 por persona)');

const filaBrandy = filas.find(f => f.nombre === 'Brandy Yuleixy Cudris Álvarez' && f.fecha === '2026-09-25');
assert.ok(filaBrandy, 'Debe existir registro para Brandy el 25 sep');
assert.strictEqual(filaBrandy.horas_del_dia, 11.7);
assert.strictEqual(filaBrandy.horas_por_dia, '1,7 h');
assert.strictEqual(filaBrandy.frente_al_resto, '124,2 veces la mediana');
assert.strictEqual(filaBrandy.clasificacion, null);

const filaArianna = filas.find(f => f.nombre === 'Arianna Jose Suarez Silva' && f.fecha === '2026-09-26');
assert.ok(filaArianna, 'Debe existir registro para Arianna');
assert.strictEqual(filaArianna.clasificacion, 'Bajo el resto');
assert.strictEqual(filaArianna.horas_del_dia, 0);

// Test 6: Deduplicación si una persona y fecha viene repetida en el mismo lote
const mockConDuplicados = [
  {
    nombre: 'Arianna Jose Suarez Silva',
    horas_por_dia: '0,0 h',
    frente_al_resto: '0,0 veces la mediana',
    clasificacion: 'Bajo el resto',
    sparkline_titles: [
      'sáb 26 sep: 0,0 h',
      'sáb 26 sep: 0,0 h' // duplicado
    ]
  }
];
const filasDedup = prepararFilasDailyPodio(mockConDuplicados, 2026);
assert.strictEqual(filasDedup.length, 1, 'Debe deduplicar (fecha, nombre) en memoria');

// Test 7: ajuste de año cuando la ventana de 14 días cruza el 1 de enero
assert.strictEqual(ajustarAnioVentana('2027-12-30', '2027-01-03'), '2026-12-30',
  'Una fecha futura respecto a hoy debe retroceder un año');
assert.strictEqual(ajustarAnioVentana('2027-01-03', '2027-01-03'), '2027-01-03',
  'La fecha de hoy no debe modificarse');
assert.strictEqual(ajustarAnioVentana('2027-01-02', '2027-01-03'), '2027-01-02',
  'Una fecha pasada no debe modificarse');

const filasEnero = prepararFilasDailyPodio([
  {
    nombre: 'Persona Cruce de Año',
    horas_por_dia: '1,0 h',
    frente_al_resto: '5,0 veces la mediana',
    clasificacion: '',
    sparkline_titles: [
      'mar 30 dic: 5,0 h',
      'mié 31 dic: 2,0 h',
      'jue 1 ene: 3,0 h',
      'vie 2 ene: 1,5 h',
      'sáb 3 ene: 0,5 h'
    ]
  }
], 2027, '2027-01-03');

const fechasEnero = filasEnero.map(f => f.fecha);
assert.deepStrictEqual(fechasEnero, [
  '2026-12-30',
  '2026-12-31',
  '2027-01-01',
  '2027-01-02',
  '2027-01-03'
], 'La ventana debe cruzar diciembre/enero correctamente');

// Test 8: obtenerHoyCaracas devuelve formato YYYY-MM-DD
const hoy = obtenerHoyCaracas(new Date('2026-09-26T12:00:00Z'));
assert.strictEqual(hoy, '2026-09-26', 'La fecha de Caracas debe formatearse YYYY-MM-DD');

// Test 9: parsearNotaPeriodo extrae el total histórico y su ventana variable
// (datos reales del sitio: la ventana NO siempre es 14 días)
assert.deepStrictEqual(parsearNotaPeriodo('0,7 h en 17 días'), { total: 0.7, dias: 17 });
assert.deepStrictEqual(parsearNotaPeriodo('1,3 h en 26 días'), { total: 1.3, dias: 26 });
assert.deepStrictEqual(parsearNotaPeriodo('0,0 h en 3 días'), { total: 0, dias: 3 });
assert.deepStrictEqual(parsearNotaPeriodo('4,8 h en 26 días'), { total: 4.8, dias: 26 });
assert.deepStrictEqual(parsearNotaPeriodo(''), { total: null, dias: null });
assert.deepStrictEqual(parsearNotaPeriodo(null), { total: null, dias: null });
assert.deepStrictEqual(parsearNotaPeriodo('sin números'), { total: null, dias: null });

// Test 10: parsearAriaSparkline extrae el total de la ventana y el mejor día
const ariaReal =
  '14 días, del 13 sep al 26 sep: 0,7 h en total, el mejor día 0,5 h. ' +
  'Día por día: 0,0; 0,0; 0,5; 0,0; 0,2;';
assert.deepStrictEqual(parsearAriaSparkline(ariaReal), { total: 0.7, mejor: 0.5, dias: 14 });
assert.deepStrictEqual(parsearAriaSparkline(''), { total: null, mejor: null, dias: null });
assert.deepStrictEqual(parsearAriaSparkline(null), { total: null, mejor: null, dias: null });

// Test 11: las columnas nuevas se calculan bien en cada fila
const itemsEnriquecidos = [
  {
    nombre: 'Maite Lorena Chacon Macias',
    nota: 'con el celular desde el 11 sep',
    horas_por_dia: '2,2 h',
    horas_nota: '35,0 h en 26 días',
    frente_al_resto: '163,4 veces la mediana',
    clasificacion: '',
    aria: '14 días, del 13 sep al 26 sep: 35,0 h en total, el mejor día 6,5 h. Día por día: ...',
    sparkline_titles: [
      'dom 13 sep: 2,2 h',
      'lun 14 sep: 0,0 h',
      'mar 15 sep: 4,5 h',
      'sáb 26 sep: 0,0 h'
    ]
  }
];

const filasEnriquecidas = prepararFilasDailyPodio(itemsEnriquecidos, 2026, '2026-09-26');
assert.strictEqual(filasEnriquecidas.length, 4);

const maite = filasEnriquecidas.find(f => f.fecha === '2026-09-15');
// Agregados reales de la ventana: 2,2 + 0 + 4,5 + 0 = 6,7 → promedio 1,675 → 1,68
assert.strictEqual(maite.suma_ventana_14d, 6.7, 'Debe sumar los días visibles');
assert.strictEqual(maite.promedio_ventana_14d, 1.68, 'Debe calcular el promedio de la ventana');
assert.strictEqual(maite.dias_con_produccion, 2, 'Debe contar solo los días con horas > 0');
// Datos del periodo que antes se perdían
assert.strictEqual(maite.periodo_dias, 26, 'Debe extraer la ventana del periodo');
assert.strictEqual(maite.periodo_total_horas, 35, 'Debe extraer el total del periodo');
assert.strictEqual(maite.total_14d, 35, 'Debe extraer el total de la ventana 14d del aria-label');
assert.strictEqual(maite.mejor_dia_14d, 6.5, 'Debe extraer el mejor día del aria-label');
assert.strictEqual(maite.nota_perfil, 'con el celular desde el 11 sep', 'Debe conservar la nota de perfil');

// El día en curso se marca como provisional; los días ya cerrados, no
assert.strictEqual(maite.es_provisional, false, 'Un día ya cerrado no es provisional');
const filaHoy = filasEnriquecidas.find(f => f.fecha === '2026-09-26');
assert.strictEqual(filaHoy.es_provisional, true, 'El día de hoy debe marcarse provisional');

// Test 12: sin nota de periodo ni aria, las columnas quedan en null sin romper
const filasSinExtras = prepararFilasDailyPodio([{
  nombre: 'Persona Sin Extras',
  horas_por_dia: '1,0 h',
  frente_al_resto: '2,0 veces la mediana',
  clasificacion: '',
  sparkline_titles: ['dom 13 sep: 1,0 h', 'lun 14 sep: 2,0 h']
}], 2026, '2026-09-26');
const p = filasSinExtras[0];
assert.strictEqual(p.periodo_dias, null, 'Sin nota de periodo debe quedar null');
assert.strictEqual(p.periodo_total_horas, null, 'Sin nota de periodo debe quedar null');
assert.strictEqual(p.total_14d, null, 'Sin aria-label debe quedar null');
assert.strictEqual(p.nota_perfil, null, 'Sin nota de perfil debe quedar null');
// Pero el mejor día se calcula de todos modos desde los títulos
assert.strictEqual(p.mejor_dia_14d, 2, 'El mejor día se calcula aunque no haya aria-label');
assert.strictEqual(p.suma_ventana_14d, 3, 'Debe seguir calculando la suma');
assert.strictEqual(p.promedio_ventana_14d, 1.5, 'Debe seguir calculando el promedio');

console.log('✅ Todas las pruebas de daily_podio pasaron correctamente.');
