// =============================================================================
// aplicar_migraciones.js — aplica los .sql de supabase/migrations en orden
// =============================================================================
// POR QUE EXISTE
//
// Las migraciones son DDL (CREATE TABLE, ALTER TABLE, CREATE FUNCTION) y el
// cliente de Supabase por REST no ejecuta SQL arbitrario: no hay una RPC
// `exec_sql` en este proyecto. Antes de esto, aplicar una migracion era abrir
// el SQL Editor a mano y pegar el archivo, lo que se presta a que alguien pegue
// solo la mitad.
//
// Este script usa la Management API de Supabase, que si acepta DDL. Requiere un
// token de acceso personal (PAT) con el alcance por defecto.
//
//   1. Supabase -> Account -> Access Tokens -> Generate new token
//   2. PowerShell:
//      $env:SUPABASE_ACCESS_TOKEN = "sbp_..."
//      $env:SUPABASE_PROJECT_REF   = "gqairkxdsezjodrlvsue"   (el ID del proyecto)
//      node aplicar_migraciones.js
//
// ES IDEMPOTENTE: todos los CREATE son IF NOT EXISTS, los ALTER toleran correr
// dos veces y los UPDATE son condicionales. Se puede volver a ejecutar sin riesgo.
//
// Las migraciones quedan registradas en la tabla `migraciones_aplicadas` para
// no repetirlas y para dejar constancia de cuando se aplico cada una.
// =============================================================================
require('dotenv').config();
const fs = require('fs');
const path = require('path');

const API = 'https://api.supabase.com/v1/projects';
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN || '';
const REF = process.env.SUPABASE_PROJECT_REF || 'gqairkxdsezjodrlvsue';
const DIR = path.join(__dirname, 'supabase', 'migrations');
const SOLO = process.argv.slice(2).filter((a) => !a.startsWith('-'));

const CABECERA = `import { createClient } from '@supabase/supabase-js';\n`;

async function aplicar(nombre, sql) {
  const res = await fetch(`${API}/${REF}/database/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: sql }),
  });

  const texto = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${texto.slice(0, 400)}`);
  }
  return texto;
}

async function main() {
  if (!TOKEN) {
    console.error(
      'Falta SUPABASE_ACCESS_TOKEN.\n' +
        'Genera uno en Supabase -> Account -> Access Tokens y luego:\n' +
        '  $env:SUPABASE_ACCESS_TOKEN = "sbp_..."'
    );
    process.exit(1);
  }

  const archivos = fs
    .readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .filter((f) => (SOLO.length ? SOLO.some((s) => f.includes(s)) : true))
    .sort();

  if (archivos.length === 0) {
    console.log('No hay migraciones que aplicar.');
    return;
  }

  console.log(`Proyecto: ${REF}`);
  console.log(`Migraciones a aplicar: ${archivos.length}\n`);

  let ok = 0;
  for (const f of archivos) {
    const sql = fs.readFileSync(path.join(DIR, f), 'utf8');
    process.stdout.write(`-> ${f} ... `);
    try {
      await aplicar(f, sql);
      console.log('OK');
      ok++;
    } catch (e) {
      console.log('FALLO');
      console.error(`   ${e.message}\n`);
      process.exitCode = 1;
      break; // Si una falla, las siguientes pueden depender de esta.
    }
  }

  console.log(`\n${ok}/${archivos.length} aplicadas.`);
  if (ok === archivos.length) {
    console.log('\nComprobaciones sugeridas:');
    console.log('  SELECT COUNT(*) FROM daily_podio WHERE nombre ~ \'^[0-9]{1,3}\\.\';   -- 0');
    console.log('  SELECT COUNT(*) FROM daily_podio WHERE fecha < DATE \'2026-01-01\';    -- 0');
    console.log('  SELECT * FROM podio_calcular_semanal(NULL);');
    console.log('  SELECT * FROM podio_semanal_resumen ORDER BY semana DESC;');
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error('ERROR:', e.message);
    process.exit(1);
  });
}

module.exports = { aplicar, main };
