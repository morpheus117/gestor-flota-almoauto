// Lógica pura, independiente del navegador y de Supabase.
// Toda fecha de formulario es HORA LOCAL DE MADRID, no la zona horaria del dispositivo.
export const ZONE = 'Europe/Madrid';
const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function madridLocal(instant) {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) throw new Error('Fecha inválida.');
  const p = Object.fromEntries(formatter.formatToParts(date).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function madridToISOString(local) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) {
    throw new Error('Introduce una fecha y una hora completas.');
  }
  const [year, month, day, hour, minute] = local.match(/\d+/g).map(Number);
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  // Madrid está en UTC+1 o UTC+2; prueba ambos para detectar saltos de hora.
  const possible = [1, 2]
    .map(offset => new Date(naive - offset * 60 * 60 * 1000))
    .filter(date => madridLocal(date) === local);
  if (possible.length === 0) throw new Error('Esa hora no existe en Madrid por el cambio de horario.');
  if (possible.length > 1) throw new Error('Esa hora se repite por el cambio de horario. Selecciona otra.');
  return possible[0].toISOString();
}

export function overlap(aStart, aEnd, bStart, bEnd) {
  return new Date(aStart) < new Date(bEnd) && new Date(bStart) < new Date(aEnd);
}

export function vehicleState(vehicleId, confirmed, now = new Date()) {
  const at = now.getTime();
  const relevant = confirmed.filter(b => b.vehicle_id === vehicleId && b.status === 'confirmed');
  const ongoing = relevant
    .filter(b => new Date(b.starts_at).getTime() <= at)
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  if (ongoing.length) {
    const booking = ongoing[0];
    return { status: 'en-uso', booking, late: new Date(booking.ends_at).getTime() <= at };
  }
  const future = relevant
    .filter(b => new Date(b.starts_at).getTime() > at)
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  return future.length
    ? { status: 'reservada', booking: future[0], late: false }
    : { status: 'disponible', booking: null, late: false };
}

// Un segundo turno cuyo inicio haya vencido NO está en uso físico: permanece
// bloqueado hasta que la administradora cierre el turno anterior.
export function bookingDisplayState(booking, confirmed, now = new Date()) {
  if (booking.status !== 'confirmed') return booking.status;
  if (new Date(booking.starts_at) > now) return 'reservada';
  const actual = vehicleState(booking.vehicle_id, confirmed, now).booking;
  return actual?.id === booking.id ? 'en-uso' : 'bloqueada';
}

export function conflictWithConfirmed(vehicleId, starts, ends, confirmed) {
  return confirmed.find(b => b.vehicle_id === vehicleId && b.status === 'confirmed'
    && overlap(starts, ends, b.starts_at, b.ends_at));
}

export function formatMadrid(instant) {
  return new Intl.DateTimeFormat('es-ES', {
    timeZone: ZONE, day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(instant));
}

/**
 * Opciones del selector de vehículos, con una opción explícita para toda la flota.
 * No usa el estado temporal de las reservas: los vehículos siguen siendo
 * consultables en el histórico incluso si se desactivan en el futuro.
 */
export function vehicleChoices(vehicles, { all = false, activeOnly = false } = {}) {
  const first = { value: '', label: all ? 'Todas las furgonetas' : 'Selecciona una furgoneta' };
  const entries = [...vehicles]
    .filter(v => !activeOnly || v.active)
    .sort((a, b) => String(a.plate).localeCompare(String(b.plate), 'es'))
    .map(v => ({ value: v.id, label: String(v.plate) }));
  return [first, ...entries];
}
