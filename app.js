// Interfaz. Las operaciones que modifican datos pasan por funciones SQL (RPC),
// no por INSERT/UPDATE directos desde el navegador.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, FORD_LOGO_APPROVED } from './config.js?v=7';
import { madridLocal, madridToISOString, formatMadrid, conflictWithConfirmed, vehicleState, bookingDisplayState, vehicleChoices, historyFilters, historyStatus, literalLike, snapshotIdentity, inventoryFields, backupMetadata, closedHistoryCsv, PURGE_PHRASE } from './logic.mjs?v=7';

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
let loadPendingHistory = false;
let loadWaiters = [];
let fleetMarkupCache = null;
let alertsMarkupCache = null;
let historySnapshots = new Map();
let historyValid = false;
let historyChecked = null;
let historyState = new Map();
let authClosing = false;
const LOGIN_GUARD='almoauto-explicit-login-required';
function requireExplicitLogin(on=true){try{if(on)sessionStorage.setItem(LOGIN_GUARD,'1');else sessionStorage.removeItem(LOGIN_GUARD);}catch{}}
function explicitLoginRequired(){try{return sessionStorage.getItem(LOGIN_GUARD)==='1';}catch{return false;}}
function authFailure(error){return Number(error?.status)===401 || ['PGRST301','PGRST302'].includes(error?.code) || /\bJWT (?:expired|is expired)\b|\btoken has expired\b/i.test(error?.message||'');}
function verifyResponse(response){if(response.error){if(response.status===401)throw Object.assign(new Error(response.error.message||'Sesión no válida'),response.error,{status:401});throw response.error;}return response;}
function invalidateAuth(error,epoch){if(epoch===sessionEpoch && authFailure(error)){requireExplicitLogin();clearSession();showMessage('La sesión ya no es válida; vuelve a acceder.','warning');return true;}return false;}
let activeMarkupCache = null;
let lastSync = null;
let dataReady = false;
let stale = false;
let actionBusy = false;
let historyRequest = 0;
let lookupRequest = 0;
let sessionEpoch = 0;
let appliedFilters = historyFilters();
let adminCaps={inventory:false,purge:false};
let capsChecked=false,inventoryMarkupCache=null,inventoryEdit=null,backupToken=null;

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
      loading="lazy" decoding="async" width="116" height="82">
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

async function checkStaffAndOpen(interactive=false) {
  const epoch=sessionEpoch;
  if(authClosing || (!interactive && explicitLoginRequired())){setLoggedIn(false);return;}
  const { data: sessionData, error: sessionError } = await db.auth.getUser();
  if(epoch!==sessionEpoch || authClosing) return;
  if (sessionError || !sessionData.user) {
    if(invalidateAuth(sessionError,epoch))return;
    clearSession();
    return;
  }
  const staffResponse=await db.from('staff').select('id,display_name').eq('id',sessionData.user.id).maybeSingle();
  if(epoch!==sessionEpoch || authClosing)return;
  let staff;
  try{staff=verifyResponse(staffResponse).data;}catch(error){if(invalidateAuth(error,epoch))return;throw error;}
  if (!staff) {
    await db.auth.signOut();
    setLoggedIn(false);
    showMessage('Tu usuario existe, pero no está autorizado. El administrador debe incluirte en la tabla staff.');
    return;
  }
  me = staff;
  requireExplicitLogin(false);
  sessionEpoch++;
  setLoggedIn(true);
  defaultDates();
  await loadData();
  if(!me || authClosing) return;
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => { if (!document.hidden) loadData(true,false); }, 30_000);
}

// La administradora selecciona un archivo local. NO publicamos las matrículas
// reales en un JSON accesible desde GitHub Pages.
async function importVehicles() {
  if(!me || !dataReady || stale || actionBusy || vehicles.length) return;
  const epoch=sessionEpoch;
  const file = $('fleetFile').files[0];
  if (!file) return showMessage('Selecciona antes un archivo JSON con las seis furgonetas.');
  clearBackup();actionBusy=true; render();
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
    const response=await db.rpc('initialize_vehicles',{p_vehicles:cleaned});
    const {data}=verifyResponse(response);
    if(epoch!==sessionEpoch || !me) return;
    await loadData(true);
    if(epoch!==sessionEpoch || !me) return;
    if(data===0) showMessage('La flota ya estaba inicializada. No se han importado vehículos.', 'warning');
    else if(data===6) showMessage('Las seis furgonetas se han importado correctamente.', 'success');
    else showMessage('Resultado no esperado de la importación. Comprueba el inventario antes de continuar.');
  } catch (error) {
    if(epoch===sessionEpoch && me && !invalidateAuth(error,epoch)) showMessage('No se pudo importar la flota: ' + errorText(error));
  } finally { if(epoch===sessionEpoch){actionBusy=false;if(me)render();} }
}

