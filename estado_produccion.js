function numberOfHours(value) {
  const hours = Number(String(value ?? 0).trim().replace(',', '.'));
  return Number.isFinite(hours) ? hours : 0;
}

function calcularEstadoProduccion({
  horasHoy = 0,
  horas7d = 0,
  tieneHistorial = false,
  headMount = '',
}) {
  const horasHoyNum = numberOfHours(horasHoy);
  const horas7dNum = numberOfHours(horas7d);

  if (horasHoyNum > 0 || horas7dNum >= 3) return 'activo';
  if (horas7dNum !== 0) return undefined;
  if (tieneHistorial) return 'inactivo';

  const headMountNormalizado = String(headMount ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  return headMountNormalizado === 'entregado' ? 'en proceso' : null;
}

module.exports = { calcularEstadoProduccion };
