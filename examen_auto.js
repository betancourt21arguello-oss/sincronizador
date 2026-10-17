// Automatización de examen + firma para EmpowerLink BPO
// 1. Login con cada correo (asesor004..asesor012)
// 2. Marca las 7 lecciones "Lo entendí" y continúa al examen
// 3. Responde las 10 preguntas del examen (según el video que aparezca)
// 4. Continúa a la firma, acepta el consentimiento, firma en el canvas
// 5. PAUSA con readline para que el usuario ingrese el código OTP del correo
// 6. Cierra el contexto y pasa al siguiente correo
require('dotenv').config();
const readline = require('readline');
const { chromium } = require('playwright');

const BASE_URL = process.env.EMPOWER_URL || 'https://app.empowerlinkbpo.com';
const CLAVE = process.env.FORM_PASS || 'ByP2026$';
const DOCUMENTO = process.env.DOCUMENTO_FIRMA || '19276400';
const NOMBRE_FIRMA = process.env.NOMBRE_FIRMA || ''; // opcional: por si el nombre no viene precargado
const HEADLESS = process.env.HEADLESS === 'true';
const SOLO = process.env.SOLO || ''; // ej: SOLO=asesor004 para probar un solo correo

// --- Correos a procesar ---
const TARGET_CORREOS = [
  'asesor014@bypsolutionsbpo.com',
  'asesor015@bypsolutionsbpo.com',
  'asesor016@bypsolutionsbpo.com',
  'asesor017@bypsolutionsbpo.com',
  'asesor018@bypsolutionsbpo.com'
];
const CORREOS = SOLO
  ? TARGET_CORREOS.filter((email) => email === SOLO || email.split('@')[0] === SOLO)
  : TARGET_CORREOS;

// --- Respuestas correctas del examen (por nombre de archivo del video) ---
// La página deriva la razón con /mala-([a-z]+)/ sobre el archivo:
//   mala-camara.mp4 -> "camara", mala-luz.mp4 -> "luz", etc.
const RAZON_POR_VIDEO = {
  'mala-camara.mp4': 'camara',
  'mala-manos.mp4': 'manos',
  'mala-luz.mp4': 'luz',
  'mala-actuado.mp4': 'actuado',
  'mala-temblor.mp4': 'temblor'
};

// --- Cerrar el banner de cookies (Elfsight Cookie Consent) si aparece ---
async function cerrarCookies(page) {
  const banner = page.locator('#el-ck-banner');
  const visible = (await banner.count()) > 0 && (await banner.isVisible().catch(() => false));
  if (!visible) return;
  const btnAceptar = page.locator('#ck1-ok').first();
  if ((await btnAceptar.count()) > 0) {
    await btnAceptar.click({ timeout: 5000 }).catch(() => {});
  }
  await page
    .waitForFunction(
      () => {
        const b = document.querySelector('#el-ck-banner');
        return !b || b.offsetParent === null || getComputedStyle(b).display === 'none';
      },
      { timeout: 8000 }
    )
    .catch(() => {});
}

