// Pruebas de asignar_supervisores.js — ejecutar con: npm run test:asignar
// Levanta un servidor local que sirve fixtures/dashboard_test.html, corre el
// SCRIPT REAL contra ese fixture (sin tocar EmpowerLink ni Supabase para
// escribir) y verifica a quién se le cambió el supervisor y con qué UUID.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');

const FIXTURE = path.join(__dirname, 'fixtures', 'dashboard_test.html');

// UUIDs reales del dropdown (tomados del dashboard)
const UUID = {
  carian: 'e41c81e4-672b-4ff2-9093-930636768547',
  daniela: '1be0235b-c81d-4287-8df5-88142c89abf3',
  doris: '3f844541-cb83-4111-9935-55bcdd20d745',
  francisco: '894ec105-7a57-4637-8440-e43f43cbe5a7',
  gledys: '6c9a4e2b-1d77-4f30-9a55-0b7e2c8d41fa'
};

const ID = {
  albany: '0ed3d9fd-17ee-41d3-8596-cbc5333839ae',
  anixela: '1dd79f25-fa23-40a0-b1b6-f06b03e7d50a',
  luisDiaz: '47d17e1d-a939-47b6-b95c-a48bd74dcc38',
  melissa: '2cf20e96-5a71-4fd3-aebe-799d03cf3d47',
  mariangel: 'cedd410e-e57c-45e5-8544-4e5c128c1c07',
  waleska: '07c9bbdc-97ea-4db5-b263-551c5897dffa',
  kevin: 'e97128a3-a74c-4772-8d0f-1d4c98c90ff1',
  // Segunda cuenta de Kevin en el portal: existe pero no terminó sus pasos.
  kevinDuplicado: 'a1b2c3d4-0000-4000-8000-00000000kevin',
  alejandra: '7d1a3095-ebfc-4929-bd06-cf7ffb730ce9',
  asesor001: '453de1c7-3680-4632-a2ff-a583bc9950c8',
  roger: '77e8c47b-695f-4a95-88b1-c1d103c4f7b2',
  yajaira: '5f0b8d31-9c47-4e62-b3a8-27d4e1f0a95c'
};

const cambios = [];   // { personaId, supervisorId } recibidos del fixture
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

// Cambios recibidos para una persona (normalmente 0 o 1)
function cambiosDe(personaId) {
  return cambios.filter((c) => c.personaId === personaId).map((c) => c.supervisorId);
}

// --- Servidor de prueba: sirve el fixture y colecciona los cambios ---
function levantarServidor() {
  return new Promise((resolve) => {
    const servidor = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/__cambios') {
        let cuerpo = '';
        req.on('data', (trozo) => (cuerpo += trozo));
        req.on('end', () => {
          try {
            cambios.push(JSON.parse(cuerpo));
          } catch (e) { /* ignorar */ }
          res.writeHead(204).end();
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(FIXTURE));
    });
    servidor.listen(0, '127.0.0.1', () => resolve(servidor));
  });
}

