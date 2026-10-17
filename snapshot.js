// Script de snapshot diario: equipo_empowerlink → equipo_snapshot
// Se ejecuta fuera del scraper principal (ej. vía GitHub Actions a las 8 PM VZ)
//
// Si pg_cron está disponible en Supabase, este script NO es necesario —
// la función SQL take_equipo_snapshot() se ejecuta dentro de la DB.
// Este script es un respaldo para planes que no tienen pg_cron.
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('❌ Faltan variables de entorno (SUPABASE_URL / SUPABASE_KEY).');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

/**
 * Toma un snapshot del estado actual de equipo_empowerlink y lo inserta
 * en equipo_snapshot con la fecha de Caracas.
 * Es idempotente: si ya existe un snapshot para hoy, no duplica filas.
 */
async function tomarSnapshot() {
  console.log('→ Tomando snapshot de equipo_empowerlink...');

  // 1. Leer todos los registros actuales
  const { data: equipos, error: errRead } = await supabase
    .from('equipo_empowerlink')
    .select('nombre, horas_aprobadas, en_espera_qc, no_aprobadas, supervisor, flag');

  if (errRead) {
    console.error('❌ Error al leer equipo_empowerlink:', errRead.message);
    process.exit(1);
  }

  if (!equipos || equipos.length === 0) {
    console.warn('⚠️ equipo_empowerlink está vacío. No se insertará snapshot.');
    return;
  }

  // 2. Calcular la fecha de Caracas (UTC-4) en Node
  //    Venezuela no observa DST, por lo que el offset es siempre -4h.
  //    Se usa Intl.DateTimeFormat con la zona horaria IANA para evitar
  //    errores manuales de offset.  El locale 'en-CA' produce formato ISO
  //    (YYYY-MM-DD) directamente.
  const fecha = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

  // 3. Mapear a filas de snapshot
  const snapshots = equipos.map((e) => ({
    fecha,
    nombre: e.nombre,
    horas_aprobadas: e.horas_aprobadas,
    en_espera_qc: e.en_espera_qc,
    no_aprobadas: e.no_aprobadas,
    supervisor: e.supervisor,
    // La tabla actual guarda los pendientes en `flag`.
    estado: e.flag,
  }));

  // 4. Upsert idempotente (onConflict fecha+nombre) → no duplica el mismo día
  const { error: errUpsert } = await supabase
    .from('equipo_snapshot')
    .upsert(snapshots, { onConflict: 'fecha,nombre' });

  if (errUpsert) {
    console.error('❌ Error al insertar snapshots:', errUpsert.message);
    process.exit(1);
  }

  console.log(`✅ Snapshot completado: ${snapshots.length} filas para el ${fecha}`);
}

module.exports = { tomarSnapshot };

if (require.main === module) {
  tomarSnapshot().catch((e) => {
    console.error('❌ Error fatal:', e.message);
    process.exit(1);
  });
}
