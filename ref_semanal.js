// =============================================================================
// ref_semanal.js — contrasta el agregado semanal contra los totales del portal
// =============================================================================
// Usa las referencias que publica el portal para la semana que cierra el
// 27/09/2026 (ventana dom 20 -> dom 27). El objetivo es que la suma de 8 dias
// que sale de agregarPorSemana sea la MISMA que muestra el portal.
//
//   node ref_semanal.js
// =============================================================================
const { agregarPorSemana } = require('./podio_semanal');

// [fecha, horas] con null = el dia no existe en la referencia del portal.
const REFERENCIA = [
  {
    nombre: 'Diosmary',
    portal: 25.3,
    dias: [
      ['2026-09-20', 5.9], ['2026-09-21', 2.4], ['2026-09-22', 1.6], ['2026-09-23', 0.8],
      ['2026-09-24', 0.0], ['2026-09-25', 7.8], ['2026-09-26', 4.8], ['2026-09-27', 2.0],
    ],
  },
  {
    nombre: 'Maite',
    portal: 21.5,
    dias: [
      ['2026-09-20', 4.6], ['2026-09-21', 0.0], ['2026-09-22', 2.9], ['2026-09-23', 2.3],
      ['2026-09-24', 0.0], ['2026-09-25', 4.2], ['2026-09-26', 7.5], ['2026-09-27', null],
    ],
  },
  {
    nombre: 'Fihama',
    portal: 22.8,
    dias: [
      ['2026-09-20', 1.4], ['2026-09-21', 4.4], ['2026-09-22', 1.6], ['2026-09-23', 5.0],
      ['2026-09-24', 0.0], ['2026-09-25', 8.9], ['2026-09-26', 1.5], ['2026-09-27', 0.0],
    ],
  },
  {
    nombre: 'Brandy',
    portal: 25.7,
    dias: [
      ['2026-09-20', 1.9], ['2026-09-21', 0.0], ['2026-09-22', 4.0], ['2026-09-23', 4.1],
      ['2026-09-24', 0.0], ['2026-09-25', 11.7], ['2026-09-26', 4.0], ['2026-09-27', null],
    ],
  },
  {
    nombre: 'Lina',
    portal: 11.9,
    dias: [
      ['2026-09-20', 0.7], ['2026-09-21', 2.1], ['2026-09-22', 0.5], ['2026-09-23', 0.0],
      ['2026-09-24', 1.4], ['2026-09-25', 5.2], ['2026-09-26', 2.0], ['2026-09-27', null],
    ],
  },
  {
    nombre: 'Wendy',
    portal: 18.8,
    dias: [
      ['2026-09-20', 4.1], ['2026-09-21', 0.8], ['2026-09-22', 0.9], ['2026-09-23', 2.8],
      ['2026-09-24', 0.0], ['2026-09-25', 4.4], ['2026-09-26', 3.1], ['2026-09-27', 2.7],
    ],
  },
];

const SEMANA = '2026-09-27';

const filas = [];
for (const r of REFERENCIA) {
  for (const [fecha, h] of r.dias) {
    if (h === null) continue; // el portal no lista ese dia para esta persona
    filas.push({ fecha, nombre: r.nombre, horas_del_dia: h, horas_aprobadas_dia: h });
  }
}

const out = agregarPorSemana(filas).filter((a) => a.semana === SEMANA);
const porNombre = new Map(REFERENCIA.map((r) => [r.nombre, r]));

let ok = 0;
let total = 0;
console.log(`\n=== Semana que cierra ${SEMANA} (ventana de 8 dias) ===`);
for (const a of out) {
  const ref = porNombre.get(a.nombre);
  if (!ref) continue;
  total++;
  const dif = Math.abs(a.horas_producidas - ref.portal);
  const bien = dif <= 0.15;
  if (bien) ok++;
  console.log(
    `  ${a.nombre.padEnd(11)} portal=${String(ref.portal).padStart(5)}  ` +
      `supabase=${String(a.horas_producidas).padStart(6)}  ` +
      `${a.fecha_inicio} -> ${a.fecha_fin}  dias=${a.dias_registrados}  ` +
      `${bien ? 'OK' : 'DIFIERE ' + dif.toFixed(2)}`
  );
}
console.log(`\n  -> ${ok}/${total} coinciden con el portal\n`);
process.exit(ok === total ? 0 : 1);
