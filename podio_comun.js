// =============================================================================
// podio_comun.js — utilidades compartidas por el scraper y el rollup semanal
// =============================================================================
// TODO lo que ambos scripts necesitan saber en comun vive aqui: el nombre
// canonico, la hora de Caracas y sobre todo los LIMITES DE SEMANA. Si los dos
// scripts no coinciden en que es una "semana", los numeros dejan de cuadrar
// en silencio.
//
// ZONA HORARIA: Venezuela es UTC-4 todo el anio (no aplica horario de verano),
// asi que el offset es fijo. Aun asi se usa el nombre IANA en vez de un -4
// hardcodeado para que la intencion quede explicita.
// =============================================================================

const TZ = 'America/Caracas';

// --- Fechas ------------------------------------------------------------------

/** Fecha de hoy en Venezuela (YYYY-MM-DD). */
function hoyCaracas(ahora = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(ahora);
}

/** Año en Venezuela, como numero. */
function anioCaracas(ahora = new Date()) {
  return parseInt(
    new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric' }).format(ahora),
    10
  );
}

/**
 * Suma (o resta) dias a una fecha ISO. Trabaja sobre el texto, no sobre un
 * Date, para que no se cuele ninguna zona horaria en la operacion: "2026-09-28"
 * + 1 es SIEMPRE "2026-09-29", sin importar la zona de la maquina ni el DST.
 *
 * @param {string} fecha fecha ISO (YYYY-MM-DD)
 * @param {number} dias dias a sumar (puede ser negativo)
 * @returns {string} fecha ISO
 */
function sumarDias(fecha, dias) {
  const [a, m, d] = fecha.split('-').map(Number);
  const t = new Date(Date.UTC(a, m - 1, d));
  t.setUTCDate(t.getUTCDate() + dias);
  return t.toISOString().slice(0, 10);
}

