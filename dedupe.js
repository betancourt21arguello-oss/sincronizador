// =============================================================================
// dedupe.js — Normalización de los registros del equipo antes de Supabase
// =============================================================================
// 1) prepararRegistros(): limpia y fusiona nombres repetidos.  PostgreSQL no
//    permite que un mismo comando INSERT ... ON CONFLICT DO UPDATE afecte la
//    misma fila dos veces:
//
//      ERROR: ON CONFLICT DO UPDATE command cannot affect row a second time
//
//    Ese error (código 21000) aparece cuando el lote lleva dos filas con el
//    mismo "nombre", que es la clave primaria de equipo_empowerlink.  El
//    dashboard a veces lista a la misma persona en más de una fila.
// 2) calcularFlag(): arma el flag a partir de los chips de "Qué le falta"
//    (capacitación, examen, firma, datos bancarios); vacío = al día.
// 3) calcularAusentes(): decide qué filas viejas se pueden borrar cuando ya no
//    aparecen en el dashboard, con bloqueo de seguridad si la corrida vino
//    incompleta.
// 4) calcularEstado() / nombresInactivos(): marcan `estado = 'inactivo'` para
//    quien aparece sin supervisor.
// =============================================================================

// Columnas de equipo_empowerlink que sincroniza el scraper
const CAMPOS = ['fuente', 'horas_aprobadas', 'en_espera_qc', 'no_aprobadas', 'supervisor', 'flag'];

// Columnas que llegan de la RPC partner_buzones_de_mi_gente (ver buzones.js).
// Son texto: se limpian igual que las anteriores.
const CAMPOS_BUZON = ['correo_institucional', 'participante_id', 'head_mount', 'que_falta'];

// Columnas booleanas de esa misma RPC. Van aparte porque NO se limpian como
// texto: un `false` es un dato válido ("el portal dice que NO tiene buzón") y
// no debe convertirse en la cadena "false" ni tratarse como campo vacío.
const CAMPOS_BOOL = ['buzon_creado', 'clave_lista'];

// Todos los campos que se escriben en la tabla, en orden estable.
const CAMPOS_TODOS = [...CAMPOS, ...CAMPOS_BUZON, ...CAMPOS_BOOL];

// Pendientes que muestra el dashboard en la columna "Qué le falta"
// (un <span class="epx-falta"> por cada uno; "al día" = nada pendiente)
const FALTANTES_CONOCIDOS = ['capacitación', 'examen', 'firma', 'datos bancarios'];

// El dashboard NO deja el dropdown vacío: escribe este texto en la primera
// opción.  Se trata como "sin dato", nunca como un supervisor asignado.
const SIN_SUPERVISOR = 'sin supervisor';

// Texto de la columna "Head mount" de una cuenta que existe en el portal pero
// todavía no completó su registro.  Es la señal de que esa fila es una cuenta
// a medio crear, no la cuenta real del asesor.
const PASOS_PENDIENTES = /a[uú]n\s+no\s+ha\s+terminado\s+sus\s+pasos/i;

// Límites de seguridad de la limpieza de filas ausentes
const MIN_FILAS_PARA_PURGAR = 10; // menos filas que esto = scrape sospechoso
const RATIO_MINIMO_PURGA = 0.5;   // si desapareció más de la mitad, se aborta

// Colapsa espacios y recorta el texto (misma limpieza que aplica el scraper)
function limpiar(texto = '') {
  return String(texto ?? '').replace(/\s+/g, ' ').trim();
}

// Clave de comparación: sin espacios sobrantes y en minúsculas
function claveDe(nombre = '') {
  return limpiar(nombre).toLocaleLowerCase();
}

// ---------------------------------------------------------------------------
// "¿Esta fila tiene supervisor de verdad?"
// ---------------------------------------------------------------------------

