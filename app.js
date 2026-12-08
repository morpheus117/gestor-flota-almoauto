// Interfaz. Las operaciones que modifican datos pasan por funciones SQL (RPC),
// no por INSERT/UPDATE directos desde el navegador.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
import { madridLocal, madridToISOString, formatMadrid, conflictWithConfirmed, vehicleState, bookingDisplayState } from './logic.mjs';

const $ = id => document.getElementById(id);
let db = null;
let me = null;
let vehicles = [];
let confirmed = [];
let history = [];
let refreshTimer = null;
let loading = false;

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}
function showMessage(message, type = 'error') {
  const box = $('globalMessage');
  box.textContent = message;
  box.className = `notice ${type}`;
  box.hidden = !message;
  if (message) window.scrollTo({ top: 0, behavior: 'smooth' });
}
function formError(message) {
  $('formError').textContent = message;
  $('formError').hidden = !message;
}
function errorText(error) {
  if (error?.code === '23P01' || /exclusion constraint|overlap|CONFLICTO/i.test(error?.message ?? '')) {
    return 'CONFLICTO: esa furgoneta ya tiene una reserva confirmada en ese horario. Selecciona otra franja.';
  }
  return error?.message || 'No ha sido posible completar la operación.';
}
function setLoggedIn(logged) {
  $('loginSection').hidden = logged;
  $('dashboard').hidden = !logged;
  $('logoutBtn').hidden = !logged;
  $('userLabel').hidden = !logged;
  $('userLabel').textContent = logged ? (me?.display_name || '') : '';
}
function formatBadge(value, late = false) {
  if (late) return '<span class="pill retrasada">● Retrasada</span>';
  const labels = { 'disponible': 'Disponible', 'reservada': 'Reservada', 'en-uso': 'En uso', 'bloqueada': 'Bloqueada' };
  return `<span class="pill ${value}">● ${labels[value] || value}</span>`;
}
function defaultDates() {
  const start = new Date(Date.now() + 20 * 60 * 1000);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  $('startsAt').value = madridLocal(start);
  $('endsAt').value = madridLocal(end);
}

async function checkStaffAndOpen() {
  const { data: sessionData, error: sessionError } = await db.auth.getUser();
  if (sessionError || !sessionData.user) {
    setLoggedIn(false);
    return;
  }
  const { data: staff, error: staffError } = await db.from('staff')
    .select('id,display_name').eq('id', sessionData.user.id).maybeSingle();
  if (staffError) throw staffError;
  if (!staff) {
    await db.auth.signOut();
    setLoggedIn(false);
    showMessage('Tu usuario existe, pero no está autorizado. El administrador debe incluirte en la tabla staff.');
    return;
  }
  me = staff;
  setLoggedIn(true);
  defaultDates();
  await loadData();
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => { if (!document.hidden) loadData(true); }, 30_000);
}

// La administradora selecciona un archivo local. NO publicamos las matrículas
// reales en un JSON accesible desde GitHub Pages.
async function importVehicles() {
  const file = $('fleetFile').files[0];
  if (!file) return showMessage('Selecciona antes un archivo JSON con las seis furgonetas.');
  $('importFleetBtn').disabled = true;
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed) || parsed.length !== 6) {
      throw new Error('El archivo tiene que contener exactamente seis furgonetas.');
    }
    const cleaned = parsed.map(v => ({
      plate: String(v.plate ?? '').trim().toUpperCase(),
      model: String(v.model ?? '').trim(),
    }));
    if (cleaned.some(v => v.plate.length < 3 || v.plate.length > 20 || v.model.length < 2 || v.model.length > 100)) {
      throw new Error('Comprueba las seis matrículas y sus modelos.');
    }
    if (new Set(cleaned.map(v => v.plate)).size !== 6) throw new Error('Hay matrículas duplicadas.');
    if (!window.confirm('¿Importar estas seis furgonetas? Esta carga inicial solo se hace una vez.')) return;
    const { error } = await db.rpc('initialize_vehicles', { p_vehicles: cleaned });
    if (error) throw error;
    await loadData(true);
    showMessage('Las seis furgonetas se han importado correctamente.', 'success');
  } catch (error) {
    showMessage('No se pudo importar la flota: ' + errorText(error));
  } finally { $('importFleetBtn').disabled = false; }
}