// Keyset order and exact count: never silently accept truncated or duplicate pages.
// Concurrent changes that alter membership/count abort the snapshot.
async function collectPages(makeQuery, field, ascending=true, batch=500, limit=Infinity) {
  const epoch=sessionEpoch;
  let total=null, cursor=null;const rows=[], ids=new Set();
  while(true){
    if(epoch!==sessionEpoch)throw new Error('La sesión cambió durante la consulta.');
    let query=makeQuery().order(field,{ascending});
    if(field!=='id')query=query.order('id',{ascending});
    if(cursor){
      const op=ascending?'gt':'lt';
      // Values come only from typed timestamp/uuid columns of the authorized API.
      if(!/^[0-9a-f-]{36}$/i.test(cursor.id))throw new Error('Cursor de consulta inválido.');
      if(field==='id')query=ascending?query.gt('id',cursor.id):query.lt('id',cursor.id);
      else{
        if(!/^[-0-9T:.+Z ]+$/.test(cursor[field]))throw new Error('Cursor de consulta inválido.');
        query=query.or(field+'.'+op+'.'+cursor[field]+',and('+field+'.eq.'+cursor[field]+',id.'+op+'.'+cursor.id+')');
      }
    }
    const response=await query.range(0,batch-1);
    if(epoch!==sessionEpoch)throw new Error('La sesión cambió durante la consulta.');
    const {data,count}=verifyResponse(response);
    if(!Array.isArray(data)||!Number.isInteger(count)) throw new Error('No se pudo verificar el total de registros.');
    if(total===null){total=count;if(total>limit)throw new Error('El histórico supera '+limit+' registros. Aplica filtros de matrícula o fechas para acotar la consulta; no se ha truncado.');}
    // PostgREST count after applying cursor reflects remaining rows.
    if(count!==total-rows.length) throw new Error('Los registros cambiaron durante la consulta; vuelve a actualizar.');
    for(const row of data){if(ids.has(row.id))throw new Error('Registros duplicados durante consulta.');ids.add(row.id);rows.push(row);}
    if(rows.length===total){
      if(cursor){const final=await makeQuery().range(0,0);if(epoch!==sessionEpoch)throw new Error('La sesión cambió durante la consulta.');verifyResponse(final);if(final.count!==total)throw new Error('El total de registros cambió durante la consulta; vuelve a actualizar.');}
      return rows;
    }
    if(!data.length || rows.length>total)throw new Error('Consulta incompleta; vuelve a actualizar.');
    cursor=data[data.length-1];
  }
}

async function loadData(silent = false, refreshHistory=true) {
  if (!me) return;
  if (loading) { loadPending=true;loadPendingHistory ||= refreshHistory; return new Promise(resolve=>loadWaiters.push(resolve)); }
  const epoch = sessionEpoch;
  loading = true;
  try {
    const [fleetResponse, openResponse] = await Promise.all([
      collectPages(()=>db.from('vehicles').select('id,plate,model,active',{count:'exact'}),'id',true,500),
      collectPages(()=>db.from('bookings').select('*',{count:'exact'}).eq('status','confirmed'),'starts_at',true,500),
    ]);
    if (epoch !== sessionEpoch || !me) return;
    vehicles = fleetResponse.sort((x,y)=>String(x.plate).localeCompare(String(y.plate),'es'));
    confirmed = openResponse;
    lastSync = new Date(); dataReady = true; stale = false;
    if(!silent || !capsChecked)await checkAdminCapabilities(epoch);
    if(epoch!==sessionEpoch || !me)return;
    render();
    if(refreshHistory)await loadHistory();
  } catch (error) {
    if (epoch !== sessionEpoch || !me) return;
    if(invalidateAuth(error,epoch))return;
    stale = true;
    render();
    if (!silent) showMessage('Error al actualizar: ' + errorText(error));
  } finally {
    loading = false;
    if(loadPending){
      loadPending=false;
      const refresh=loadPendingHistory;loadPendingHistory=false;
      const waiters=loadWaiters;loadWaiters=[];
      try{if(me) await loadData(true,refresh);}finally{waiters.forEach(resolve=>resolve());}
    }
  }
}

