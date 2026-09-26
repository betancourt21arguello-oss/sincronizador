// Funciones de análisis y normalización para el scraper daily_podio
// Extrae personas y sus 14 días del sparkline en formato ISO para Supabase

const MESES = {
  ene: 1,
  feb: 2,
  mar: 3,
  abr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  ago: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dic: 12
};

/**
 * Obtiene el año actual en la zona horaria de Caracas (UTC-4)
 * @param {Date} [ahora] 
 * @returns {number}
 */
function obtenerAnioCaracas(ahora = new Date()) {
  const formateador = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Caracas',
    year: 'numeric'
  });
  return parseInt(formateador.format(ahora), 10);
}

/**
 * Obtiene la fecha de hoy (YYYY-MM-DD) en la zona horaria de Caracas
 * @param {Date} [ahora]
 * @returns {string}
 */
function obtenerHoyCaracas(ahora = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(ahora);
}

/**
 * Ajusta el año cuando la ventana de 14 días cruza el 1 de enero.
 * Si la fecha calculada queda "en el futuro" respecto a hoy, entonces
 * pertenece al año anterior.
 *
 * @param {string} fecha - Fecha ISO (YYYY-MM-DD)
 * @param {string} hoy - Fecha de hoy en Caracas (YYYY-MM-DD)
 * @returns {string}
 */
function ajustarAnioVentana(fecha, hoy) {
  if (!hoy || fecha <= hoy) return fecha;
  const [anio, mes, dia] = fecha.split('-');
  return `${Number(anio) - 1}-${mes}-${dia}`;
}

/**
 * Parsea el texto del <title> de un rect en el sparkline.
 * Formatos típicos:
 *   "sáb 26 sep: 0,0 h"
 *   "dom 13 sep: 2,4 h"
 *   "vie 25 sep: 11,7 h"
 * 
 * @param {string} title - Cadena del title dentro del SVG rect
 * @param {number} [anioReferencia] - Año de referencia (ej: 2026)
 * @returns {{ fecha: string, horas: number } | null}
 */
function parsearRectTitle(title, anioReferencia = obtenerAnioCaracas()) {
  if (!title || typeof title !== 'string') return null;

  const partes = title.split(':');
  if (partes.length < 2) return null;

  const fechaTexto = partes[0].trim();
  const horasTexto = partes.slice(1).join(':').trim(); // Por si hay otro ':'

  // Extraer día y nombre del mes (ej: "26" y "sep" de "sáb 26 sep")
  const matchFecha = fechaTexto.match(/(\d{1,2})\s+([a-záéíóúñ]+)/i);
  if (!matchFecha) return null;

  const dia = parseInt(matchFecha[1], 10);
  const mesStr = matchFecha[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 3);
  const mes = MESES[mesStr];
  if (!mes) return null;

  // Horas: "11,7 h" -> 11.7
  const horasNumStr = horasTexto.replace(/[^\d.,]/g, '').replace(',', '.');
  const horas = parseFloat(horasNumStr) || 0.0;

  const mesFormateado = String(mes).padStart(2, '0');
  const diaFormateado = String(dia).padStart(2, '0');

  return {
    fecha: `${anioReferencia}-${mesFormateado}-${diaFormateado}`,
    horas: Number(horas.toFixed(2))
  };
}

/**
 * Normaliza y expande los datos extraídos de la tabla a filas individuales para Supabase.
 * Cada persona genera hasta 14 filas (una por fecha).
 * 
 * @param {Array<Object>} rankingItems - Items extraídos del DOM
 * @param {number} [anioReferencia]
 * @param {string} [hoy] - Fecha de hoy en Caracas (YYYY-MM-DD) para ajustar cruce de año
 * @returns {Array<Object>} Filas listas para upsert en daily_podio
 */
function prepararFilasDailyPodio(rankingItems, anioReferencia = obtenerAnioCaracas(), hoy = obtenerHoyCaracas()) {
  const filas = [];
  const vistas = new Set(); // Para deduplicar en memoria si hubiera duplicados por (fecha, nombre)

  for (const item of rankingItems) {
    const nombre = (item.nombre || '').replace(/\s+/g, ' ').trim();
    if (!nombre) continue;

    const horasPorDia = (item.horas_por_dia || '').replace(/\s+/g, ' ').trim();
    const frenteAlResto = (item.frente_al_resto || '').replace(/\s+/g, ' ').trim();
    const clasificacion = (item.clasificacion || '').replace(/\s+/g, ' ').trim();

    const rectTitles = item.sparkline_titles || [];

    for (const title of rectTitles) {
      const parsed = parsearRectTitle(title, anioReferencia);
      if (!parsed) continue;

      const fecha = ajustarAnioVentana(parsed.fecha, hoy);
      const clave = `${fecha}_${nombre.toLowerCase()}`;
      if (vistas.has(clave)) continue;
      vistas.add(clave);

      filas.push({
        fecha,
        nombre,
        horas_del_dia: parsed.horas,
        horas_por_dia: horasPorDia,
        frente_al_resto: frenteAlResto,
        clasificacion: clasificacion || null
      });
    }
  }

  return filas;
}

module.exports = {
  MESES,
  obtenerAnioCaracas,
  obtenerHoyCaracas,
  ajustarAnioVentana,
  parsearRectTitle,
  prepararFilasDailyPodio
};
