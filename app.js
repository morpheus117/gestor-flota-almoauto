// Interfaz. Las operaciones que modifican datos pasan por funciones SQL (RPC),
// no por INSERT/UPDATE directos desde el navegador.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, FORD_LOGO_APPROVED } from './config.js';
import { madridLocal, madridToISOString, formatMadrid, conflictWithConfirmed, vehicleState, bookingDisplayState, vehicleChoices, historyFilters, historyStatus } from './logic.mjs?v=5';

const $ = id => document.getElementById(id);
let db = null;
let me = null;
let vehicles = [];
let confirmed = [];
let history = [];
let historyPage = 0;
let historyTotal = 0;
const HISTORY_PAGE_SIZE = 50;
let refreshTimer = null;
let loading = false;
let loadPending = false;
let loadWaiters = [];
let fleetMarkupCache = null;
let activeMarkupCache = null;
let lastSync = null;
let dataReady = false;
let stale = false;
let actionBusy = false;
let historyRequest = 0;
let lookupRequest = 0;
let sessionEpoch = 0;
let appliedFilters = historyFilters();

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
// Miniaturas verificadas de Wikimedia Commons (CC BY-SA 4.0).
// Son ejemplos de cada familia, no fotos de las seis unidades reales.
// Se usan URL estáticas de 330 px en lugar de redirecciones a FilePath.
// Atribución y enlace a licencia en cada tarjeta.
const MODEL_PHOTOS = [
  { matches: ['e-transit'], file: 'Ford E-Transit 1X7A1522.jpg',
    thumb: 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/2e/Ford_E-Transit_1X7A1522.jpg/330px-Ford_E-Transit_1X7A1522.jpg', author: 'Alexander Migl' },
  { matches: ['tourneo custom'], file: 'Ford Tourneo Custom (2023) IMG 9655.jpg',
    thumb: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/7f/Ford_Tourneo_Custom_%282023%29_IMG_9655.jpg/330px-Ford_Tourneo_Custom_%282023%29_IMG_9655.jpg', author: 'Alexander Migl' },
  { matches: ['transit courier'], file: 'Ford Transit Courier (2nd generation) DSC 7943.jpg',
    thumb: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/48/Ford_Transit_Courier_%282nd_generation%29_DSC_7943.jpg/330px-Ford_Transit_Courier_%282nd_generation%29_DSC_7943.jpg', author: 'Alexander Migl' },
  { matches: ['transit connect'], file: 'Ford Transit Connect (3rd generation) IMG 3395.jpg',
    thumb: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/7f/Ford_Transit_Connect_%283rd_generation%29_IMG_3395.jpg/330px-Ford_Transit_Connect_%283rd_generation%29_IMG_3395.jpg', author: 'Alexander Migl' },
  { matches: ['transit custom'], file: 'Ford Transit Custom (2023) 1X7A1608.jpg',
    thumb: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/75/Ford_Transit_Custom_%282023%29_1X7A1608.jpg/330px-Ford_Transit_Custom_%282023%29_1X7A1608.jpg', author: 'Alexander Migl' },
  { matches: ['transit'], file: '2021 Ford Transit 350.jpg',
    thumb: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/2021_Ford_Transit_350.jpg/330px-2021_Ford_Transit_350.jpg', author: 'DestinationFearFan' },
];
function modelPhoto(model) {
  const lower = String(model).toLowerCase();
  const match = MODEL_PHOTOS.find(p => p.matches.some(key => lower.includes(key)));
  if (!match) return '<div class="vehicle-miniature empty-mini" aria-hidden="true">🚐</div>';
  const filePage = 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(match.file);
  return `<figure class="vehicle-miniature">
    <img alt="Miniatura ilustrativa de ${escapeHtml(model)}" src="${escapeHtml(match.thumb)}"
      loading="lazy" decoding="async" width="116" height="82"
      onerror="this.hidden=true;this.parentElement.classList.add('is-missing')">
    <span class="mini-fallback" aria-hidden="true">🚐</span>
    <figcaption class="mini-credit">
      <a href="${escapeHtml(filePage)}" target="_blank" rel="noopener noreferrer"
        title="Foto: ${escapeHtml(match.author)}. Licencia CC BY-SA 4.0. Miniatura ajustada al recuadro.">
        Foto: ${escapeHtml(match.author)} · CC BY-SA 4.0</a>
    </figcaption>
  </figure>`;
}

// No se modifica la selección durante el refresco automático.
// El desplegable histórico permite 'Todas' y matrículas individuales.
function syncVehicleSelect(id, { all = false, activeOnly = false } = {}) {
  const select = $(id);
  const options = vehicleChoices(vehicles, { all, activeOnly });
  const fingerprint = JSON.stringify(options);
  if (select.dataset.optionsFingerprint === fingerprint) return;
  const previous = select.value;
  select.innerHTML = options.map(o =>
    `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`
  ).join('');
  select.value = options.some(o => o.value === previous) ? previous : '';
  select.dataset.optionsFingerprint = fingerprint;
}
function formatBadge(value, late = false) {
  if (late) return '<span class="pill retrasada">● Retrasada</span>';
  const labels = { 'disponible': 'Disponible', 'reservada': 'Reservada', 'pendiente': 'Inicio pendiente', 'en-uso': 'En uso', 'bloqueada': 'Bloqueada' };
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
  sessionEpoch++;
  setLoggedIn(true);
  defaultDates();
  await loadData();
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => { if (!document.hidden) loadData(true); }, 30_000);
}

// La administradora selecciona un archivo local. NO publicamos las matrículas
// reales en un JSON accesible desde GitHub Pages.
async function importVehicles() {
  if(!me || !dataReady || stale || actionBusy || vehicles.length) return;
  const epoch=sessionEpoch;
  const file = $('fleetFile').files[0];
  if (!file) return showMessage('Selecciona antes un archivo JSON con las seis furgonetas.');
  actionBusy=true; render();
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
    if(epoch!==sessionEpoch || !me) return;
    const { data, error } = await db.rpc('initialize_vehicles', { p_vehicles: cleaned });
    if (error) throw error;
    if(epoch!==sessionEpoch || !me) return;
    await loadData(true);
    if(epoch!==sessionEpoch || !me) return;
    if(data===0) showMessage('La flota ya estaba inicializada. No se han importado vehículos.', 'warning');
    else if(data===6) showMessage('Las seis furgonetas se han importado correctamente.', 'success');
    else showMessage('Resultado no esperado de la importación. Comprueba el inventario antes de continuar.');
  } catch (error) {
    if(epoch===sessionEpoch && me) showMessage('No se pudo importar la flota: ' + errorText(error));
  } finally { if(epoch===sessionEpoch){actionBusy=false;if(me)render();} }
}

async function loadData(silent = false) {
  if (!me) return;
  if (loading) { loadPending=true; return new Promise(resolve=>loadWaiters.push(resolve)); }
  const epoch = sessionEpoch;
  loading = true;
  try {
    const [fleetResponse, openResponse] = await Promise.all([
      db.from('vehicles').select('id,plate,model,active').order('plate', { ascending: true }),
      db.from('bookings').select('*', {count:'exact'}).eq('status', 'confirmed').order('starts_at', { ascending: true }).order('id',{ascending:true}).range(0,999),
    ]);
    if (epoch !== sessionEpoch || !me) return;
    for (const response of [fleetResponse, openResponse]) if (response.error) throw response.error;
    if (openResponse.count !== openResponse.data.length) throw new Error('Hay más reservas de las que se pueden mostrar de forma segura. No se realizará ninguna operación hasta completar la consulta.');
    vehicles = fleetResponse.data;
    confirmed = openResponse.data;
    lastSync = new Date(); dataReady = true; stale = false;
    render();
    await loadHistory();
  } catch (error) {
    if (epoch !== sessionEpoch || !me) return;
    stale = true;
    render();
    if (!silent) showMessage('Error al actualizar: ' + errorText(error));
  } finally {
    loading = false;
    if(loadPending){
      loadPending=false;
      const waiters=loadWaiters;loadWaiters=[];
      try{if(me) await loadData(true);}finally{waiters.forEach(resolve=>resolve());}
    }
  }
}

function render() {
  const now = new Date();
  const states = vehicles.map(v => ({ vehicle: v, state: vehicleState(v.id, confirmed, now) })).filter(x=>x.vehicle.active);
  $('totalStat').textContent = dataReady ? states.length : '—';
  $('availableStat').textContent = dataReady ? states.filter(x => x.state.status === 'disponible').length : '—';
  $('inUseStat').textContent = dataReady ? states.filter(x => x.state.status === 'en-uso').length : '—';
  $('reservedStat').textContent = dataReady ? states.filter(x => ['reservada', 'pendiente'].includes(x.state.status)).length : '—';
  $('updatedAt').textContent = lastSync ? 'Última consulta: '+formatMadrid(lastSync) : 'Sin consulta confirmada';
  $('syncWarning').hidden = !stale;
  $('bookBtn').disabled = !dataReady || stale || actionBusy;
  $('importFleetBtn').disabled = !dataReady || stale || actionBusy;
  $('demoWarning').hidden = !vehicles.some(v => v.plate.startsWith('DEMO-'));
  // Avisos derivados de los datos y la hora: nunca activan ni cierran usos.
  let overdue=0, awaiting=0, blocked=0;
  const alerts = confirmed.flatMap(b => {
    const vehicle = vehicles.find(v => v.id === b.vehicle_id);
    const plate = escapeHtml(vehicle?.plate || 'Furgoneta');
    const seller = escapeHtml(b.seller);
    const display = bookingDisplayState(b, confirmed, now);
    if (display === 'en-uso' && new Date(b.ends_at) <= now) {overdue++;
      return [`⚠ Devolución retrasada: ${plate}, ${seller}. Fin previsto: ${escapeHtml(formatMadrid(b.ends_at))}.`];}
    if (display === 'pendiente' && new Date(b.starts_at) <= now) {awaiting++;
      return [`⚠ Inicio pendiente de confirmación: ${plate}, ${seller}. Previsto: ${escapeHtml(formatMadrid(b.starts_at))}. Pulsa «Iniciar uso» si ya se entregó, o cancela la reserva.`];}
    if (display === 'bloqueada' && new Date(b.starts_at) <= now) {blocked++;
      return [`⛔ Reserva bloqueada: ${plate}, ${seller}. Hay otra reserva anterior sin resolver o una entrega pendiente de devolución.`];}
    return [];
  });
  $('alertsPanel').hidden = alerts.length === 0;
  $('attentionSummary').hidden=!dataReady;
  $('overdueStat').textContent=overdue;
  $('awaitingStat').textContent=awaiting;
  $('blockedStat').textContent=blocked;
  $('alertsCount').textContent = String(alerts.length);
  $('alertsList').innerHTML = alerts.map(a => `<li>${a}</li>`).join('');
  $('setupFleet').hidden = !dataReady || stale || vehicles.length > 0;

  const fleetMarkup = states.map(({ vehicle, state }) => {
    let nextText = 'Sin reservas pendientes';
    if (state.booking) nextText = state.status === 'en-uso'
      ? `Uso iniciado: ${escapeHtml(state.booking.seller)} · Hasta ${escapeHtml(formatMadrid(state.booking.ends_at))}`
      : state.status === 'pendiente'
        ? `⚠ Pendiente de inicio manual: ${escapeHtml(state.booking.seller)}`
        : `Próxima: ${escapeHtml(formatMadrid(state.booking.starts_at))}`;
    if (state.late) nextText = `⚠ Devolución pendiente: ${escapeHtml(state.booking.seller)}`;
    return `<article class="vehicle-card">
      <div class="vehicle-top"><div class="vehicle-symbol" aria-hidden="true">🚐</div>${formatBadge(state.status, state.late)}</div>
      <div class="vehicle-summary">
        ${modelPhoto(vehicle.model)}
        <div class="vehicle-details"><div class="plate">${escapeHtml(vehicle.plate)}</div><div class="model">${escapeHtml(vehicle.model)}</div></div>
      </div>
      <div class="vehicle-meta">${nextText}</div>
    </article>`;
  }).join('') || '<p class="empty">Todavía no hay vehículos.</p>';
  // El refresco de reloj ocurre cada 5 segundos: evitar descargar de nuevo
  // las fotos o cerrar el desplegable del historial cuando solo cambia la hora.
  if (fleetMarkup !== fleetMarkupCache) {
    $('fleetGrid').innerHTML = fleetMarkup;
    fleetMarkupCache = fleetMarkup;
  }
  syncVehicleSelect('vehicleId', {activeOnly: true});

  const activeMarkup = confirmed.map(b => {
    const vehicle = vehicles.find(v => v.id === b.vehicle_id);
    const display = bookingDisplayState(b, confirmed, now);
    const late = display === 'en-uso' && new Date(b.ends_at) <= now;
    const badge = late ? formatBadge('en-uso', true) : formatBadge(display);
    // La reserva NO pasa a «En uso» por el reloj. Solo este botón inicia físicamente el uso.
    const startButton = display === 'pendiente'
      ? `<button class="button small primary" type="button" data-action="handover" data-id="${escapeHtml(b.id)}">Iniciar uso</button>` : '';
    const action = display === 'en-uso'
      ? `<button class="button small primary" type="button" data-action="return" data-id="${escapeHtml(b.id)}">${new Date(b.ends_at) > now ? 'Devolución anticipada' : 'Registrar devolución'}</button>`
      : `${startButton}<button class="button small ghost-danger" type="button" data-action="cancel" data-id="${escapeHtml(b.id)}">Cancelar</button>`;
    const evidence = b.handed_over_at
      ? `<div class="proof-line">✓ Inicio real: ${escapeHtml(formatMadrid(b.handed_over_at))}</div>`
      : display === 'pendiente' ? '<div class="proof-line pending">Sin entrega: pulsa «Iniciar uso»</div>'
      : display === 'bloqueada' ? '<div class="proof-line pending">Entrega bloqueada por turno anterior</div>'
      : '<div class="proof-line pending">Aún no iniciada</div>';
    return `<tr><td>${escapeHtml(vehicle?.plate || '—')}</td><td>${escapeHtml(b.seller)}</td>
      <td>${escapeHtml(formatMadrid(b.starts_at))}</td><td>${escapeHtml(formatMadrid(b.ends_at))}</td>
      <td>${badge}${evidence}</td><td class="action-cell">${action}</td></tr>`;
  }).join('') || '<tr><td colspan="6" class="empty">No hay reservas confirmadas.</td></tr>';
  if (activeMarkup !== activeMarkupCache && !actionBusy) { $('activeRows').innerHTML=activeMarkup; activeMarkupCache=activeMarkup; }
  $('activeRows').querySelectorAll('button').forEach(btn=>{btn.disabled=!dataReady||stale||actionBusy;});

  // Solo repoblar si cambia el inventario; preservar todas las opciones y
  // el valor elegido por matrícula al refrescar reloj, reservas o histórico.
  syncVehicleSelect('historyVehicle', {all: true});
  syncVehicleSelect('lookupVehicle');

}

// Todos los usos pasados se conservan en PostgreSQL. Paginación y filtros de servidor.
function historyQuery(filters = appliedFilters) {
  const {vehicle:selectedVehicle,seller,from,to}=filters;
  let query = db.from('bookings').select('*', { count: 'exact' });
  if (selectedVehicle) query = query.eq('vehicle_id', selectedVehicle);
  if (seller) query = query.ilike('seller', '%' + seller.replace(/[%_]/g, '\\$&') + '%');
  if (from) query=query.gte('starts_at',from);
  if (to) query=query.lt('starts_at',to);
  return query;
}
function applyHistoryFilters() {
  try { appliedFilters=historyFilters({vehicle:$('historyVehicle').value,seller:$('historySeller').value,from:$('historyFrom').value,to:$('historyTo').value}); historyPage=0; loadHistory(); }
  catch(error) { showMessage(errorText(error)); }
}
async function loadHistory() {
  const request = ++historyRequest, epoch=sessionEpoch, page=historyPage, filters=appliedFilters;
  try {
    const { data, count, error } = await historyQuery(filters)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(page * HISTORY_PAGE_SIZE, (page + 1) * HISTORY_PAGE_SIZE - 1);
    if(request!==historyRequest || epoch!==sessionEpoch || !me) return;
    if (error) throw error;
    if(page>0 && count<=page*HISTORY_PAGE_SIZE){historyPage=Math.max(0,Math.ceil(count/HISTORY_PAGE_SIZE)-1);return loadHistory();}
    history = data || [];
    historyTotal = count || 0;
    renderHistory();
  } catch (error) { if(request===historyRequest && epoch===sessionEpoch && me){$('historyRows').innerHTML='<tr><td colspan="7" class="empty">No se pudo consultar el histórico. Pulsa Buscar para reintentar.</td></tr>';$('historyCount').textContent='Consulta no verificada';$('historyPrevBtn').disabled=true;$('historyNextBtn').disabled=true;showMessage('Error consultando el histórico: '+errorText(error));} }
}
function renderHistory() {
  $('historyRows').innerHTML = history.map(b => {
    const vehicle = vehicles.find(v => v.id === b.vehicle_id);
    const state = historyStatus(b,confirmed);
    const evidence = b.handed_over_at
      ? 'Entrega física confirmada'
      : 'Entrega física NO verificada';
    return '<tr><td>' + escapeHtml(vehicle?.plate || '—') + '</td>'
      + '<td>' + escapeHtml(b.seller) + '</td>'
      + '<td>' + escapeHtml(formatMadrid(b.starts_at)) + '</td>'
      + '<td>' + (b.handed_over_at ? escapeHtml(formatMadrid(b.handed_over_at)) : 'No consta') + '</td>'
      + '<td>' + escapeHtml(formatMadrid(b.ends_at)) + '</td>'
      + '<td>' + (b.returned_at ? escapeHtml(formatMadrid(b.returned_at)) : '—') + '</td>'
      + '<td>' + escapeHtml(state) + '<br><small class="muted">' + escapeHtml(evidence)
      + (b.return_notes ? '<br>Observaciones: ' + escapeHtml(b.return_notes) : '') + '</small></td></tr>';
  }).join('') || '<tr><td colspan="7" class="empty">No hay registros con estos filtros.</td></tr>';
  $('historyCount').textContent = historyTotal + ' registros · página ' + (historyPage + 1);
  $('historyPrevBtn').disabled = historyPage === 0;
  $('historyNextBtn').disabled = (historyPage + 1) * HISTORY_PAGE_SIZE >= historyTotal;
}
function csvCell(value) {
  let text = String(value ?? '');
  // Previene la interpretación de fórmulas si se abre con Excel/LibreOffice.
  if (/^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
async function exportHistory() {
  const btn = $('exportHistoryBtn'); btn.disabled = true;
  const filters=appliedFilters, epoch=sessionEpoch;
  try {
    const list = [];
    let page = 0;
    while (true) {
      const { data, error } = await historyQuery(filters)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(page * 500, (page + 1) * 500 - 1);
      if (epoch!==sessionEpoch || !me) return;
      if (error) throw error;
      list.push(...data);
      if (data.length < 500) break;
      page++;
      if (page > 1000) throw new Error('Exportación demasiado grande; limita los filtros.');
    }
    const header = ['Matricula','Modelo','Vendedor','Inicio previsto Madrid','Fin previsto Madrid',
      'Entrega fisica confirmada Madrid','Devolucion real Madrid','Estado','Observaciones','ID reserva','Registrada Madrid'];
    const lines = [header.map(csvCell).join(';')];
    for (const b of list) {
      const v = vehicles.find(x => x.id === b.vehicle_id);
      const values = [v?.plate || '',v?.model || '',b.seller,formatMadrid(b.starts_at),formatMadrid(b.ends_at),
        b.handed_over_at ? formatMadrid(b.handed_over_at) : '',b.returned_at ? formatMadrid(b.returned_at) : '',
        b.status,b.return_notes || '',b.id,formatMadrid(b.created_at)];
      lines.push(values.map(csvCell).join(';'));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {type:'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'almoauto-historico-' + new Date().toISOString().slice(0,10) + '.csv';
    a.click(); URL.revokeObjectURL(url);
    showMessage('Exportación generada: ' + list.length + ' registros.', 'success');
  } catch(error) { showMessage('Error exportando el histórico: ' + errorText(error)); }
  finally { btn.disabled = false; }
}
async function lookupResponsibility() {
  const epoch=sessionEpoch, request=++lookupRequest;
  $('lookupResult').textContent='Consultando registros…';
  const vehicle = $('lookupVehicle').value;
  const local = $('lookupAt').value;
  if (!vehicle || !local) { $('lookupResult').textContent='Selecciona una furgoneta y un momento.'; return; }
  $('lookupBtn').disabled = true;
  try {
    const {data, error} = await db.rpc('lookup_vehicle_usage', {
      p_vehicle_id:vehicle, p_at:madridToISOString(local),
    });
    if (epoch!==sessionEpoch || request!==lookupRequest || !me) return;
    if (error) throw error;
    if (vehicle!==$('lookupVehicle').value || local!==$('lookupAt').value) { $('lookupResult').textContent='Los criterios han cambiado; pulsa Consultar responsable.'; return; }
    if (!data?.length) {
      $('lookupResult').textContent='Sin utilización o reserva coincidente registrada para ese instante.';
      return;
    }
    $('lookupResult').innerHTML = data.map(b => {
      const confirmed = !!b.handed_over_at && new Date(b.handed_over_at) <= new Date(madridToISOString(local));
      return '<div class="lookup-entry '+(confirmed?'lookup-confirmed':'lookup-planned')+'"><strong>Vendedor registrado: ' + escapeHtml(b.seller) + '</strong>'
        + '<p>' + (confirmed ? '✓ Entrega física confirmada' : '⚠ Uso previsto, entrega física NO verificada') + '</p>'
        + '<p>Inicio previsto: ' + escapeHtml(formatMadrid(b.starts_at))
        + ' · Entrega confirmada: ' + (b.handed_over_at ? escapeHtml(formatMadrid(b.handed_over_at)) : 'No consta')
        + ' · Devolución: ' + (b.returned_at ? escapeHtml(formatMadrid(b.returned_at)) : b.handed_over_at ? 'Pendiente' : 'Sin entrega confirmada') + '</p></div>';
    }).join('');
  } catch(error) { if(epoch===sessionEpoch && request===lookupRequest && me) $('lookupResult').textContent='No se pudo consultar: '+errorText(error); }
  finally { $('lookupBtn').disabled = false; }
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
  if (!me || !dataReady || stale || actionBusy) return;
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

  const epoch=sessionEpoch;
  actionBusy=true; render();
  try {
    const { error } = await db.rpc('create_booking', {
      p_vehicle_id: vehicleId, p_seller: seller, p_starts_at: startsAt, p_ends_at: endsAt,
    });
    if (error) throw error;
    if(epoch!==sessionEpoch || !me) return;
    formError('');
    $('seller').value = '';
    $('startsNow').checked = false;
    $('startsAt').disabled = false;
    $('startsAt').required = true;
    defaultDates();
    await loadData(true);
    if(epoch!==sessionEpoch || !me) return;
    showMessage('Reserva registrada, pero NO iniciada. Para entregar la furgoneta, pulsa «Iniciar uso» en la tabla de reservas.', 'success');
  } catch (error) {
    if(epoch===sessionEpoch && me){formError(errorText(error));await loadData(true);}
  } finally { if(epoch===sessionEpoch){actionBusy=false;if(me) render();} }
});

$('activeRows').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-action]');
  if (!btn || !me || !dataReady || stale || actionBusy) return;
  const action = btn.dataset.action;
  const booking = confirmed.find(x => x.id === btn.dataset.id);
  if (!booking) return;
  const plate=vehicles.find(v=>v.id===booking.vehicle_id)?.plate || 'Furgoneta';
  const question = action === 'return'
    ? `¿La furgoneta ha sido DEVUELTA FÍSICAMENTE? Se registrará la fecha y hora real.\nVehículo: ${plate}\nVendedor: ${booking.seller}`
    : action === 'handover'
      ? `¿Confirmas que INICIAS EL USO entregando físicamente la furgoneta ${plate} a ${booking.seller}? Se registrará la hora real.`
      : `¿Cancelar la reserva de ${booking.seller} para ${plate}?`;
  if (!window.confirm(question)) return;
  let note = '';
  if (action === 'return') {
    note = window.prompt('Observaciones de la devolución (opcional, máximo 1000 caracteres):', '');
    if (note === null) return;
    if (note.length > 1000) return showMessage('Las observaciones no pueden superar 1000 caracteres.');
  }
  const epoch=sessionEpoch;
  actionBusy=true; render();
  try {
    const request = action === 'return'
      ? db.rpc('complete_usage', {p_booking_id: booking.id, p_return_note: note})
      : action === 'handover'
        ? db.rpc('register_handover', {p_booking_id: booking.id})
        : db.rpc('cancel_booking', {p_booking_id: booking.id});
    const { error } = await request;
    if (error) throw error;
    if(epoch!==sessionEpoch || !me) return;
    await loadData(true);
    if(epoch!==sessionEpoch || !me) return;
    showMessage(action === 'return' ? 'Devolución física registrada con hora real (incluso anticipada).'
      : action === 'handover' ? 'Uso iniciado manualmente: entrega registrada con hora real.'
      : 'Reserva cancelada y conservada en histórico.', 'success');
  } catch (error) { if(epoch===sessionEpoch && me){showMessage(errorText(error));await loadData(true);} }
  finally { if(epoch===sessionEpoch){actionBusy=false;if(me) render();} }
});

$('historySearchBtn').addEventListener('click', applyHistoryFilters);
$('historyVehicle').addEventListener('change', applyHistoryFilters);
$('historyClearBtn').addEventListener('click', () => {
  $('historyVehicle').value=''; $('historySeller').value='';
  $('historyFrom').value=''; $('historyTo').value=''; applyHistoryFilters();
});
$('historyPrevBtn').addEventListener('click', () => { if(historyPage>0) {historyPage--;loadHistory();} });
$('historyNextBtn').addEventListener('click', () => { if((historyPage+1)*HISTORY_PAGE_SIZE<historyTotal){historyPage++;loadHistory();} });
$('exportHistoryBtn').addEventListener('click', exportHistory);
$('lookupBtn').addEventListener('click', lookupResponsibility);
for (const id of ['lookupVehicle','lookupAt']) $(id).addEventListener('change',()=>{lookupRequest++;$('lookupResult').textContent='Los criterios han cambiado; pulsa Consultar responsable.';});
$('lookupAt').value = madridLocal(new Date());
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
  me = null; sessionEpoch++; historyRequest++;
  setLoggedIn(false);
  vehicles = []; confirmed = []; history = []; historyPage=0;historyTotal=0;
  fleetMarkupCache = null; activeMarkupCache=null; lastSync=null;dataReady=false;stale=false;actionBusy=false;appliedFilters=historyFilters();
  for(const id of ['fleetGrid','activeRows','historyRows','alertsList','lookupResult']) $(id).textContent='';
  for(const id of ['seller','historySeller','historyFrom','historyTo','historyVehicle','lookupVehicle','vehicleId']) $(id).value='';
  $('lookupResult').textContent='Selecciona un vehículo y una fecha para consultar los registros.';
  await db.auth.signOut();
  setLoggedIn(false);
  showMessage('Sesión cerrada.', 'success');
});

async function boot() {
  // El logotipo comercial Ford solo debe mostrarse si TI/Marca del
  // concesionario ha confirmado que su autorización de uso lo cubre.
  $('fordOfficialLogo').hidden = !FORD_LOGO_APPROVED;
  $('brandMarkFallback').hidden = FORD_LOGO_APPROVED;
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