// --- Login en app.html y espera del redireccionamiento a capacitacion.html ---
async function login(page, email) {
  console.log(`→ Abriendo ${BASE_URL}/app.html ...`);
  await page.goto(`${BASE_URL}/app.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2000);
  await cerrarCookies(page);

  await page.locator('#email').waitFor({ state: 'visible', timeout: 30000 });
  await page.fill('#email', email);
  await page.fill('#password', CLAVE);
  console.log(`→ Iniciando sesión con ${email} ...`);
  await page.click('#btnLogin');

  // La app redirige sola según el paso de la cuenta: puede ir a capacitacion.html
  // (onboarding con las 7 lecciones), a examen.html (capacitación ya hecha) o
  // directamente a firma.html (capacitación y examen ya completados).
  try {
    await page.waitForURL(/capacitacion\.html|examen\.html|firma\.html/, { timeout: 25000 });
  } catch (e) {
    console.log('→ No redirigió solo; buscando botón "Continuar"...');
    const btn = page.locator('a:has-text("ontinuar"), button:has-text("ontinuar")').first();
    if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
      await btn.click({ timeout: 5000 }).catch(() => {});
      await page.waitForURL(/capacitacion\.html|examen\.html|firma\.html/, { timeout: 25000 }).catch(() => {});
    }
  }
  let destino = null;
  if (page.url().includes('examen.html')) destino = 'examen';
  else if (page.url().includes('capacitacion.html')) destino = 'capacitacion';
  else if (page.url().includes('firma.html')) destino = 'firma';
  if (!destino) {
    throw new Error(`No llegó a capacitacion.html/examen.html/firma.html (está en: ${page.url()}). Revisa el paso de onboarding de esta cuenta.`);
  }
  console.log(`✓ En ${destino}.html`);
  return destino;
}

// --- Marcar las 7 lecciones "Lo entendí" y continuar al examen ---
async function hacerCapacitacion(page) {
  await page.waitForSelector('button.lcheck', { timeout: 30000 });
  const checks = page.locator('button.lcheck');
  const total = await checks.count();
  console.log(`→ Marcando ${total} lecciones "Lo entendí"...`);
  for (let i = 0; i < total; i++) {
    const b = checks.nth(i);
    await b.scrollIntoViewIfNeeded();
    await b.click();
    await page.waitForTimeout(250);
  }
  // Verificar que quedaron todas marcadas (por si alguna no registró el click)
  const pendientes = await page.evaluate(
    () => document.querySelectorAll('.lesson:not(.done)').length
  );
  if (pendientes > 0) {
    console.log(`⚠ ${pendientes} lecciones sin marcar, reintentando...`);
    await page.evaluate(() => {
      document.querySelectorAll('.lesson:not(.done) .lcheck').forEach((b) => b.click());
    });
  }

  const continuar = page.locator('#continuar');
  await continuar.scrollIntoViewIfNeeded();
  await continuar.click();
  await page.waitForURL(/examen\.html/, { timeout: 30000 });
  console.log('✓ En examen.html');
}

// --- Reproducir el video de la pregunta y esperar que habiliten Buena/Mala ---
async function reproducirYHabilitar(page) {
  // 1er intento: play() programático (con --autoplay-policy no requiere gesto)
  await page.evaluate(() => {
    const v = document.querySelector('#quiz video');
    if (v) {
      v.muted = true;
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    }
  });

  const habilitado = async () =>
    page
      .waitForFunction(
        () => {
          const b = document.querySelector('#quiz .ch');
          return b && !b.disabled;
        },
        { timeout: 15000 }
      )
      .then(() => true)
      .catch(() => false);

  if (!(await habilitado())) {
    // Fallback: clic real sobre el video (gesto de usuario) y reintentar
    console.log('→ El play programático no habilitó los botones; haciendo clic en el video...');
    const vid = page.locator('#quiz video');
    await vid.scrollIntoViewIfNeeded();
    await vid.click({ timeout: 5000 }).catch(() => {});
    if (!(await habilitado())) {
      // Último recurso: botón "Reintentar" si el video falló al cargar
      const retry = page.locator('#vretry');
      if ((await retry.count()) > 0) {
        console.log('→ Video falló al cargar; pulsando "Reintentar"...');
        await retry.click().catch(() => {});
        await page.waitForTimeout(3000);
        await page.evaluate(() => {
          const v = document.querySelector('#quiz video');
          if (v) {
            v.muted = true;
            const p = v.play();
            if (p && p.catch) p.catch(() => {});
          }
        });
        if (!(await habilitado())) throw new Error('El video nunca habilitó los botones Buena/Mala.');
      } else {
        throw new Error('El video nunca habilitó los botones Buena/Mala.');
      }
    }
  }
}

// --- Obtener el nombre de archivo del video actual ---
async function videoActual(page) {
  return page.evaluate(() => {
    const s = document.querySelector('#quiz video source');
    const v = document.querySelector('#quiz video');
    const src = (s && s.getAttribute('src')) || (v && v.currentSrc) || '';
    return src.split('/').pop();
  });
}

// --- Responder UNA pregunta y avanzar ---
async function responderPregunta(page, numero) {
  await page.waitForSelector('#quiz video', { timeout: 30000 });
  const archivo = await videoActual(page);
  console.log(`   Pregunta ${numero}: video "${archivo}"`);

  await reproducirYHabilitar(page);

  const esBuena = /^buena/.test(archivo);
  if (esBuena) {
    await page.click('#quiz .ch[data-v="buena"]');
  } else {
    const razon = RAZON_POR_VIDEO[archivo] || 'camara';
    console.log(`     → Mala (razón: ${razon})`);
    await page.click('#quiz .ch[data-v="mala"]');
    await page.waitForSelector('#razonWrap .rop', { timeout: 10000 });
    await page.click(`#razonWrap .rop[data-c="${razon}"]`);
  }

  // Esperar feedback o, en la última pregunta, el resultado directamente.
  const cual = await page
    .waitForFunction(
      () => {
        if (document.querySelector('#fb.show')) return 'fb';
        if (document.querySelector('#result.show')) return 'result';
        return null;
      },
      { timeout: 25000 }
    )
    .then((h) => h.jsonValue())
    .catch(() => null);

  // Si la última respuesta mostró el resultado directamente, terminamos aquí.
  if (cual === 'result') {
    console.log('   Resultado del examen mostrado (última respuesta, sin feedback).');
    return true;
  }
  if (cual !== 'fb') {
    throw new Error('Ni feedback ni resultado aparecieron tras responder la pregunta.');
  }

  const textoBtn = (await page.locator('#qnext').textContent()) || '';
  const esUltima = textoBtn.includes('Ver resultado');
  await page.click('#qnext');

  if (esUltima) {
    await page.waitForSelector('#result.show', { timeout: 20000 });
    console.log('   Resultado del examen mostrado.');
  } else {
    // Esperar a que cargue la siguiente pregunta (el video cambia)
    const anterior = archivo;
    await page.waitForFunction(
      (prev) => {
        const quiz = document.getElementById('quiz');
        if (!quiz || quiz.style.display === 'none') return false;
        const s = document.querySelector('#quiz video source');
        const cur = s ? s.getAttribute('src') : '';
        return cur && cur.split('/').pop() !== prev;
      },
      anterior,
      { timeout: 20000 }
    );
  }
  return esUltima;
}