async function loadData(silent = false) {
  if (loading || !me) return;
  loading = true;
  try {
    // Dos lecturas separadas: todas las reservas confirmadas y 80 eventos históricos.
    const [fleetResponse, openResponse, historyResponse] = await Promise.all([
      db.from('vehicles').select('id,plate,model,active').order('plate', { ascending: true }),
      db.from('bookings').select('*').eq('status', 'confirmed').order('starts_at', { ascending: true }).limit(1000),
      db.from('bookings').select('*').neq('status', 'confirmed').order('created_at', { ascending: false }).limit(80),
    ]);
    for (const response of [fleetResponse, openResponse, historyResponse]) {
      if (response.error) throw response.error;
    }
    vehicles = fleetResponse.data;
    confirmed = openResponse.data;
    history = historyResponse.data;
    render();
    if (!silent) showMessage('Información actualizada.', 'success');
  } catch (error) {
    showMessage('Error al actualizar: ' + errorText(error));
  } finally {
    loading = false;
  }
}

function render() {
  const now = new Date();
  const states = vehicles.map(v => ({ vehicle: v, state: vehicleState(v.id, confirmed, now) }));
  $('totalStat').textContent = vehicles.length;
  $('availableStat').textContent = states.filter(x => x.state.status === 'disponible').length;
  $('reservedStat').textContent = states.filter(x => x.state.status === 'reservada').length;
  $('inUseStat').textContent = states.filter(x => x.state.status === 'en-uso').length;
  $('updatedAt').textContent = 'Actualizado ' + new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(now);
  $('demoWarning').hidden = !vehicles.some(v => v.plate.startsWith('DEMO-'));
  $('setupFleet').hidden = vehicles.length > 0;

  $('fleetGrid').innerHTML = states.map(({ vehicle, state }) => {
    let nextText = 'Sin reservas pendientes';
    if (state.booking) nextText = state.status === 'en-uso'
      ? `${escapeHtml(state.booking.seller)} · Hasta ${escapeHtml(formatMadrid(state.booking.ends_at))}`
      : `Próxima: ${escapeHtml(formatMadrid(state.booking.starts_at))}`;
    if (state.late) nextText = `⚠ Devolución pendiente: ${escapeHtml(state.booking.seller)}`;
    return `<article class="vehicle-card">
      <div class="vehicle-top"><div class="vehicle-symbol" aria-hidden="true">🚐</div>${formatBadge(state.status, state.late)}</div>
      <div class="plate">${escapeHtml(vehicle.plate)}</div><div class="model">${escapeHtml(vehicle.model)}</div>
      <div class="vehicle-meta">${nextText}</div>
    </article>`;
  }).join('') || '<p class="empty">Todavía no hay vehículos.</p>';

  const selected = $('vehicleId').value;
  $('vehicleId').innerHTML = '<option value="">Selecciona un vehículo</option>'
    + vehicles.filter(v => v.active).map(v => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.plate)} · ${escapeHtml(v.model)}</option>`).join('');
  if (vehicles.some(v => v.id === selected && v.active)) $('vehicleId').value = selected;

  $('activeRows').innerHTML = confirmed.map(b => {
    const vehicle = vehicles.find(v => v.id === b.vehicle_id);
    const display = bookingDisplayState(b, confirmed, now);
    const late = display === 'en-uso' && new Date(b.ends_at) <= now;
    const badge = late ? formatBadge('en-uso', true) : formatBadge(display);
    // Un turno pendiente que nunca pudo iniciarse porque otro sigue abierto
    // puede cancelarse sin registrar una devolución ficticia.
    const action = display === 'en-uso'
      ? `<button class="button small primary" type="button" data-action="return" data-id="${escapeHtml(b.id)}">Registrar devolución</button>`
      : `<button class="button small ghost-danger" type="button" data-action="cancel" data-id="${escapeHtml(b.id)}">Cancelar</button>`;
    return `<tr><td>${escapeHtml(vehicle?.plate || '—')}</td><td>${escapeHtml(b.seller)}</td>
      <td>${escapeHtml(formatMadrid(b.starts_at))}</td><td>${escapeHtml(formatMadrid(b.ends_at))}</td>
      <td>${badge}</td><td>${action}</td></tr>`;
  }).join('') || '<tr><td colspan="6" class="empty">No hay reservas confirmadas.</td></tr>';

  $('historyRows').innerHTML = history.map(b => {
    const vehicle = vehicles.find(v => v.id === b.vehicle_id);
    const finished = b.status === 'completed';
    return `<tr><td>${escapeHtml(vehicle?.plate || '—')}</td><td>${escapeHtml(b.seller)}</td>
      <td>${escapeHtml(formatMadrid(b.starts_at))}</td><td>${escapeHtml(formatMadrid(b.ends_at))}</td>
      <td>${finished ? 'Devuelta' : 'Cancelada'}</td>
      <td>${escapeHtml(formatMadrid(finished ? b.returned_at : b.cancelled_at))}</td></tr>`;
  }).join('') || '<tr><td colspan="6" class="empty">Todavía no hay movimientos históricos.</td></tr>';
}

$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  showMessage('');
  $('loginBtn').disabled = true;
  try {
    const { error } = await db.auth.signInWithPassword({
      email: $('email').value.trim(), password: $('password').value,
    });
    if (error) throw error;
    $('password').value = '';
    await checkStaffAndOpen();
  } catch (error) { showMessage('No se pudo acceder: ' + errorText(error)); }
  finally { $('loginBtn').disabled = false; }
});

$('bookingForm').addEventListener('submit', async e => {
  e.preventDefault();
  formError('');
  const vehicleId = $('vehicleId').value;
  const seller = $('seller').value.trim();
  let startsAt, endsAt;
  try {
    startsAt = $('startsNow').checked ? new Date().toISOString() : madridToISOString($('startsAt').value);
    endsAt = madridToISOString($('endsAt').value);
    if (new Date(startsAt).getTime() < Date.now() - 120000) throw new Error('El inicio debe ser actual o futuro.');
    if (new Date(endsAt) <= new Date(startsAt)) throw new Error('La hora de fin debe ser posterior a la de inicio.');
    if (new Date(endsAt) - new Date(startsAt) > 30 * 24 * 3600_000) throw new Error('La duración no puede superar 30 días.');
    const current = vehicleState(vehicleId, confirmed);
    if (current.status === 'en-uso') throw new Error('EN USO: no se pueden crear reservas hasta que la administradora registre su devolución.');
    const conflict = conflictWithConfirmed(vehicleId, startsAt, endsAt, confirmed);
    if (conflict) throw new Error(`CONFLICTO: ${conflict.seller} tiene una reserva de ${formatMadrid(conflict.starts_at)} a ${formatMadrid(conflict.ends_at)}.`);
  } catch (error) { formError(errorText(error)); return; }

  $('bookBtn').disabled = true;
  try {
    const { error } = await db.rpc('create_booking', {
      p_vehicle_id: vehicleId, p_seller: seller, p_starts_at: startsAt, p_ends_at: endsAt,
    });
    if (error) throw error;
    formError('');
    $('seller').value = '';
    $('startsNow').checked = false;
    $('startsAt').disabled = false;
    $('startsAt').required = true;
    defaultDates();
    await loadData(true);
    showMessage('Reserva registrada por la administradora. Se bloqueará automáticamente desde su inicio hasta registrar la devolución.', 'success');
  } catch (error) {
    formError(errorText(error));
    await loadData(true);
  } finally { $('bookBtn').disabled = false; }
});

$('activeRows').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const booking = confirmed.find(x => x.id === btn.dataset.id);
  if (!booking) return;
  const question = action === 'return'
    ? `¿Confirmas que la furgoneta ya se ha devuelto físicamente?\nVendedor: ${booking.seller}`
    : `¿Cancelar la reserva futura de ${booking.seller}?`;
  if (!window.confirm(question)) return;
  btn.disabled = true;
  try {
    const { error } = await db.rpc(action === 'return' ? 'return_booking' : 'cancel_booking', { p_booking_id: booking.id });
    if (error) throw error;
    await loadData(true);
    showMessage(action === 'return' ? 'Devolución registrada. Vehículo liberado.' : 'Reserva cancelada. Franja liberada.', 'success');
  } catch (error) { showMessage(errorText(error)); await loadData(true); }
  finally { btn.disabled = false; }
});

$('refreshBtn').addEventListener('click', () => loadData());
$('importFleetBtn').addEventListener('click', importVehicles);
$('startsNow').addEventListener('change', () => {
  const immediate = $('startsNow').checked;
  $('startsAt').disabled = immediate;
  $('startsAt').required = !immediate;
  if (immediate) {
    $('startsAt').value = madridLocal(new Date());
    $('endsAt').value = madridLocal(new Date(Date.now() + 60 * 60 * 1000));
  }
});
// Cambio de estado en el instante previsto, sin depender de una acción del usuario.
setInterval(() => { if (me && !document.hidden) render(); }, 5_000);
$('logoutBtn').addEventListener('click', async () => {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  me = null;
  vehicles = []; confirmed = []; history = [];
  await db.auth.signOut();
  setLoggedIn(false);
  showMessage('Sesión cerrada.', 'success');
});

async function boot() {
  if (!SUPABASE_URL.startsWith('https://') || SUPABASE_URL.includes('TU-PROYECTO')
      || !SUPABASE_PUBLISHABLE_KEY.startsWith('sb_publishable_')
      || SUPABASE_PUBLISHABLE_KEY.includes('SUSTITUIR')) {
    showMessage('Configuración pendiente: edita config.js con la URL y la Publishable key de tu proyecto Supabase.');
    $('loginBtn').disabled = true;
    return;
  }
  db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  try { await checkStaffAndOpen(); }
  catch (error) { showMessage('No se pudo iniciar la aplicación: ' + errorText(error)); }
}
boot();