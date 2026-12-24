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

// El reloj solo hace que la reserva esté pendiente: NUNCA inicia un uso.
// Una entrega existe únicamente cuando la administradora registra handed_over_at.
export function vehicleState(vehicleId, confirmed, now = new Date()) {
  const at = now.getTime();
  const relevant = confirmed.filter(b => b.vehicle_id === vehicleId && b.status === 'confirmed');
  const inUse = relevant.filter(b => !!b.handed_over_at)
    .sort((a, b) => new Date(a.handed_over_at) - new Date(b.handed_over_at));
  if (inUse.length) {
    const booking = inUse[0];
    return { status: 'en-uso', booking, late: new Date(booking.ends_at).getTime() <= at };
  }
  const due = relevant.filter(b => new Date(b.starts_at).getTime() <= at)
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  if (due.length) return { status: 'pendiente', booking: due[0], late: false };
  const future = relevant.filter(b => new Date(b.starts_at).getTime() > at)
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  return future.length
    ? { status: 'reservada', booking: future[0], late: false }
    : { status: 'disponible', booking: null, late: false };
}

// El segundo turno vencido aparece bloqueado, no «en uso».
// Solo la entrega manual transforma una reserva en uso real.
export function bookingDisplayState(booking, confirmed, now = new Date(), currentState = null) {
  if (booking.status !== 'confirmed') return booking.status;
  const state = currentState || vehicleState(booking.vehicle_id, confirmed, now);
  if (booking.handed_over_at) return state.booking?.id === booking.id ? 'en-uso' : 'bloqueada';
  if (new Date(booking.starts_at) > now) return 'reservada';
  return state.status === 'pendiente' && state.booking?.id === booking.id
    ? 'pendiente' : 'bloqueada';
}

export function conflictWithConfirmed(vehicleId, starts, ends, confirmed) {
  return confirmed.find(b => b.vehicle_id === vehicleId && b.status === 'confirmed'
    && overlap(starts, ends, b.starts_at, b.ends_at));
}

const displayFormatter = new Intl.DateTimeFormat('es-ES', {
    timeZone: ZONE, day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
export function formatMadrid(instant) { return displayFormatter.format(new Date(instant));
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

// Frozen filter values: history pages and CSV must use a consistent search.
export function historyFilters({vehicle='', seller='', from='', to=''} = {}) {
  if (from && to && from > to) throw new Error('El inicio del filtro no puede ser posterior al fin.');
  const filters = {vehicle, seller: seller.trim().slice(0,100), from: from ? madridToISOString(from+'T00:00') : '', to: ''};
  if (to) { const day = new Date(to+'T12:00:00Z'); day.setUTCDate(day.getUTCDate()+1); filters.to=madridToISOString(day.toISOString().slice(0,10)+'T00:00'); }
  return Object.freeze(filters);
}
export function historyStatus(booking, confirmed, now = new Date()) {
  if (booking.status==='completed') return 'Devuelta';
  if (booking.status==='cancelled') return 'Cancelada';
  const state=bookingDisplayState(booking,confirmed,now);
  return ({reservada:'Reservada',pendiente:'Inicio pendiente',bloqueada:'Bloqueada','en-uso':new Date(booking.ends_at)<=now?'En uso · retrasada':'En uso'})[state] || 'Estado no verificado';
}

// PostgREST filters: literal LIKE escape, including original backslashes.
export function literalLike(value) { return '%'+String(value).replace(/[\\%_]/g,'\\$&')+'%'; }
export function snapshotIdentity(booking, snapshot) {
  return snapshot ? {plate:snapshot.plate_snapshot,model:snapshot.model_snapshot,seller:snapshot.seller_snapshot,evidence:'Datos registrados al crear la reserva'} : {plate:'No consta',model:'No consta',seller:booking.seller,evidence:'Sin snapshot histórico; matrícula/modelo no verificados'};
}

export const PURGE_PHRASE='BORRAR HISTÓRICO';
export function inventoryFields(plate,model){
  const p=String(plate??'').trim().toUpperCase(),m=String(model??'').trim();
  if(p.length<3||p.length>20||m.length<2||m.length>100)throw new Error('Matrícula de 3 a 20 caracteres y modelo de 2 a 100.');
  return {plate:p,model:m};
}
export function backupMetadata(payload){
  if(!payload||payload.schema_version!==1||!payload.backup_at||!Number.isFinite(Date.parse(payload.backup_at))||!Array.isArray(payload.bookings)||!Array.isArray(payload.events)||!Number.isInteger(payload.booking_count)||!Number.isInteger(payload.event_count)||payload.booking_count!==payload.bookings.length||payload.event_count!==payload.events.length||typeof payload.digest!=='string'||!/^[a-f0-9]{64}$/.test(payload.digest))throw new Error('Copia incompleta o no verificable; no se permite borrar.');
  const ids=new Set(payload.bookings.map(b=>b.id));
  if(ids.size!==payload.bookings.length||payload.bookings.some(b=>!b.id||!['completed','cancelled'].includes(b.status))||new Set(payload.events.map(e=>String(e.id))).size!==payload.events.length||payload.events.some(e=>!((typeof e.id==='string'&&/^[0-9]+$/.test(e.id))||Number.isSafeInteger(e.id))||!ids.has(e.booking_id)))throw new Error('La copia contiene registros no cerrados o eventos incongruentes.');
  return {schema_version:payload.schema_version,backup_at:payload.backup_at,booking_count:payload.booking_count,event_count:payload.event_count,digest:payload.digest};
}
export function safeCsvCell(value){let text=String(value??'');if(/^[\s]*[=+\-@\t\r]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';}
export function closedHistoryCsv(payload){
  const meta=backupMetadata(payload);
  const row=values=>values.map(safeCsvCell).join(';');
  const lines=[row(['tipo_registro','id','id_reserva','id_vehiculo','vendedor','matricula_snapshot','modelo_snapshot','estado_o_evento','inicio_previsto_utc','fin_previsto_utc','fecha_evento_utc','registro_json_completo'])];
  const {digest,...fileMeta}=meta;
  lines.push(row(['metadata','','','','','','','','','','',JSON.stringify(fileMeta)]));
  for(const b of payload.bookings)lines.push(row(['booking',b.id,b.id,b.vehicle_id,b.seller,'','',b.status,b.starts_at,b.ends_at,b.created_at,JSON.stringify(b)]));
  for(const e of payload.events)lines.push(row(['event',e.id,e.booking_id,e.vehicle_id,e.seller_snapshot,e.plate_snapshot,e.model_snapshot,e.event_type,e.planned_start_snapshot,e.planned_end_snapshot,e.happened_at,JSON.stringify(e)]));
  return '\uFEFF'+lines.join('\r\n');
}