/**
 * Un supervisor vale solo si NO es el texto "Sin supervisor" del dashboard.
 * Antes, ese texto se guardaba como si fuera un valor real: al fusionar
 * nombres repetidos, la fila "Sin supervisor" bloqueaba a la que sí traía
 * el nombre del supervisor.
 */
function esSinSupervisor(texto = '') {
  const t = limpiar(texto).toLocaleLowerCase();
  return t === '' || t === SIN_SUPERVISOR;
}

// ---------------------------------------------------------------------------
// Estado: 'inactivo' para quien no tiene supervisor
// ---------------------------------------------------------------------------

// Valores que escribe el scraper en la columna `estado`.
const ESTADO_INACTIVO = 'inactivo';

/**
 * Calcula el `estado` de una persona a partir de su supervisor.
 *
 *   · supervisor "Sin supervisor" (o vacío) → 'inactivo'
 *   · supervisor con nombre real             → null  (= NO TOCAR)
 *
 * POR QUE DEVUELVE null Y NO 'activo'
 * La columna `estado` de la tabla NO es solo del scraper: el usuario la edita a
 * mano con otros valores ("en proceso", "debe entregar headmount").  Si aquí se
 * devolviera 'activo', el upsert borraría esos valores en cada corrida.
 * Devolver null hace que la ausencia de dato NO sea una orden de escritura: la
 * única transición que el scraper hace es poner 'inactivo', y nada más.
 *
 * @param {string} supervisor valor de la columna `supervisor` ya normalizado
 * @returns {'inactivo'|null}
 */
function calcularEstado(supervisor = '') {
  return esSinSupervisor(supervisor) ? ESTADO_INACTIVO : null;
}

/**
 * Nombres a los que hay que marcarles `estado = 'inactivo'` en esta corrida.
 *
 * Filtra por el supervisor YA FUSIONADO (dedupe.js gana el supervisor real al
 * "Sin supervisor"), así que una persona que aparece en dos filas del dashboard
 * con una buena y otra a medio crear NO se marca inactiva por error.
 *
 * @param {Array<{nombre: string, supervisor: string}>} registros lote ya deduplicado
 * @returns {string[]} nombres limpios, sin repetir y en orden de aparición
 */
function nombresInactivos(registros = []) {
  const vistos = new Set();
  const salida = [];

  for (const r of registros || []) {
    if (calcularEstado(r?.supervisor) !== ESTADO_INACTIVO) continue;
    const nombre = limpiar(r?.nombre);
    if (!nombre || vistos.has(nombre.toLocaleLowerCase())) continue;
    vistos.add(nombre.toLocaleLowerCase());
    salida.push(nombre);
  }

  return salida;
}

/** true si la celda "Head mount" avisa que la cuenta no terminó sus pasos. */
function tienePasosPendientes(texto = '') {
  return PASOS_PENDIENTES.test(limpiar(texto));
}

// ---------------------------------------------------------------------------
// Duplicados en "Asignaciones y entregas": qué fila gana
// ---------------------------------------------------------------------------

/**
 * Puntúa qué tan completa es una fila de "Asignaciones y entregas".
 *
 * El dashboard a veces lista DOS filas con el mismo nombre: la cuenta buena
 * (supervisor asignado, "Head mount" con botón para entregar) y una cuenta
 * a medio crear (dropdown en "Sin supervisor" y "Aún no ha terminado sus
 * pasos" en "Head mount").  Se puntúa para elegir siempre la buena:
 *
 *   · supervisor asignado ......... +2   (vale más que "Sin supervisor")
 *   · sin pasos pendientes ........ +1
 *
 * @param {{supervisor?: string, pasos?: string}} fila
 */
function puntuarAsignacion(fila = {}) {
  return (esSinSupervisor(fila?.supervisor) ? 0 : 2) + (tienePasosPendientes(fila?.pasos) ? 0 : 1);
}