// --- Hacer todo el examen (10 preguntas) y entrar a firma.html ---
async function hacerExamen(page) {
  // Si la cuenta ya tiene el examen terminado, el quiz no está activo y se
  // muestra directamente el resultado con el enlace a la firma.
  const quizVisible = await page
    .waitForSelector('#quiz video', { timeout: 8000, state: 'visible' })
    .then(() => true)
    .catch(() => false);

  if (quizVisible) {
    for (let i = 1; i <= 10; i++) {
      const ultima = await responderPregunta(page, i);
      if (ultima) break;
    }
  } else {
    console.log('→ No hay quiz activo; el examen ya está terminado. Ir a la firma.');
  }

  // En el resultado: esperar el enlace "Continuar a la firma" (aparece tras guardar)
  console.log('→ Esperando enlace "Continuar a la firma"...');
  const irFirma = page.locator('#ractions a.rbtn.go[href*="firma"]');
  for (let intento = 1; intento <= 3; intento++) {
    const llego = await irFirma
      .waitFor({ state: 'visible', timeout: 45000 })
      .then(() => true)
      .catch(() => false);
    if (llego) break;

    // No llegó: leer el estado real del bloque de resultado para el log.
    const estado = await page.evaluate(() => {
      const txt = (id) => {
        const e = document.getElementById(id);
        return e ? e.textContent.trim() : null;
      };
      return {
        score: txt('rscore'),
        title: txt('rtitle'),
        text: txt('rtext'),
        acciones: (document.getElementById('ractions') || {}).innerHTML || ''
      };
    }).catch(() => null);
    console.log(`→ El enlace a firma no apareció (intento ${intento}). Estado: ${JSON.stringify(estado)}`);

    // Si el guardado falló ("No pudimos guardar tu resultado..."), la página
    // ofrece un botón "Reintentar" que vuelve a llamar a guardarAprobado().
    const reintentarGuardar = page.locator('#reintentarGuardar');
    if (await reintentarGuardar.isVisible().catch(() => false)) {
      console.log('→ Pulsando "Reintentar" del guardado...');
      await reintentarGuardar.click().catch(() => {});
      continue;
    }
    // Si se reprobó, no hay enlace a firma: se relanza el quiz.
    const reintentarExamen = page.locator('#retry');
    if (await reintentarExamen.isVisible().catch(() => false)) {
      throw new Error(`Examen reprobado (${estado && estado.score}); relanzar para reintentar.`);
    }
  }
  await irFirma.waitFor({ state: 'visible', timeout: 10000 });
  await irFirma.click();
  await page.waitForURL(/firma\.html/, { timeout: 30000 });
  console.log('✓ En firma.html');
}

// --- Dibujar una firma en el canvas con la API de mouse de Playwright ---
async function firmarCanvas(page) {
  const box = await page.locator('#sig').boundingBox();
  if (!box) throw new Error('No se encontró el canvas de firma (#sig).');
  const P = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

  // Trazo 1: rúbrica ondulada tipo firma
  const trazo1 = [
    P(0.14, 0.62), P(0.19, 0.30), P(0.25, 0.68), P(0.31, 0.32),
    P(0.37, 0.70), P(0.44, 0.38), P(0.52, 0.62), P(0.60, 0.34),
    P(0.67, 0.60), P(0.74, 0.40), P(0.82, 0.56)
  ];
  await page.mouse.move(trazo1[0].x, trazo1[0].y);
  await page.mouse.down();
  for (const p of trazo1.slice(1)) await page.mouse.move(p.x, p.y, { steps: 5 });
  await page.mouse.up();

  // Trazo 2: subrayado
  const trazo2 = [P(0.18, 0.76), P(0.50, 0.68), P(0.82, 0.75)];
  await page.mouse.move(trazo2[0].x, trazo2[0].y);
  await page.mouse.down();
  for (const p of trazo2.slice(1)) await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.mouse.up();
}