// --- Corre el script real contra el fixture ---
function correrScript(url) {
  return new Promise((resolve, reject) => {
    const hijo = spawn(process.execPath, ['asignar_supervisores.js'], {
      cwd: __dirname,
      env: { ...process.env, EMPOWER_URL: url, DRY_RUN: '' },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let salida = '';
    hijo.stdout.on('data', (t) => (salida += t.toString()));
    hijo.stderr.on('data', (t) => (salida += t.toString()));
    hijo.on('error', reject);
    hijo.on('close', (codigo) => resolve({ codigo, salida }));
  });
}

async function main() {
  const servidor = await levantarServidor();
  const url = `http://127.0.0.1:${servidor.address().port}/`;

  console.log(`→ Corriendo el script real contra el fixture (${url})...`);
  const { codigo, salida } = await correrScript(url);

  // Esperar un momento a que lleguen los últimos POST del fixture
  await new Promise((r) => setTimeout(r, 1500));
  servidor.close();

  const lineas = salida.trim().split('\n');
  console.log('--- salida del script ---');
  console.log(lineas.slice(-8).join('\n'));
  console.log('-------------------------');

  prueba('el script termina sin errores', () => {
    assert.equal(codigo, 0, `terminó con código ${codigo}`);
  });

  prueba('asigna Daniela Paez a Albany Acosta (Sin supervisor + fuente Daniela)', () => {
    assert.deepEqual(cambiosDe(ID.albany), [UUID.daniela]);
  });

  prueba('asigna Francisco Campos a Anixela (Sin supervisor + fuente Francisco)', () => {
    assert.deepEqual(cambiosDe(ID.anixela), [UUID.francisco]);
  });

  prueba('asigna Carian Silvera a Luis Diaz (Sin supervisor + fuente Carian)', () => {
    assert.deepEqual(cambiosDe(ID.luisDiaz), [UUID.carian]);
  });

  prueba('asigna Gledys Reyes a Yajaira (Sin supervisor + fuente Gledys)', () => {
    assert.deepEqual(cambiosDe(ID.yajaira), [UUID.gledys]);
  });

  prueba('asigna Daniela Paez a Melissa (Sin supervisor + fuente desconocida)', () => {
    assert.deepEqual(cambiosDe(ID.melissa), [UUID.daniela]);
  });

  prueba('NO toca a Mariangel (descalificada que ya está Sin supervisor)', () => {
    assert.deepEqual(cambiosDe(ID.mariangel), []);
  });

  prueba('NO toca a Waleska (descalificada que ya está Sin supervisor)', () => {
    assert.deepEqual(cambiosDe(ID.waleska), []);
  });

  prueba('NO toca a Kevin (descalificado QUE YA TENÍA supervisor: no se le quita)', () => {
    assert.deepEqual(cambiosDe(ID.kevin), []);
  });

  prueba('NO toca el duplicado de Kevin (cuenta a medio crear, sin pasos)', () => {
    // Regresión del bug: el portal lista dos filas de Kevin.  El plan debe
    // quedarse con la que tiene supervisor, no con la que dice "Aún no ha
    // terminado sus pasos", y jamás escribirle un supervisor nuevo.
    assert.deepEqual(cambiosDe(ID.kevinDuplicado), []);
  });

  prueba('el duplicado de Kevin no genera ningún cambio con su nombre', () => {
    const porNombre = cambios.filter((c) => c.personaId === ID.kevinDuplicado);
    assert.equal(porNombre.length, 0, 'la cuenta a medio crear nunca debe escribirse');
  });

  prueba('NO toca a Alejandra (ya tenía supervisor asignado)', () => {
    assert.deepEqual(cambiosDe(ID.alejandra), []);
  });

  prueba('NO toca a Asesor Comercial 001 (ya tenía supervisor asignado)', () => {
    assert.deepEqual(cambiosDe(ID.asesor001), []);
  });

  prueba('NO toca a Roger (ya tenía supervisor asignado)', () => {
    assert.deepEqual(cambiosDe(ID.roger), []);
  });

  prueba('en total hace 5 cambios: sólo asignaciones, ningún reset', () => {
    assert.equal(cambios.length, 5, `llegaron ${cambios.length} cambios`);
  });

  prueba('ningún cambio escribe el valor vacío (nadie queda Sin supervisor)', () => {
    const vacios = cambios.filter((c) => c.supervisorId === '' || c.supervisorId == null);
    assert.equal(vacios.length, 0, `se escribieron ${vacios.length} valor(es) vacíos`);
  });

  console.log(`\n${pasadas} prueba(s) correcta(s)${process.exitCode ? ' — hay fallos ❌' : ' ✅'}`);
}

main().catch((e) => {
  console.error('Error fatal en las pruebas:', e);
  process.exit(1);
});