/** Dia de la semana de una fecha ISO: 0 = domingo ... 6 = sabado. */
function diaSemana(fecha) {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

/** true si la fecha ISO es una fecha de calendario valida. */
function esFechaValida(fecha) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) return false;
  const t = new Date(`${fecha}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === fecha;
}

// --- Nombre canonico ---------------------------------------------------------

/**
 * Normaliza el nombre de una persona para que SIEMPRE caiga en la misma clave.
 *
 * Esta es la funcion mas importante del proyecto. La tabla de ranking del
 * portal muestra la posicion dentro de la celda del nombre:
 *
 *   <td class="epx-rank-quien"><b>
 *     <span class="epx-rank-posm" aria-hidden="true">6.</span>Wendy Samantha…
 *   </b></td>
 *
 * Ese span es `display:none` en escritorio, asi que una persona nunca lo ve,
 * pero `textContent` SI lo incluye. El scraper viejo leia `textContent` y
 * guardo a 81 personas DOS veces: "6.Wendy Samantha Lovera Hernandez" y
 * "Wendy Samantha Lovera Hernandez". Esa division hace que todos los GROUP BY
 * salgan mal, y es invisible hasta que alguien suma una semana.
 *
 * La posicion se quita aqui, una sola vez, en la frontera: asi ningun
 * llamador tiene que acordarse de hacerlo.
 */
function normalizarNombre(nombre) {
  if (nombre === null || nombre === undefined) return '';
  return String(nombre)
    .replace(/\u00a0/g, ' ')   // espacio duro
    .replace(/\s+/g, ' ')     // cualquier racha de espacios -> un espacio
    .trim()
    // Distintivo de posicion. Anclado al inicio y exige algo despues del
    // punto, para no danar un hipotetico "1.5 horas".
    .replace(/^\d{1,3}\.\s*(?=\S)/, '')
    .trim();
}

/**
 * Clave de comparacion de un nombre: normalizada, sin distinguir mayusculas
 * ni acentos. Se usa solo para DETECTAR que dos escrituras son la misma
 * persona (informe de migracion). La tabla se indexa por el nombre normalizado
 * pero conservando mayusculas y acentos, para que "Núñez" y "Nunez" nunca se
 * fusionen solas sin revision.
 */
function claveComparacion(nombre) {
  return normalizarNombre(nombre)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Una fila de la RPC `partner_ranking_de_mi_gente` para una persona.
 * @typedef {Object} FilaPersona
 * @property {string} nombre
 * @property {number} horas
 * @property {string|null} primer_dia
 * @property {string|null} ultimo_dia
 * @property {number[]} serie_horas
 */

/**
 * De las filas que trae la RPC, se queda con UNA por persona: la que tiene
 * informacion.
 *
 * La RPC puede devolver VARIAS filas con el mismo nombre (vinculos o empresas
 * distintas de la misma persona). Cuando eso pasa, la fila con datos y la fila
 * vacia compiten por la misma clave `fecha|nombre` y, como la vacia suele
 * venir despues, la persona se queda con CERO en todos los dias.
 *
 * Casos reales del portal: "Lina Cabral" (12,02 h en la semana del 27) y
 * "Yannelys Yamali Montilla" perdian su produccion entera; "Kevin Eduardo
 * Ledezma Ortega" tenia dos filas vacias.
 *
 * Regla: gana la fila con horas; si ambas tienen horas, la que llega mas
 * tarde (`ultimo_dia`).
 *
 * @param {FilaPersona[]} filas
 * @returns {FilaPersona[]} una fila por nombre
 */
function deduplicarPersonas(filas) {
  const porNombre = new Map();
  const tieneDatos = (f) =>
    (Number(f.horas) || 0) > 0 ||
    !!f.ultimo_dia ||
    (f.serie_horas || []).some((v) => Number(v) > 0);

  for (const f of filas || []) {
    if (!f || !f.nombre) continue;
    const clave = normalizarNombre(f.nombre);
    const previo = porNombre.get(clave);
    if (!previo) {
      porNombre.set(clave, f);
      continue;
    }
    if (tieneDatos(f) && !tieneDatos(previo)) porNombre.set(clave, f);
    else if (tieneDatos(f) && tieneDatos(previo)) {
      const hastaF = String(f.ultimo_dia || '');
      const hastaPrevio = String(previo.ultimo_dia || '');
      if (hastaF > hastaPrevio) porNombre.set(clave, f);
    }
  }
  return [...porNombre.values()];
}

// --- Limites de semana -------------------------------------------------------
// La semana ABRE el domingo a las 8:01 PM Venezuela y CIERRA el domingo
// siguiente a las 8:00 PM Venezuela (167h59m; 8 PM Caracas = 00:00 UTC).
//
// UNA SEMANA TOCA 8 DIAS DE CALENDARIO, NO 7. Es lo que hace que el periodo
//Domingo 20:01 -> Domingo 20:00 cruce el dia 20 completo: las 4 horas del
//apertura y las 20 horas del cierre.
//
// Y no es una deduccion: se comprobo contra los totales que da el portal. Las
// 5 personas de referencia caen TODAS dentro de la ventana dom 20 -> dom 27 y
// solo 1 de 5 dentro de la de lun 21 -> dom 27:
//
//   Diosmary 25,3  Maite 21,5  Fihama 22,8  Brandy 25,7  Lina 11,9
//
//   ventana dom 20 -> dom 27 (8 dias) : 5/5 coinciden
//   ventana lun 21 -> dom 27 (7 dias) : 1/5 coincide
//
// Por eso la ventana son los 8 dias de calendario que van del domingo de
// APERTURA al domingo de CIERRE, ambos incluidos. Consecuencia util: las
// ventanas de semanas consecutivas NO se solapan ni se pisan, asi que ninguna
// hora se cuenta dos veces.
//
//   semana 2026-09-27 -> 2026-09-20 (dom) .. 2026-09-27 (dom)
//   semana 2026-10-04 -> 2026-09-28 (lun) .. 2026-10-04 (dom)

/** Dias de calendario que toca una semana: del domingo de apertura al de cierre. */
const DIAS_POR_SEMANA = 8;

/**
 * El domingo de CIERRE de la semana a la que pertenece una fecha, en el sentido de
 * "el domingo que le toca por ciclo". Un domingo cierra su PROPIA semana.
 *
 * OJO con esto, que es la parte facil de invertir: un domingo es a la vez cierre
 * de su semana y apertura de la siguiente, asi que REALMENTE pertenece a las dos.
 * Por eso esta funcion NO alcanza para decidir la pertenencia. Lo que decide es
 * una semana, y `agregarPorSemana` la contrasta con la ventana de 8 dias: si el
 * dia cae en la ventana, la semana es suya, y si no, no lo es.
 *
 *   domingoCierre('2026-09-20') = '2026-09-20'  (cierra la semana 13..20)
 *   pero '2026-09-20' esta ADEMAS en la ventana 20..27 de la semana que cierra el 27
 *
 * Asi es como la semana del 27 consigue sus 8 dias, que es lo que hace cuadrar
 * con el portal (18,8 h de Wendy y no 4,1 + 14,7).
 *
 * @param {string} fecha fecha ISO
 * @returns {string} fecha ISO del domingo de cierre
 */
function domingoCierre(fecha) {
  const dow = diaSemana(fecha);
  return dow === 0 ? fecha : sumarDias(fecha, 7 - dow);
}

/** El domingo de APERTURA de la semana que cierra en `semana`. */
function domingoApertura(semana) {
  return sumarDias(semana, -(DIAS_POR_SEMANA - 1));
}

/**
 * Ventana de dias de calendario de una semana, indexada por su domingo de cierre.
 *
 * Son 8 dias: del domingo de APERTURA (S-7) al domingo de CIERRE (S), ambos
 * incluidos. Como el cierre y la apertura son domingos consecutivos, el domingo S
 * cae en la ventana de la semana S (como cierre) Y en la de la semana S+7 (como
 * apertura). Por eso `agregarPorSemana` decide la pertenencia con ESTA ventana y
 * no solo con `domingoCierre`.
 *
 * @param {string} semana fecha ISO del domingo de cierre
 * @returns {{ semana: string, desde: string, hasta: string }}
 */
function rangoSemana(semana) {
  return { semana, desde: domingoApertura(semana), hasta: semana };
}

/**
 * Las ultimas N semanas que no estan en el futuro, de la mas antigua a la actual.
 * @param {number} cuantas cuantas semanas atras incluir (incluida la actual)
 * @param {string} [hoy] hoy en Venezuela (YYYY-MM-DD)
 * @returns {Array<{semana: string, desde: string, hasta: string}>}
 */
function ultimasSemanas(cuantas, hoy = hoyCaracas()) {
  const cierreActual = domingoCierre(hoy);
  const out = [];
  for (let i = cuantas - 1; i >= 0; i--) {
    out.push(rangoSemana(sumarDias(cierreActual, -7 * i)));
  }
  return out;
}

module.exports = {
  TZ,
  hoyCaracas,
  anioCaracas,
  sumarDias,
  diaSemana,
  esFechaValida,
  normalizarNombre,
  claveComparacion,
  deduplicarPersonas,
  domingoCierre,
  domingoApertura,
  rangoSemana,
  ultimasSemanas,
  DIAS_POR_SEMANA,
};