// --- Completar el consentimiento, identificar, firmar y preparar OTP ---
async function hacerFirma(page, email) {
  await page.waitForSelector('#doc', { timeout: 30000 });
  await cerrarCookies(page);
  await page.waitForTimeout(1000);

  // 1) Scroll al final del documento (habilita "leido")
  console.log('→ Leyendo el consentimiento (scroll al final)...');
  await page.evaluate(() => {
    const doc = document.getElementById('doc');
    if (doc) {
      doc.scrollTop = doc.scrollHeight;
      doc.dispatchEvent(new Event('scroll'));
    }
  });
  await page
    .waitForFunction(
      () => {
        const sn = document.getElementById('scrollnote');
        return !sn || sn.classList.contains('hide');
      },
      { timeout: 10000 }
    )
    .catch(() => {});

  // 2) Marcar las 6 casillas del consentimiento
  console.log('→ Marcando las 6 casillas del consentimiento...');
  await page.evaluate(() => {
    document.querySelectorAll('#blkClausulas input.cl').forEach((c) => {
      if (!c.checked) c.click();
    });
  });
  await page.waitForFunction(
    () => [...document.querySelectorAll('#blkClausulas input.cl')].every((c) => c.checked),
    { timeout: 10000 }
  );

  // Esperar que el bloque de firma se desbloquee
  await page
    .waitForFunction(
      () => !document.getElementById('blkFirma').classList.contains('locked'),
      { timeout: 10000 }
    )
    .catch(() => {});

  // 3) Edad (mayor de 18 viene marcada por defecto) + nombre + documento
  await page.evaluate(() => {
    const r = document.getElementById('edadMayor');
    if (r && !r.checked) r.click();
  });
  const nombreActual = ((await page.inputValue('#nombre').catch(() => '')) || '').trim();
  if (!nombreActual) {
    const fallback =
      NOMBRE_FIRMA || `Asesor ${(email.split('@')[0].match(/\d+/) || ['ByP'])[0]}`;
    console.log(`⚠ El nombre venía vacío; se diligenciará como "${fallback}". (Configura NOMBRE_FIRMA en .env para cambiarlo)`);
    await page.fill('#nombre', fallback);
  }
  await page.fill('#documento', DOCUMENTO);
  console.log(`→ Documento: ${DOCUMENTO}`);

  // 4) Dibujar la firma en el canvas
  console.log('→ Dibujando firma en el canvas...');
  await page.locator('#sig').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await firmarCanvas(page);

  // 5) Marcar "afirmo" (declara que firma libre y voluntariamente)
  await page.evaluate(() => {
    const a = document.getElementById('afirmo');
    if (a && !a.checked) a.click();
  });
  await page.waitForFunction(() => document.getElementById('afirmo').checked, { timeout: 5000 });

  // 6) Esperar que el paso OTP se desbloquee y enviar el código
  await page.waitForFunction(
    () => !document.getElementById('blkOtp').classList.contains('locked'),
    { timeout: 15000 }
  );
  console.log('→ Solicitando código de verificación al correo...');
  const yaEnviado = await page.isVisible('#otpVerif');
  if (!yaEnviado) {
    await page.waitForFunction(
      () => {
        const b = document.getElementById('btnEnviar');
        return b && !b.disabled;
      },
      { timeout: 10000 }
    );
    await page.click('#btnEnviar');
  }
  await page.waitForSelector('#otpVerif', { state: 'visible', timeout: 30000 });
  console.log('✓ Código enviado. Revisa la bandeja del correo.');
}

