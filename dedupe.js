// =============================================================================
// dedupe.js — Normalización y deduplicación de registros antes del upsert
// =============================================================================
// PostgreSQL no permite que un mismo comando INSERT ... ON CONFLICT DO UPDATE
// afecte la misma fila dos veces:
//
//   ERROR: ON CONFLICT DO UPDATE command cannot affect row a second time
//
// Ese error (código 21000) aparece cuando el lote lleva dos filas con el mismo
// "nombre", que es la clave primaria de equipo_empowerlink.  El dashboard a
// veces lista a la misma persona en más de una fila (por ejemplo, una por
// "fuente"), así que antes de escribir hay que fusionar los repetidos en un
// único registro.
// =============================================================================

// Columnas de equipo_empowerlink que sincroniza el scraper
const CAMPOS = ['fuente', 'horas_aprobadas', 'no_aprobadas', 'supervisor', 'flag'];

// Colapsa espacios y recorta el texto (misma limpieza que aplica el scraper)
function limpiar(texto = '') {
  return String(texto ?? '').replace(/\s+/g, ' ').trim();
}

// Clave de comparación: sin espacios sobrantes y en minúsculas
function claveDe(nombre = '') {
  return limpiar(nombre).toLocaleLowerCase();
}

/**
 * Normaliza los registros y fusiona los que repiten nombre.
 *
 * Reglas de fusión (deterministas, no dependen del orden de lectura):
 *   · Se conserva el PRIMER valor no vacío de cada campo: si el primer registro
 *     trae el campo vacío y un duplicado lo tiene, se completa con el del
 *     duplicado; nunca se pisa un valor ya presente.
 *   · El nombre se guarda tal como viene, solo sin espacios sobrantes.
 *
 * @param {Array<object>} registros filas crudas
 *        { nombre, fuente, horas_aprobadas, no_aprobadas, supervisor, flag }
 * @returns {{ registros: Array<object>, duplicados: Array<object>, sinNombre: number }}
 *   - registros: lote sin nombres repetidos → seguro para el upsert
 *   - duplicados: [{ nombre, veces, diferencias }] para avisar en el log
 *   - sinNombre: cantidad de filas descartadas por no tener nombre
 */
function prepararRegistros(registros = []) {
  const unicos = new Map();     // clave -> registro listo para Supabase
  const repetidos = new Map();  // clave -> { nombre, veces, diferencias }
  let sinNombre = 0;

  for (const original of registros || []) {
    const nombre = limpiar(original?.nombre);
    if (!nombre) {
      sinNombre++;
      continue;
    }

    const registro = { nombre };
    for (const campo of CAMPOS) {
      registro[campo] = limpiar(original?.[campo]);
    }

    const clave = claveDe(nombre);
    const previo = unicos.get(clave);

    if (!previo) {
      unicos.set(clave, registro);
      continue;
    }

    // Nombre repetido: se fusiona y se registra para poder avisarlo en el log
    const duplicado = repetidos.get(clave) || { nombre: previo.nombre, veces: 0, diferencias: [] };
    duplicado.veces += 1;
    for (const campo of CAMPOS) {
      if (previo[campo] === registro[campo]) continue;
      duplicado.diferencias.push(`${campo}: "${previo[campo]}" vs "${registro[campo]}"`);
      if (!previo[campo] && registro[campo]) previo[campo] = registro[campo];
    }
    repetidos.set(clave, duplicado);
  }

  return {
    registros: Array.from(unicos.values()),
    duplicados: Array.from(repetidos.values()),
    sinNombre
  };
}

module.exports = { CAMPOS, limpiar, claveDe, prepararRegistros };