/**
 * Elige la fila más completa entre las que comparten nombre.
 * El orden del dashboard sólo decide en caso de empate exacto: gana la
 * primera, así el resultado es determinista y no depende del render.
 *
 * @param {Array<object>} filas   { nombre, supervisor, pasos }
 * @returns {object|null} la mejor fila, o null si la lista venía vacía
 */
function elegirAsignacion(filas = []) {
  let mejor = null;
  let mejorPuntos = -1;
  for (const fila of filas || []) {
    const puntos = puntuarAsignacion(fila);
    if (puntos > mejorPuntos) {
      mejor = fila;
      mejorPuntos = puntos;
    }
  }
  return mejor;
}

/**
 * Arma el mapa nombre -> supervisor cruzando la tabla "Asignaciones y entregas".
 *
 * Al revés que antes: si el mismo nombre aparece en varias filas, NO gana la
 * última (que suele ser la cuenta a medio crear, en "Sin supervisor"), gana la
 * más completa.  Ver `puntuarAsignacion` para el orden de preferencia.
 *
 * @param {Array<{nombre: string, supervisor: string, pasos?: string}>} asignaciones
 * @returns {{ porNombre: Map<string,string>, duplicados: Array<object>, sinNombre: number }}
 *   - porNombre: clave normalizada -> supervisor elegido (o "")
 *   - duplicados: [{ nombre, veces, supervisor, descartados }] para el log
 *   - sinNombre: filas descartadas por no tener nombre
 */
function prepararSupervisores(asignaciones = []) {
  const grupos = new Map();   // clave -> [filas con ese nombre]
  let sinNombre = 0;

  for (const original of asignaciones || []) {
    const nombre = limpiar(original?.nombre);
    if (!nombre) {
      sinNombre++;
      continue;
    }
    const fila = {
      nombre,
      supervisor: limpiar(original?.supervisor),
      pasos: limpiar(original?.pasos)
    };
    const clave = claveDe(nombre);
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(fila);
  }

  const porNombre = new Map();
  const duplicados = [];

  for (const [clave, filas] of grupos) {
    const mejor = elegirAsignacion(filas);
    porNombre.set(clave, mejor.supervisor);

    if (filas.length > 1) {
      duplicados.push({
        nombre: mejor.nombre,
        veces: filas.length - 1,
        supervisor: mejor.supervisor,
        descartados: filas
          .filter((f) => f !== mejor)
          .map((f) => (f.supervisor || 'Sin supervisor') + (tienePasosPendientes(f.pasos) ? ' (pasos pendientes)' : ''))
      });
    }
  }

  return { porNombre, duplicados, sinNombre };
}

// ---------------------------------------------------------------------------
// Datos de la RPC de buzones: un registro por persona, el más completo
// ---------------------------------------------------------------------------

/**
 * Puntúa qué tan completa es una fila de `partner_buzones_de_mi_gente`.
 * El nombre se repite entre cuentas distintas del portal; gana la cuenta real,
 * que es la que ya tiene buzón, no la que quedó a medio crear.
 *
 *   · tiene correo institucional ....... +4  (la señal más fuerte)
 *   · buzón creado ..................... +2
 *   · clave lista ...................... +1
 *
 * @param {object} fila { correo_institucional, buzon_creado, clave_lista }
 */
function puntuarBuzon(fila = {}) {
  return (
    (limpiar(fila?.correo_institucional) ? 4 : 0) +
    (fila?.buzon_creado === true ? 2 : 0) +
    (fila?.clave_lista === true ? 1 : 0)
  );
}

/**
 * Agrupa las filas de la RPC por nombre y devuelve un mapa con la mejor de cada
 * una, para poder cruzarla con la tabla "Su equipo" del DOM.
 *
 * @param {Array<object>} filas  filas ya normalizadas por buzones.js
 * @returns {{ porNombre: Map<string,object>, duplicados: Array<object>, sinNombre: number }}
 */
