// =============================================================================
// buzones.js — Lee los datos de contacto y onboarding que NO están en el DOM
// =============================================================================
// QUÉ RESUELVE
//
// El scraper (index.js) lee el DOM del panel "Su gente". Ese DOM trae nombre,
// fuente, horas y los pendientes, pero NO trae el correo corporativo: la columna
// "Celular" es solo un chip de estado ("Celular elegible"), no un número.
//
// El correo vive en la RPC `partner_buzones_de_mi_gente`, que es la vía
// AUTORIZADA que el propio panel ya usa para listar a su gente: devuelve solo
// las personas de esta cuenta de partner, nunca las de otras empresas.
//
// CÓMO SE LLAMA
//
// La RPC se pide desde DENTRO de la página del panel, con:
//   · la clave pública `sb_publishable_...` que la app publica en su propio JS
//     (cualquier visitante la puede leer en el <script> del sitio), y
//   · el JWT de sesión que el login normal ya dejó en localStorage.
// No se pide nada nuevo, no se inventan credenciales y no se tocan endpoints
// distintos de los que la propia app usa en cada carga normal.
//
// ALCANCE (deliberado)
// La tabla interna `participante` de EmpowerLink tiene `telefono` y el correo de
// registro, pero solo el panel de GERENCIA los lee; el de partner no. Este
// módulo se mantiene dentro de lo que la cuenta de partner ya puede ver.
// =============================================================================
require('dotenv').config();
const { limpiar } = require('./dedupe');

const NOMBRE_RPC = 'partner_buzones_de_mi_gente';

/**
 * Trae los datos de la RPC usando la sesión ya abierta en el panel.
 *
 * @param {import('playwright').Page} page  página con la sesión iniciada
 * @returns {Promise<Array<object>>} filas normalizadas; [] si la RPC falla
 * @throws {Error} solo si la página no está en el panel
 */
async function leerBuzones(page) {
  const filas = await page.evaluate(async (rpc) => {
    // La clave pública está en el JS de configuración que la propia app carga.
    const cfg = await fetch('/assets/js/supabase.js').then((r) => r.text());
    const apikey = (cfg.match(/sb_publishable_[A-Za-z0-9_]+/) || [])[0];
    if (!apikey) throw new Error('No se encontró la clave pública de la app');

    // El token de sesión ya está en localStorage: lo puso el login normal.
    let token = null;
    for (let i = 0; i < localStorage.length; i++) {
      const clave = localStorage.key(i) || '';
      if (clave.includes('auth-token')) {
        try {
          token = JSON.parse(localStorage.getItem(clave)).access_token || null;
        } catch (e) { /* no es JSON */ }
      }
    }
    if (!token) throw new Error('No hay sesión iniciada (falta el token)');

    // La URL base de la API sale de la misma configuración de la app.
    const base = (cfg.match(/https:\/\/[a-z0-9]+\.supabase\.co/) || [])[0];
    if (!base) throw new Error('No se encontró la URL de la API en la app');

    const resp = await fetch(`${base}/rest/v1/rpc/${rpc}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey,
        Authorization: 'Bearer ' + token
      },
      body: '{}'
    });

    if (!resp.ok) {
      throw new Error(`RPC ${rpc} respondió ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
    }
    return await resp.json();
  }, NOMBRE_RPC);

  return (filas || []).map(normalizarFila).filter(Boolean);
}

/**
 * Normaliza una fila de la RPC al mismo criterio que el resto del scraper:
 * texto limpio y los booleanos como booleanos de verdad (no como cadenas).
 *
 * @returns {object|null} null si la fila no trae nombre
 */
function normalizarFila(f = {}) {
  const nombre = limpiar(f.nombre);
  if (!nombre) return null;

  return {
    nombre,
    participante_id: limpiar(f.participante_id),
    correo_institucional: limpiar(f.correo_institucional),
    head_mount: limpiar(f.head_mount),
    que_falta: limpiar(f.que_falta),
    buzon_creado: f.buzon_creado === true,
    clave_lista: f.clave_lista === true
  };
}

module.exports = { leerBuzones, normalizarFila, NOMBRE_RPC };
