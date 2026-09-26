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
 * Extrae el total histórico que muestra el sitio bajo "Horas por día":
 *   <div class="ps">"0,7 h en 17 días"</div>
 * IMPORTANTE: es un total de una ventana VARIABLE (2 a 26 días según el
 * ingreso de la persona), no el resumen de los 14 días del sparkline.
 * Se conserva aparte para no confundirlo con un promedio diario.
 *
 * @param {string} texto - Contenido de la nota, ej: "0,7 h en 17 días"
 * @returns {{ total: number|null, dias: number|null }}
 */
function parsearNotaPeriodo(texto) {
  if (!texto || typeof texto !== 'string') return { total: null, dias: null };

  const mTotal = texto.match(/([\d.,]+)\s*h/);
  const mDias = texto.match(/en\s+(\d+)\s*d/i);

  const total = mTotal ? parseFloat(mTotal[1].replace(',', '.')) : null;
  const dias = mDias ? parseInt(mDias[1], 10) : null;

  return { total: Number.isFinite(total) ? total : null, dias: Number.isFinite(dias) ? dias : null };
}

/**
 * Extrae el resumen del aria-label del sparkline:
 *   "14 días, del 13 sep al 26 sep: 0,7 h en total, el mejor día 0,5 h.
 *    Día por día: 0,0; 0,0; ..."
 * Da el total de la ventana 14d y el mejor día, que no aparecen en otra celda.
 *
 * @param {string} aria - Valor del atributo aria-label del <svg class="epx-spark">
 * @returns {{ total: number|null, mejor: number|null, dias: number|null }}
 */
function parsearAriaSparkline(aria) {
  if (!aria || typeof aria !== 'string') return { total: null, mejor: null, dias: null };

  const mTotal = aria.match(/:\s*([\d.,]+)\s*h en total/);
  const mMejor = aria.match(/mejor d[ií]a\s+([\d.,]+)\s*h/);
  const mDias = aria.match(/^\s*(\d+)\s*d[ií]as/);

  const num = (m) => (m ? parseFloat(m[1].replace(',', '.')) : null);

  return {
    total: num(mTotal),
    mejor: num(mMejor),
    dias: mDias ? parseInt(mDias[1], 10) : null
  };
}

/**
 * Normaliza y expande los datos extraídos de la tabla a filas individuales para Supabase.
 * Cada persona genera hasta 14 filas (una por fecha).
 *
 * Además de las columnas base, calcula por persona los agregados reales de la
 * ventana (suma, promedio, días con producción) y marca como provisional el
 * día en curso, cuyos valores todavía no consolidan producción.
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
    const notaPerfil = (item.nota || '').replace(/\s+/g, ' ').trim() || null;

    const periodo = parsearNotaPeriodo(item.horas_nota);
    const aria = parsearAriaSparkline(item.aria);

    // Parsear los 14 días una sola vez para poder agregar la ventana completa
    const dias = [];
    for (const title of (item.sparkline_titles || [])) {
      const parsed = parsearRectTitle(title, anioReferencia);
      if (!parsed) continue;
      dias.push({ fecha: ajustarAnioVentana(parsed.fecha, hoy), horas: parsed.horas });
    }
    if (dias.length === 0) continue;

    // Agregados REALES de la ventana (el sitio no los expone así)
    const suma = dias.reduce((acc, d) => acc + d.horas, 0);
    const promedio = suma / dias.length;
    const conProduccion = dias.filter(d => d.horas > 0).length;
    const mejorCalculado = dias.reduce((max, d) => Math.max(max, d.horas), 0);

    for (const dia of dias) {
      const clave = `${dia.fecha}_${nombre.toLowerCase()}`;
      if (vistas.has(clave)) continue;
      vistas.add(clave);

      filas.push({
        fecha: dia.fecha,
        nombre,
        horas_del_dia: dia.horas,
        horas_por_dia: horasPorDia || null,
        frente_al_resto: frenteAlResto || null,
        clasificacion: clasificacion || null,
        // Métricas del periodo que antes se perdían
        periodo_dias: periodo.dias,
        periodo_total_horas: periodo.total,
        total_14d: aria.total,
        mejor_dia_14d: aria.mejor !== null ? aria.mejor : mejorCalculado,
        nota_perfil: notaPerfil,
        // Agregados calculados de la ventana visible
        suma_ventana_14d: Number(suma.toFixed(2)),
        promedio_ventana_14d: Number(promedio.toFixed(2)),
        dias_con_produccion: conProduccion,
        // El día en curso todavía no consolida producción del equipo
        es_provisional: dia.fecha === hoy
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
  parsearNotaPeriodo,
  parsearAriaSparkline,
  prepararFilasDailyPodio
};