function prepararBuzones(filas = []) {
  const grupos = new Map();   // clave -> filas
  let sinNombre = 0;

  for (const fila of filas || []) {
    const nombre = limpiar(fila?.nombre);
    if (!nombre) {
      sinNombre++;
      continue;
    }
    const clave = claveDe(nombre);
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(fila);
  }

  const porNombre = new Map();
  const duplicados = [];

  for (const [clave, delGrupo] of grupos) {
    // La de mayor puntaje; en empate exacto gana la primera (determinista).
    let mejor = delGrupo[0];
    for (const fila of delGrupo) {
      if (puntuarBuzon(fila) > puntuarBuzon(mejor)) mejor = fila;
    }
    porNombre.set(clave, mejor);

    if (delGrupo.length > 1) {
      duplicados.push({
        nombre: limpiar(mejor.nombre),
        veces: delGrupo.length,
        elegido: mejor.participante_id,
        correo: limpiar(mejor.correo_institucional)
      });
    }
  }

  return { porNombre, duplicados, sinNombre };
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
 *        { nombre, fuente, horas_aprobadas, en_espera_qc, no_aprobadas, supervisor, flag }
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
    for (const campo of CAMPOS_BUZON) {
      registro[campo] = limpiar(original?.[campo]);
    }
    for (const campo of CAMPOS_BOOL) {
      registro[campo] = original?.[campo] === true;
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

    // Los datos de la RPC (correo, participante_id, head_mount, que_falta) y los
    // booleanos: el nombre se repite entre CUENTAS DISTINTAS (mismo nombre, dos
    // participantes). El mejor dato es el de la fila más completa — la que tiene
    // correo y buzón — y un `true` siempre le gana a un `false` (si una de las dos
    // cuentas dice que ya tiene buzón, para esa persona es cierto).
    for (const campo of [...CAMPOS_BUZON, ...CAMPOS_BOOL]) {
      if (previo[campo] === registro[campo]) continue;
      duplicado.diferencias.push(`${campo}: "${previo[campo]}" vs "${registro[campo]}"`);
      if (!previo[campo] && registro[campo]) previo[campo] = registro[campo];
    }

    for (const campo of CAMPOS) {
      if (previo[campo] === registro[campo]) continue;
      duplicado.diferencias.push(`${campo}: "${previo[campo]}" vs "${registro[campo]}"`);

      // "Sin supervisor" NO es un dato: es la ausencia de supervisor.  Si una
      // fila lo tiene y la otra trae un supervisor real, gana el real; al revés
      // de lo que pasaba antes, donde "Sin supervisor" bloqueaba al bueno.
      if (campo === 'supervisor') {
        if (esSinSupervisor(previo[campo]) && !esSinSupervisor(registro[campo])) {
          previo[campo] = registro[campo];
        }
        continue;
      }

      if (!previo[campo] && registro[campo]) previo[campo] = registro[campo];
    }
    // El flag es acumulativo: si una fila trae unos pendientes y otra fila trae
    // otros, se unen para no perder ninguno ("firma" + "datos bancarios").
    previo.flag = unirFlags(previo.flag, registro.flag);
    repetidos.set(clave, duplicado);
  }

  return {
    registros: Array.from(unicos.values()),
    duplicados: Array.from(repetidos.values()),
    sinNombre
  };
}

// ---------------------------------------------------------------------------
// Flag: qué le falta a cada persona
// ---------------------------------------------------------------------------