function render() {
  const now = new Date();
  const allStates=vehicles.map(v=>({vehicle:v,state:vehicleState(v.id,confirmed,now)}));
  const states=allStates.filter(x=>x.vehicle.active);
  const displayed=allStates.filter(x=>x.vehicle.active || x.state.booking);
  const stateMap=new Map(allStates.map(x=>[x.vehicle.id,x.state]));
  $('totalStat').textContent = dataReady ? states.length : '—';
  $('availableStat').textContent = dataReady ? states.filter(x => ['disponible','reservada'].includes(x.state.status)).length : '—';
  $('inUseStat').textContent = dataReady ? states.filter(x => x.state.status === 'en-uso').length : '—';
  $('reservedStat').textContent = dataReady ? states.filter(x => x.state.status === 'pendiente').length : '—';
  $('updatedAt').textContent = lastSync ? 'Última consulta: '+formatMadrid(lastSync) : 'Sin consulta confirmada';
  $('syncWarning').hidden = !stale;
  $('logoutBtn').disabled=actionBusy||authClosing;
  $('bookBtn').disabled = !dataReady || stale || actionBusy;
  $('importFleetBtn').disabled = !dataReady || stale || actionBusy;
  $('demoWarning').hidden = !vehicles.some(v => v.plate.startsWith('DEMO-'));
  // Avisos derivados de los datos y la hora: nunca activan ni cierran usos.
  let overdue=0, awaiting=0, blocked=0;
  const alerts = confirmed.flatMap(b => {
    const vehicle = vehicles.find(v => v.id === b.vehicle_id);
    const plate = escapeHtml(vehicle?.plate || 'Furgoneta');
    const seller = escapeHtml(b.seller);
    const display = bookingDisplayState(b, confirmed, now,stateMap.get(b.vehicle_id));
    const exception=vehicle?.active===false?['⚠ Vehículo inactivo con reserva abierta: '+plate+'. Resuelve manualmente el turno pendiente.']:[];
    if (display === 'en-uso' && new Date(b.ends_at) <= now) {overdue++;
      return [...exception,`⚠ Devolución retrasada: ${plate}, ${seller}. Fin previsto: ${escapeHtml(formatMadrid(b.ends_at))}.`];}
    if (display === 'pendiente' && new Date(b.starts_at) <= now) {awaiting++;
      return [...exception,`⚠ Inicio pendiente de confirmación: ${plate}, ${seller}. Previsto: ${escapeHtml(formatMadrid(b.starts_at))}. Pulsa «Iniciar uso» si ya se entregó, o cancela la reserva.`];}
    if (display === 'bloqueada' && new Date(b.starts_at) <= now) {blocked++;
      return [...exception,`⛔ Reserva bloqueada: ${plate}, ${seller}. Hay otra reserva anterior sin resolver o una entrega pendiente de devolución.`];}
    return exception;
  });
  $('alertsPanel').hidden = alerts.length === 0;
  $('attentionSummary').hidden=!dataReady;
  $('overdueStat').textContent=overdue;
  $('awaitingStat').textContent=awaiting;
  $('blockedStat').textContent=blocked;
  $('alertsCount').textContent = String(alerts.length);
  const alertMarkup=alerts.map(a=>`<li>${a}</li>`).join('');
  if(alertMarkup!==alertsMarkupCache){$('alertsList').innerHTML=alertMarkup;alertsMarkupCache=alertMarkup;}
  $('setupFleet').hidden = !dataReady || stale || vehicles.length > 0;
  renderAdmin();

  const fleetMarkup = displayed.map(({ vehicle, state }) => {
    let nextText = 'Sin reservas pendientes';
    if (state.booking) nextText = state.status === 'en-uso'
      ? `Uso iniciado: ${escapeHtml(state.booking.seller)} · Hasta ${escapeHtml(formatMadrid(state.booking.ends_at))}`
      : state.status === 'pendiente'
        ? `⚠ Pendiente de inicio manual: ${escapeHtml(state.booking.seller)}`
        : `Libre ahora · próxima: ${escapeHtml(formatMadrid(state.booking.starts_at))}`;
    if (state.late) nextText = `⚠ Devolución pendiente: ${escapeHtml(state.booking.seller)}`;
    return `<article class="vehicle-card">
      <div class="vehicle-top"><div class="vehicle-symbol" aria-hidden="true">🚐</div>${formatBadge(state.status, state.late)}${vehicle.active?'':'<span class="pill inactiva">Inactiva · reserva abierta</span>'}</div>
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
    const display = bookingDisplayState(b, confirmed, now,stateMap.get(b.vehicle_id));
    const late = display === 'en-uso' && new Date(b.ends_at) <= now;
    const badge = late ? formatBadge('en-uso', true) : formatBadge(display);
    // La reserva NO pasa a «En uso» por el reloj. Solo este botón inicia físicamente el uso.
    const actionLabel=escapeHtml((vehicle?.plate||'Furgoneta')+' · '+b.seller);
    const startButton = display === 'pendiente'
      ? `<button class="button small primary" type="button" aria-label="Iniciar uso · ${actionLabel}" data-action="handover" data-id="${escapeHtml(b.id)}">Iniciar uso</button>` : '';
    const action = display === 'en-uso'
      ? `<button class="button small primary" type="button" aria-label="${new Date(b.ends_at)>now?'Devolución anticipada':'Registrar devolución'} · ${actionLabel}" data-action="return" data-id="${escapeHtml(b.id)}">${new Date(b.ends_at) > now ? 'Devolución anticipada' : 'Registrar devolución'}</button>`
      : `${startButton}<button class="button small ghost-danger" type="button" aria-label="Cancelar reserva · ${actionLabel}" data-action="cancel" data-id="${escapeHtml(b.id)}">Cancelar</button>`;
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


async function checkAdminCapabilities(epoch=sessionEpoch){
  adminCaps={inventory:false,purge:false};
  try{
    const response=await db.rpc('fleet_admin_capabilities');
    if(epoch!==sessionEpoch||!me)return;
    const {data}=verifyResponse(response);
    adminCaps={inventory:data?.version===7&&data.inventory_management===true,purge:data?.version===7&&data.closed_history_purge===true};
  }catch(error){
    if(epoch!==sessionEpoch||!me)return;
    if(invalidateAuth(error,epoch))return;
    adminCaps={inventory:false,purge:false};clearBackup();
  }finally{if(epoch===sessionEpoch)capsChecked=true;}
  if(!adminCaps.purge)clearBackup();
}
function clearBackup(){
  backupToken=null;
  $('backupConfirmed').checked=false;$('purgePhrase').value='';
  $('purgeBackupInfo').textContent='Genera una copia nueva antes de borrar.';
  $('purgeBtn').disabled=true;
}
function resetInventoryForm(){
  inventoryEdit=null;$('inventoryPlate').value='';$('inventoryModel').value='';
  $('inventoryFormTitle').textContent='Añadir vehículo';$('inventorySaveBtn').textContent='Añadir vehículo';
  $('inventoryCancelEdit').hidden=true;
}
function adminReady(cap){return !!me&&dataReady&&!stale&&!actionBusy&&adminCaps[cap]===true;}
function renderAdmin(){
  const inventory=adminReady('inventory'),purge=adminReady('purge');
  $('inventoryFeatureState').textContent=adminCaps.inventory?'Gestión del inventario disponible.':'Gestión no disponible en este servidor; pulsa Actualizar cuando se habilite.';
  $('inventoryControls').hidden=!adminCaps.inventory;
  $('purgeFeatureState').textContent=adminCaps.purge?'Solo se pueden eliminar reservas cerradas y sus eventos vinculados.':'Borrado no disponible en este servidor.';
  $('purgeControls').hidden=!adminCaps.purge;
  for(const id of ['inventoryPlate','inventoryModel','inventorySaveBtn','inventoryCancelEdit'])$(id).disabled=!inventory;
  $('backupBtn').disabled=!purge;
  $('backupConfirmed').disabled=!purge||!backupToken;
  $('purgePhrase').disabled=!purge||!backupToken;
  $('purgeBtn').disabled=!(purge&&backupToken&&backupToken.booking_count>0&&$('backupConfirmed').checked&&$('purgePhrase').value===PURGE_PHRASE);
  const rows=vehicles.map(v=>{
    const open=confirmed.some(b=>b.vehicle_id===v.id);
    const label=escapeHtml(v.plate);
    return '<li class="inventory-row"><div><strong>'+label+'</strong><span>'+escapeHtml(v.model)+'</span><span class="inventory-state">'+(v.active?'Activa':'Retirada')+(open?' · Reserva abierta':'')+'</span></div><div class="inventory-actions"><button type="button" class="button small secondary" data-inventory="edit" data-id="'+escapeHtml(v.id)+'" aria-label="Editar '+label+'">Editar</button><button type="button" class="button small '+(v.active?'ghost-danger':'secondary')+'" data-inventory="'+(v.active?'retire':'reactivate')+'" data-id="'+escapeHtml(v.id)+'" aria-label="'+(v.active?'Retirar ':'Reactivar ')+label+'" '+(v.active&&open?'disabled data-open="true"':'')+'>'+(v.active?'Retirar':'Reactivar')+'</button></div></li>';
  }).join('')||'<li class="empty">Todavía no hay vehículos registrados.</li>';
  if(rows!==inventoryMarkupCache){$('inventoryRows').innerHTML=rows;inventoryMarkupCache=rows;}
  $('inventoryRows').querySelectorAll('button').forEach(btn=>{btn.disabled=!inventory||btn.dataset.open==='true';});
}
async function runInventoryRPC(name,args,success){
  if(!adminReady('inventory'))return;
  const epoch=sessionEpoch;actionBusy=true;clearBackup();render();
  try{
    const response=await db.rpc(name,args);
    if(epoch!==sessionEpoch||!me)return;
    verifyResponse(response);resetInventoryForm();
    await loadData(true);
    if(epoch===sessionEpoch&&me)showMessage(success,'success');
  }catch(error){if(epoch===sessionEpoch&&me&&!invalidateAuth(error,epoch)){showMessage('No se pudo modificar el inventario: '+errorText(error));await loadData(true);}}
  finally{if(epoch===sessionEpoch){actionBusy=false;if(me)render();}}
}
$('inventoryForm').addEventListener('submit',async e=>{
  e.preventDefault();if(!adminReady('inventory'))return;
  try{
    const fields=inventoryFields($('inventoryPlate').value,$('inventoryModel').value);
    const edit=inventoryEdit;
    if(vehicles.some(v=>v.id!==edit?.id&&v.plate.toUpperCase()===fields.plate))throw new Error('Ya existe una matrícula igual.');
    if(edit){
      const current=vehicles.find(v=>v.id===edit.id);
      if(!current||current.plate!==edit.plate||current.model!==edit.model){resetInventoryForm();throw new Error('El vehículo cambió desde que abriste la edición; vuelve a seleccionarlo.');}
    }
    await runInventoryRPC(edit?'update_vehicle':'create_vehicle', {...(edit?{p_vehicle_id:edit.id}:{}),p_plate:fields.plate,p_model:fields.model},edit?'Vehículo actualizado. El histórico no se ha modificado.':'Vehículo añadido.');
  }catch(error){showMessage(errorText(error));}
});
$('inventoryCancelEdit').addEventListener('click',resetInventoryForm);
$('inventoryRows').addEventListener('click',async e=>{
  const btn=e.target.closest('button[data-inventory]');
  if(!btn||!adminReady('inventory'))return;
  const v=vehicles.find(x=>x.id===btn.dataset.id);if(!v)return;
  if(btn.dataset.inventory==='edit'){
    inventoryEdit={id:v.id,plate:v.plate,model:v.model};$('inventoryPlate').value=v.plate;$('inventoryModel').value=v.model;$('inventoryFormTitle').textContent='Editar vehículo';$('inventorySaveBtn').textContent='Guardar cambios';$('inventoryCancelEdit').hidden=false;
    $('inventoryPlate').focus?.();return;
  }
  if(!['reactivate','retire'].includes(btn.dataset.inventory))return;
  const active=btn.dataset.inventory==='reactivate';
  if(!active&&confirmed.some(b=>b.vehicle_id===v.id))return showMessage('No se puede retirar una furgoneta con reservas abiertas.');
  if(!window.confirm((active?'¿Reactivar ':'¿Retirar ')+v.plate+'? Se conservarán sus registros históricos.'))return;
  await runInventoryRPC('set_vehicle_active',{p_vehicle_id:v.id,p_active:active},active?'Vehículo reactivado.':'Vehículo retirado; histórico conservado.');
});
function downloadBackup(csv,at){
  const blob=new Blob([csv],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  try{
    const link=document.createElement('a');link.href=url;link.download='almoauto-respaldo-historico-'+at.replace(/[^0-9]/g,'').slice(0,14)+'.csv';link.hidden=true;document.body.appendChild(link);
    try{link.click();}finally{link.remove();}
  }finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
$('backupBtn').addEventListener('click',async()=>{
  if(!adminReady('purge'))return;
  const epoch=sessionEpoch;clearBackup();actionBusy=true;render();
  try{
    const response=await db.rpc('prepare_closed_history_backup');
    if(epoch!==sessionEpoch||!me)return;
    const {data}=verifyResponse(response),token=backupMetadata(data);
    downloadBackup(closedHistoryCsv(data),token.backup_at);
    if(epoch!==sessionEpoch||!me)return;
    backupToken=token;
    $('purgeBackupInfo').textContent='Copia generada '+formatMadrid(token.backup_at)+': '+token.booking_count+' reservas cerradas y '+token.event_count+' eventos. Comprueba que has guardado y puedes abrir el CSV antes de continuar.';
    if(!token.booking_count)$('purgeBackupInfo').textContent+=' No hay reservas cerradas que eliminar.';
  }catch(error){if(epoch===sessionEpoch&&me&&!invalidateAuth(error,epoch)){clearBackup();showMessage('No se pudo generar la copia de respaldo: '+errorText(error));}}
  finally{if(epoch===sessionEpoch){actionBusy=false;if(me)render();}}
});
for(const id of ['backupConfirmed','purgePhrase'])$(id).addEventListener(id==='purgePhrase'?'input':'change',renderAdmin);
$('purgeBtn').addEventListener('click',async()=>{
  if(!adminReady('purge')||!backupToken||!backupToken.booking_count||!$('backupConfirmed').checked||$('purgePhrase').value!==PURGE_PHRASE)return;
  const token=backupToken,epoch=sessionEpoch;
  if(!window.confirm('Borrado irreversible de '+token.booking_count+' reservas cerradas y '+token.event_count+' eventos. No afecta a reservas abiertas. ¿Confirmas que has guardado la copia CSV?'))return;
  clearBackup();actionBusy=true;render();
  try{
    const response=await db.rpc('purge_closed_history',{p_digest:token.digest,p_booking_count:token.booking_count,p_event_count:token.event_count,p_confirmation:PURGE_PHRASE});
    if(epoch!==sessionEpoch||!me)return;
    const {data}=verifyResponse(response);
    if(data?.deleted_bookings!==token.booking_count||data?.deleted_events!==token.event_count)throw new Error('Resultado no verificable. Actualiza el histórico antes de continuar.');
    historyValid=false;history=[];historySnapshots=new Map();historyState=new Map();historyTotal=0;historyChecked=null;historyRequest++;
    $('historyRows').innerHTML='<tr><td colspan="7">Actualizando histórico…</td></tr>';$('exportHistoryBtn').disabled=true;
    await loadData(true);
    if(epoch===sessionEpoch&&me)showMessage('Histórico cerrado eliminado: '+data.deleted_bookings+' reservas y '+data.deleted_events+' eventos. Las reservas abiertas se conservan.','success');
  }catch(error){if(epoch===sessionEpoch&&me&&!invalidateAuth(error,epoch)){historyValid=false;historyRequest++;$('historyRows').innerHTML='<tr><td colspan="7">Actualiza el histórico para verificar su estado.</td></tr>';$('exportHistoryBtn').disabled=true;showMessage('No se pudo confirmar el borrado. Genera una copia nueva antes de reintentar: '+errorText(error));await loadData(true);}}
  finally{if(epoch===sessionEpoch){actionBusy=false;if(me)render();}}
});

// Los usos pasados se conservan salvo borrado deliberado de cerrados con respaldo. Paginación y filtros.
function historyQuery(filters = appliedFilters) {
  const {vehicle:selectedVehicle,seller,from,to}=filters;
  let query = db.from('bookings').select('*', { count: 'exact' });
  if (selectedVehicle) query = query.eq('vehicle_id', selectedVehicle);
  if (seller) query = query.ilike('seller', literalLike(seller));
  if (from) query=query.gte('starts_at',from);
  if (to) query=query.lt('starts_at',to);
  return query;
}
function applyHistoryFilters() {
  try { appliedFilters=historyFilters({vehicle:$('historyVehicle').value,seller:$('historySeller').value,from:$('historyFrom').value,to:$('historyTo').value}); historyPage=0; loadHistory(); }
  catch(error) { showMessage(errorText(error)); }
}
async function readSnapshots(rows){
  const epoch=sessionEpoch;
  const found=new Map();
  for(let i=0;i<rows.length;i+=100){
    if(epoch!==sessionEpoch)throw new Error('La sesión cambió durante la consulta.');
    const ids=rows.slice(i,i+100).map(b=>b.id);
    const response=await db.from('booking_events').select('booking_id,plate_snapshot,model_snapshot,seller_snapshot').eq('event_type','registered').in('booking_id',ids);
    if(epoch!==sessionEpoch)throw new Error('La sesión cambió durante la consulta.');
    const {data}=verifyResponse(response);
    for(const snapshot of data||[])found.set(snapshot.booking_id,snapshot);
  }
  return found;
}
async function loadHistory() {
  const request = ++historyRequest, epoch=sessionEpoch, filters=appliedFilters;
  historyValid=false;$('exportHistoryBtn').disabled=true;$('historyPrevBtn').disabled=true;$('historyNextBtn').disabled=true;
  $('historyCount').textContent='Consultando histórico…';
  $('historyRows').innerHTML='<tr><td colspan="7" class="empty">Consultando los filtros aplicados…</td></tr>';
  try {
    const rows = await collectPages(()=>historyQuery(filters),'created_at',false,500,20000);
    if(request!==historyRequest || epoch!==sessionEpoch || !me) return;
    const snapshots=await readSnapshots(rows);
    if(request!==historyRequest || epoch!==sessionEpoch || !me) return;
    history=rows;historySnapshots=snapshots;historyTotal=rows.length;historyValid=true;historyChecked=new Date();
    const now=new Date();historyState=new Map(rows.map(b=>[b.id,stale && b.status==='confirmed'?'Estado operativo no verificado':historyStatus(b,confirmed,now)]));
    historyPage=Math.min(historyPage,Math.max(0,Math.ceil(historyTotal/HISTORY_PAGE_SIZE)-1));
    renderHistory();
  } catch (error) {
    if(request!==historyRequest || epoch!==sessionEpoch || !me)return;
    if(invalidateAuth(error,epoch))return;
    historyValid=false;historyChecked=null;history=[];historySnapshots=new Map();historyState=new Map();historyTotal=0;
    $('historyRows').innerHTML='<tr><td colspan="7" class="empty">No se pudo consultar el histórico. Pulsa Buscar para reintentar.</td></tr>';
    $('historyCount').textContent='Consulta no verificada';$('historyPrevBtn').disabled=true;$('historyNextBtn').disabled=true;$('exportHistoryBtn').disabled=true;
    showMessage('Error consultando el histórico: '+errorText(error));
  }
}
function renderHistory() {
  $('historyRows').innerHTML = history.slice(historyPage*HISTORY_PAGE_SIZE,(historyPage+1)*HISTORY_PAGE_SIZE).map(b => {
    const identity=snapshotIdentity(b,historySnapshots.get(b.id));
    const state = historyState.get(b.id)||historyStatus(b,confirmed);
    const evidence = b.handed_over_at
      ? 'Entrega física confirmada'
      : 'Entrega física NO verificada';
    return '<tr><td>' + escapeHtml(identity.plate) + '<br><small>'+escapeHtml(identity.model)+'</small></td>'
      + '<td>' + escapeHtml(identity.seller) + '</td>'
      + '<td>' + escapeHtml(formatMadrid(b.starts_at)) + '</td>'
      + '<td>' + (b.handed_over_at ? escapeHtml(formatMadrid(b.handed_over_at)) : 'No consta') + '</td>'
      + '<td>' + escapeHtml(formatMadrid(b.ends_at)) + '</td>'
      + '<td>' + (b.returned_at ? escapeHtml(formatMadrid(b.returned_at)) : '—') + '</td>'
      + '<td>' + escapeHtml(state) + '<br><small class="muted">' + escapeHtml(evidence)+'<br>'+escapeHtml(identity.evidence)
      + (b.return_notes ? '<br>Observaciones: ' + escapeHtml(b.return_notes) : '') + '</small></td></tr>';
  }).join('') || '<tr><td colspan="7" class="empty">No hay registros con estos filtros.</td></tr>';
  $('historyCount').textContent = historyTotal + ' registros · página ' + (historyPage + 1)+(historyChecked?' · Consulta '+formatMadrid(historyChecked):'');
  $('historyPrevBtn').disabled = historyPage === 0;
  $('historyNextBtn').disabled = (historyPage + 1) * HISTORY_PAGE_SIZE >= historyTotal;
  $('exportHistoryBtn').disabled=!historyValid;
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
    if(!historyValid)throw new Error('Actualiza el histórico antes de exportar.');
    const list=[...history],snapshots=new Map(historySnapshots);
    const header = ['Matricula','Modelo','Vendedor','Inicio previsto Madrid','Fin previsto Madrid',
      'Entrega fisica confirmada Madrid','Devolucion real Madrid','Estado','Evidencia entrega','Origen identidad','Observaciones','ID reserva','Registrada Madrid'];
    const lines = [header.map(csvCell).join(';')];
    for (const b of list) {
      const identity=snapshotIdentity(b,snapshots.get(b.id));
      const values = [identity.plate,identity.model,identity.seller,formatMadrid(b.starts_at),formatMadrid(b.ends_at),
        b.handed_over_at ? formatMadrid(b.handed_over_at) : '',b.returned_at ? formatMadrid(b.returned_at) : '',
        (historyState.get(b.id)||historyStatus(b,confirmed)),b.handed_over_at?'Entrega física confirmada':'Entrega física NO verificada',identity.evidence,b.return_notes || '',b.id,formatMadrid(b.created_at)];
      lines.push(values.map(csvCell).join(';'));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {type:'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'almoauto-historico-' + new Date().toISOString().slice(0,10) + '.csv';
    a.click(); URL.revokeObjectURL(url);
    showMessage('Exportación generada: ' + list.length + ' registros.', 'success');
  } catch(error) { if(epoch===sessionEpoch && me)showMessage('Error exportando el histórico: '+errorText(error)); }
  finally { if(epoch===sessionEpoch)btn.disabled=!historyValid; }
}
async function lookupResponsibility() {
  const epoch=sessionEpoch, request=++lookupRequest;
  $('lookupResult').textContent='Consultando registros…';
  const vehicle = $('lookupVehicle').value;
  const local = $('lookupAt').value;
  if (!vehicle || !local) { $('lookupResult').textContent='Selecciona una furgoneta y un momento.'; return; }
  $('lookupBtn').disabled = true;
  try {
    const response = await db.rpc('lookup_vehicle_usage', {
      p_vehicle_id:vehicle, p_at:madridToISOString(local),
    });
    if (epoch!==sessionEpoch || request!==lookupRequest || !me) return;
    const {data}=verifyResponse(response);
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
  } catch(error) { if(epoch===sessionEpoch && request===lookupRequest && me && !invalidateAuth(error,epoch)) $('lookupResult').textContent='No se pudo consultar: '+errorText(error); }
  finally { if(epoch===sessionEpoch && request===lookupRequest)$('lookupBtn').disabled=false; }
}

$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  if(authClosing||me)return;
  showMessage('');
  $('loginBtn').disabled = true;
  try {
    const { error } = await db.auth.signInWithPassword({
      email: $('email').value.trim(), password: $('password').value,
    });
    if (error) throw error;
    $('password').value = '';
    await checkStaffAndOpen(true);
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
  clearBackup();actionBusy=true; render();
  try {
    const response = await db.rpc('create_booking', {
      p_vehicle_id: vehicleId, p_seller: seller, p_starts_at: startsAt, p_ends_at: endsAt,
    });
    verifyResponse(response);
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
    if(epoch===sessionEpoch && me && !invalidateAuth(error,epoch)){formError(errorText(error));await loadData(true);}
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
  clearBackup();actionBusy=true; render();
  try {
    const request = action === 'return'
      ? db.rpc('complete_usage', {p_booking_id: booking.id, p_return_note: note})
      : action === 'handover'
        ? db.rpc('register_handover', {p_booking_id: booking.id})
        : db.rpc('cancel_booking', {p_booking_id: booking.id});
    const response = await request;
    verifyResponse(response);
    if(epoch!==sessionEpoch || !me) return;
    await loadData(true);
    if(epoch!==sessionEpoch || !me) return;
    showMessage(action === 'return' ? 'Devolución física registrada con hora real (incluso anticipada).'
      : action === 'handover' ? 'Uso iniciado manualmente: entrega registrada con hora real.'
      : 'Reserva cancelada y conservada en histórico.', 'success');
  } catch (error) { if(epoch===sessionEpoch && me && !invalidateAuth(error,epoch)){showMessage(errorText(error));await loadData(true);} }
  finally { if(epoch===sessionEpoch){actionBusy=false;if(me) render();} }
});

$('historySearchBtn').addEventListener('click', applyHistoryFilters);
$('historyVehicle').addEventListener('change',()=>{appliedFilters=Object.freeze({...appliedFilters,vehicle:$('historyVehicle').value});historyPage=0;loadHistory();});
$('historyClearBtn').addEventListener('click', () => {
  $('historyVehicle').value=''; $('historySeller').value='';
  $('historyFrom').value=''; $('historyTo').value=''; applyHistoryFilters();
});
$('historyPrevBtn').addEventListener('click', () => { if(historyPage>0) {historyPage--;renderHistory();} });
$('historyNextBtn').addEventListener('click', () => { if((historyPage+1)*HISTORY_PAGE_SIZE<historyTotal){historyPage++;renderHistory();} });
$('exportHistoryBtn').addEventListener('click', exportHistory);
$('lookupBtn').addEventListener('click', lookupResponsibility);
for (const id of ['lookupVehicle','lookupAt']) $(id).addEventListener('change',()=>{lookupRequest++;$('lookupBtn').disabled=false;$('lookupResult').textContent='Los criterios han cambiado; pulsa Consultar responsable.';});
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
function clearSession(){
  if(refreshTimer)clearInterval(refreshTimer);
  refreshTimer=null;me=null;sessionEpoch++;historyRequest++;lookupRequest++;
  setLoggedIn(false);
  vehicles=[];confirmed=[];history=[];historyPage=0;historyTotal=0;historyValid=false;historyChecked=null;historySnapshots=new Map();historyState=new Map();
  fleetMarkupCache=null;activeMarkupCache=null;alertsMarkupCache=null;lastSync=null;dataReady=false;stale=false;actionBusy=false;appliedFilters=historyFilters();
  for(const id of ['fleetGrid','activeRows','historyRows','alertsList','lookupResult','globalMessage','formError','historyCount','updatedAt','userLabel']) $(id).textContent='';
  for(const id of ['seller','historySeller','historyFrom','historyTo','historyVehicle','lookupVehicle','vehicleId','password','fleetFile']) $(id).value='';
  for(const id of ['historyVehicle','lookupVehicle','vehicleId']){$(id).innerHTML='';delete $(id).dataset.optionsFingerprint;}
  $('lookupResult').textContent='Selecciona un vehículo y una fecha para consultar los registros.';
  $('globalMessage').hidden=true;$('formError').hidden=true;
  adminCaps={inventory:false,purge:false};capsChecked=false;inventoryMarkupCache=null;resetInventoryForm();clearBackup();$('inventoryRows').innerHTML='';$('inventoryControls').hidden=true;$('purgeControls').hidden=true;
}
function handleAuthState(event){
  if(event==='SIGNED_OUT'){
    requireExplicitLogin();clearSession();
    if(!authClosing)showMessage('La sesión ha finalizado; vuelve a acceder.','warning');
  }
}
$('logoutBtn').addEventListener('click',async()=>{
  if(actionBusy||authClosing)return;
  authClosing=true;requireExplicitLogin();clearSession();$('loginBtn').disabled=true;
  try{const {error}=await db.auth.signOut();if(error)throw error;showMessage('Sesión cerrada.','success');}
  catch(error){showMessage('Datos locales ocultos. No se pudo confirmar el cierre de sesión; reintenta el acceso o cierra la pestaña.','warning');}
  finally{authClosing=false;$('loginBtn').disabled=false;$('logoutBtn').disabled=false;}
});
$('fleetGrid').addEventListener('error',event=>{
  const image=event.target;
  if(image?.tagName==='IMG'){image.hidden=true;image.parentElement.classList.add('is-missing');}
},true);

async function boot() {
  // El logotipo comercial Ford solo debe mostrarse si TI/Marca del
  // concesionario ha confirmado que su autorización de uso lo cubre.
  $('fordOfficialLogo').hidden = !FORD_LOGO_APPROVED;
  if(FORD_LOGO_APPROVED)$('fordOfficialLogo').src='https://upload.wikimedia.org/wikipedia/commons/3/3e/Ford_logo_flat.svg';
  $('brandMarkFallback').hidden = FORD_LOGO_APPROVED;
  if (!SUPABASE_URL.startsWith('https://') || SUPABASE_URL.includes('TU-PROYECTO')
      || !SUPABASE_PUBLISHABLE_KEY.startsWith('sb_publishable_')
      || SUPABASE_PUBLISHABLE_KEY.includes('SUSTITUIR')) {
    showMessage('Configuración pendiente: edita config.js con la URL y la Publishable key de tu proyecto Supabase.');
    $('loginBtn').disabled = true;
    return;
  }
  db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  db.auth.onAuthStateChange(handleAuthState);
  try { await checkStaffAndOpen(); }
  catch (error) { showMessage('No se pudo iniciar la aplicación: ' + errorText(error)); }
}
boot();