// --- Pausa humana: pedir el código por terminal y verificarlo ---
// Soporta tres modos (el primero que aplique):
//  1) env OTP_CODE  -> usa el código directamente (modo no interactivo / CI).
//  2) stdin no TTY  -> lee el código de ./otp.txt (se borra al leerlo). Útil para
//     lanzar el script en background y pegar el código cuando llegue por correo.
//  3) stdin TTY     -> readline clásico (comportamiento original, interactivo).
function preguntarCodigo(rl, email) {
  const envCode = (process.env.OTP_CODE || '').trim();
  if (envCode) {
    console.log(`→ Usando código OTP desde la variable de entorno OTP_CODE.`);
    return Promise.resolve(envCode);
  }
  if (!process.stdin.isTTY) {
    const fs = require('fs');
    const path = require('path');
    const file = path.resolve(process.cwd(), 'otp.txt');
    console.log(`→ Ejecución no interactiva: escribe el código OTP en ${file}`);
    console.log('   (el script reintenta la lectura cada 2 s hasta que el archivo exista)');
    return new Promise((resolve) => {
      const poll = () => {
        if (fs.existsSync(file)) {
          const raw = fs.readFileSync(file, 'utf8').trim();
          if (raw) {
            try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
            console.log(`→ Código OTP leído desde ${file}.`);
            resolve(raw);
            return;
          }
        }
        setTimeout(poll, 2000);
      };
      poll();
    });
  }
  return new Promise((resolve) => {
    rl.question(`\n🔑 Ingresa el código de verificación para ${email}: `, (ans) => resolve(ans.trim()));
  });
}

async function verificarCodigo(page, rl, email) {
  const MAX_INTENTOS = 3;
  for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
    const codigo = await preguntarCodigo(rl, email);
    if (!codigo) continue;
    if (codigo.toLowerCase() === 's') return 'saltado';

    await page.fill('#otpCode', codigo);
    await page.click('#btnFirmar');

    const msgPrevio = ((await page.textContent('#otpMsg').catch(() => '')) || '').trim();
    const estadoHandle = await page.waitForFunction(
      (prev) => {
        const done = document.getElementById('done');
        const msg = document.getElementById('otpMsg');
        if (done && done.classList.contains('show')) return 'ok';
        if (msg && msg.classList.contains('show') && msg.classList.contains('err') && msg.textContent !== prev) {
          return 'err';
        }
        return null;
      },
      msgPrevio,
      { timeout: 90000 }
    );
    const estado = await estadoHandle.jsonValue();

    if (estado === 'ok') return 'firmado';
    const errTxt = ((await page.textContent('#otpMsg').catch(() => '')) || '').trim();
    console.log(`❌ ${errTxt || 'Código rechazado.'} (intento ${intento}/${MAX_INTENTOS})`);
  }
  return 'falló';
}

// --- Procesar un correo completo dentro de su propio contexto ---
async function procesarCorreo(browser, rl, email) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: 'es-CO',
    timezoneId: 'America/Bogota'
  });
  const page = await context.newPage();

  try {
    const salto = await login(page, email); // 'capacitacion' | 'examen' | 'firma'
    if (salto === 'capacitacion') {
      await hacerCapacitacion(page);
      await hacerExamen(page);
    } else if (salto === 'examen') {
      // La cuenta salta directo a examen.html (capacitación ya realizada).
      console.log('→ Ya en examen.html; la capacitación está completa. Se hace el examen.');
      await hacerExamen(page);
    } else {
      // 'firma': capacitación y examen ya completados; solo falta firmar.
      console.log('→ Ya en firma.html; el examen está completado. Se hace solo la firma.');
    }
    await hacerFirma(page, email);

    const resultado = await verificarCodigo(page, rl, email);
    if (resultado === 'firmado') {
      console.log(`\n✅ ${email}: ¡firma completada y cuenta activada!`);
    } else {
      console.log(`\n⚠ ${email}: el proceso quedó en "${resultado}". Puedes reintentarlo con SOLO=${email.split('@')[0]}`);
    }
  } catch (error) {
    console.error(`\n❌ ${email}: ${error.message}`);
    console.error('   Se continúa con el siguiente correo.');
  } finally {
    await context.close().catch(() => {});
  }
}

async function main() {
  if (CORREOS.length === 0) {
    console.error('❌ No hay correos para procesar.');
    process.exit(1);
  }
  console.log('='.repeat(64));
  console.log(`🤖 Automatización examen + firma · ${CORREOS.length} cuenta(s)`);
  console.log(`   Correos: ${CORREOS.join(', ')}`);
  console.log('='.repeat(64));

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const browser = await chromium.launch({
    headless: HEADLESS,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio']
  });

  for (const email of CORREOS) {
    console.log('\n' + '-'.repeat(64));
    await procesarCorreo(browser, rl, email);
  }

  await browser.close();
  rl.close();
  console.log('\n🎉 Proceso terminado.');
}

main().catch((e) => {
  console.error('Error fatal:', e);
  process.exit(1);
});