function escaparRegex(texto = '') {
  return String(texto).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Posición de un pendiente en el orden en que los muestra el dashboard
function posicionFaltante(item = '') {
  const idx = FALTANTES_CONOCIDOS.indexOf(limpiar(item).toLocaleLowerCase());
  return idx === -1 ? FALTANTES_CONOCIDOS.length : idx;
}

// Deja los pendientes en el orden del dashboard (capacitación → examen → firma
// → datos bancarios); lo no reconocido va al final, en su orden original.
function ordenarFaltantes(items = []) {
  return [...items].sort((a, b) => posicionFaltante(a) - posicionFaltante(b));
}

/**
 * Une varios flags en uno solo, sin repetir pendientes.
 * Se usa al fusionar nombres repetidos: si una fila dice "firma" y la otra
 * "datos bancarios", el resultado es "firma, datos bancarios" (nunca se pierde
 * un pendiente).
 */
function unirFlags(...flags) {
  const items = flags
    .flatMap((flag) => limpiar(flag).split(','))
    .map(limpiar)
    .filter(Boolean);

  return ordenarFaltantes([...new Set(items)]).join(', ');
}

/**
 * Separa un texto de pendientes que venga todo junto.
 * El dashboard pinta un chip por pendiente, pero si algún día cambia el layout
 * y el texto llega pegado ("examenfirmadatos bancarios") se buscan los
 * pendientes conocidos dentro del texto.
 */
function separarFaltantes(texto = '') {
  const normalizado = limpiar(texto);
  if (!normalizado) return '';

  const patron = new RegExp(
    [...FALTANTES_CONOCIDOS].sort((a, b) => b.length - a.length).map(escaparRegex).join('|'),
    'gi'
  );
  const encontrados = (normalizado.match(patron) || []).map((t) => t.toLocaleLowerCase());

  // Si no reconoce ningún pendiente, devuelve el texto tal cual (mejor eso que perderlo)
  if (encontrados.length === 0) return normalizado;
  return [...new Set(encontrados)].join(', ');
}

/**
 * Calcula el Flag a partir de la celda "Qué le falta".
 *
 *   · Sin pendientes ("al día", celda vacía) → '' (string vacío)
 *   · Con pendientes → lista exacta separada por comas:
 *       "examen, firma, datos bancarios"
 *       "capacitación"
 *       "datos bancarios"
 *
 * @param {object} registro
 *        { faltas: string[], texto_falta: string, al_dia: boolean }
 */
function calcularFlag({ faltas = [], texto_falta: texto = '', al_dia = false } = {}) {
  const items = (Array.isArray(faltas) ? faltas : [])
    .map(limpiar)
    .filter((item) => item && !/^al\s*d[ií]a$/i.test(item));

  if (items.length > 0) return ordenarFaltantes([...new Set(items)]).join(', ');

  const textoLimpio = limpiar(texto);
  if (al_dia || !textoLimpio || /^al\s*d[ií]a$/i.test(textoLimpio)) return '';

  return separarFaltantes(textoLimpio);
}

// ---------------------------------------------------------------------------
// Limpieza: filas que ya no aparecen en el dashboard
// ---------------------------------------------------------------------------

/**
 * Calcula qué nombres de la tabla ya no están en la corrida actual.
 * Bloquea la limpieza (devuelve ausentes = []) cuando la corrida trajo muy
 * pocas filas: así una página a medio cargar o un login fallido no vacía la
 * tabla completa.  La tabla de snapshots no se toca: el histórico se conserva.
 *
 * @param {string[]} existentes nombres que hay hoy en Supabase
 * @param {string[]} actuales   nombres leídos del dashboard en esta corrida
 * @param {{minimo?: number, ratio?: number}} opciones
 * @returns {{ ausentes: string[], bloqueado: boolean, motivo: string }}
 */
function calcularAusentes(existentes = [], actuales = [], opciones = {}) {
  const minimo = opciones.minimo ?? MIN_FILAS_PARA_PURGAR;
  const ratio = opciones.ratio ?? RATIO_MINIMO_PURGA;

  const presentes = new Set((actuales || []).map((n) => limpiar(n).toLocaleLowerCase()));
  const ausentes = (existentes || []).filter((n) => !presentes.has(limpiar(n).toLocaleLowerCase()));

  if (ausentes.length === 0) return { ausentes: [], bloqueado: false, motivo: '' };

  if (presentes.size < minimo) {
    return {
      ausentes: [],
      bloqueado: true,
      motivo: `la corrida trajo ${presentes.size} nombre(s) (mínimo ${minimo})`
    };
  }
  if (presentes.size < (existentes || []).length * ratio) {
    return {
      ausentes: [],
      bloqueado: true,
      motivo: `la corrida trajo ${presentes.size} de ${existentes.length} nombre(s) (menos del ${Math.round(ratio * 100)}%)`
    };
  }

  return { ausentes, bloqueado: false, motivo: '' };
}

/**
 * Variante de `calcularAusentes` para la limpieza del scraper, con filas
 * protegidas.
 *
 * Las filas que creo el formulario de apply (`origen = 'apply'`, o cualquier
 * fila que ya tenga `payment_token`) NO son parte del roster del dashboard:
 * son candidatos con datos de pago. Si la limpieza las borrara por no
 * aparecer en el scrape, se perderia el Binance ID y el link ya repartido.
 * Por eso se excluyen del borrado antes de calcular los ausentes.
 *
 * @param {Array<{nombre: string, origen?: string|null, payment_token?: string|null}>} existentesDB
 *        filas tal cual salen de Supabase (nombre, origen, payment_token)
 * @param {string[]} actuales nombres leidos del dashboard en esta corrida
 * @param {{minimo?: number, ratio?: number}} opciones
 * @returns {{ ausentes: string[], bloqueado: boolean, motivo: string }}
 */
function calcularAusentesProtegidos(existentesDB = [], actuales = [], opciones = {}) {
  const minimo = opciones.minimo ?? MIN_FILAS_PARA_PURGAR;
  const ratio = opciones.ratio ?? RATIO_MINIMO_PURGA;

  const presentes = new Set((actuales || []).map((n) => limpiar(n).toLocaleLowerCase()));

  // Protegidas: candidatos del apply y cualquier fila que ya tenga token de
  // pago. Se comparan por nombre normalizado, igual que el resto.
  const protegidos = new Set(
    (existentesDB || [])
      .filter((r) => r.origen === 'apply' || r.payment_token)
      .map((r) => limpiar(r.nombre).toLocaleLowerCase())
  );

  const ausentes = (existentesDB || [])
    .filter((r) => !presentes.has(limpiar(r.nombre).toLocaleLowerCase()))
    .filter((r) => !protegidos.has(limpiar(r.nombre).toLocaleLowerCase()))
    .map((r) => r.nombre);

  if (ausentes.length === 0) return { ausentes: [], bloqueado: false, motivo: '' };

  const existentesCount = (existentesDB || []).length;

  if (presentes.size < minimo) {
    return {
      ausentes: [],
      bloqueado: true,
      motivo: `la corrida trajo ${presentes.size} nombre(s) (mínimo ${minimo})`
    };
  }
  if (presentes.size < existentesCount * ratio) {
    return {
      ausentes: [],
      bloqueado: true,
      motivo: `la corrida trajo ${presentes.size} de ${existentesCount} nombre(s) (menos del ${Math.round(ratio * 100)}%)`
    };
  }

  return { ausentes, bloqueado: false, motivo: '' };
}

module.exports = {
  CAMPOS,
  CAMPOS_BUZON,
  CAMPOS_BOOL,
  CAMPOS_TODOS,
  FALTANTES_CONOCIDOS,
  SIN_SUPERVISOR,
  ESTADO_INACTIVO,
  limpiar,
  claveDe,
  esSinSupervisor,
  calcularEstado,
  nombresInactivos,
  tienePasosPendientes,
  puntuarAsignacion,
  elegirAsignacion,
  prepararSupervisores,
  prepararBuzones,
  prepararRegistros,
  calcularFlag,
  separarFaltantes,
  unirFlags,
  ordenarFaltantes,
  calcularAusentes,
  calcularAusentesProtegidos
};
