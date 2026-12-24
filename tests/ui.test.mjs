
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import * as logic from '../logic.mjs';
function harness(){
 const elements=new Map();const get=id=>{if(!elements.has(id))elements.set(id,{value:'',checked:false,hidden:false,textContent:'',disabled:false,innerHTML:'',dataset:{},children:[],listeners:{},querySelectorAll:()=>[],addEventListener(e,fn){this.listeners[e]=fn;}});return elements.get(id)};
 const storage=new Map();const context=vm.createContext({...logic,sessionStorage:{setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k)||null,removeItem:k=>storage.delete(k)},document:{getElementById:get,hidden:false},window:{scrollTo(){},confirm(){return false}},setInterval(){},clearInterval(){},console});
 const source=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8').replace(/^import .*;$/gm,'').replace(/\nboot\(\);\s*$/,'');
 vm.runInContext(source,context);return {get,context,run:code=>vm.runInContext(code,context)};
}
test('la hora de consulta no se inventa; una pérdida de conexión bloquea operaciones',()=>{
 const h=harness();h.run("me={}; vehicles=[{id:'a',plate:'DEMO-01',model:'Ford',active:true},{id:'b',plate:'DEMO-02',model:'Ford',active:false}]; confirmed=[];render()");
 assert.equal(h.get('totalStat').textContent,'—');assert.equal(h.get('bookBtn').disabled,true);
 h.run("dataReady=true;lastSync=new Date('2026-12-24T11:00:00Z');render()");const time=h.get('updatedAt').textContent;assert.equal(h.get('totalStat').textContent,1);assert.equal(h.get('bookBtn').disabled,false);
 h.run("stale=true;render()");assert.equal(h.get('updatedAt').textContent,time);assert.equal(h.get('bookBtn').disabled,true);assert.equal(h.get('syncWarning').hidden,false);
});
test('refresco del reloj no reemplaza filas estables',()=>{
 const h=harness();h.run("dataReady=true;me={};vehicles=[{id:'a',plate:'DEMO-01',model:'Ford',active:true}];confirmed=[{id:'b',vehicle_id:'a',seller:'Prueba',status:'confirmed',starts_at:'2099-12-24T11:00:00Z',ends_at:'2099-12-24T12:00:00Z'}];render()");
 let content=h.get('activeRows').innerHTML,count=0;Object.defineProperty(h.get('activeRows'),'innerHTML',{get(){return content},set(value){count++;content=value}});
 h.run("render()");assert.equal(count,0);
 h.run("confirmed[0].seller='Otro';render()");assert.equal(count,1);
});
test('histórico ignora respuesta antigua que llega después de otra consulta',async()=>{
 const h=harness();const pending=[];
 h.context.fakeDB={from(){return {select(){return this},eq(){return this},ilike(){return this},gte(){return this},lt(){return this},order(){return this},range(){return new Promise(resolve=>pending.push(resolve))}}}};
 h.run("db=fakeDB;me={};dataReady=true;readSnapshots=async()=>new Map();");const p1=h.run("loadHistory()");const p2=h.run("loadHistory()");
 pending[1]({data:[],count:0,error:null}); await p2;pending[0]({data:[],count:99,error:null}); await p1;
 assert.match(h.get('historyCount').textContent,/^0 registros · página 1 · Consulta /);
});

test('Los cambios de consulta de incidencia invalidan inmediatamente el resultado previo',()=>{const h=harness();h.get('lookupResult').textContent='Resultado anterior';h.get('lookupAt').listeners.change();assert.match(h.get('lookupResult').textContent,/criterios han cambiado/);});

test('un refresco solicitado tras una mutación espera una lectura posterior',async()=>{
 const h=harness();const queue=[];
 h.context.fakeDB={from(table){return {select(){return this},eq(){return this},order(){return this},range(){return new Promise(resolve=>queue.push({table,resolve}));}}}};
 h.run("db=fakeDB;me={};loadHistory=async()=>{};");const p1=h.run("loadData(true)");let finished=false;const p2=h.run("loadData(true)").then(()=>{finished=true});
 queue.splice(0,2).forEach(({resolve})=>resolve({data:[],count:0,error:null}));await new Promise(r=>setImmediate(r));assert.equal(finished,false);
 assert.equal(queue.length,2);queue.splice(0,2).forEach(({resolve})=>resolve({data:[],count:0,error:null})); await p1;await p2;assert.equal(finished,true);
});
test('Los contadores distinguen las tres alertas de operación',()=>{const h=harness();h.run("me={};dataReady=true;vehicles=[{id:'a',plate:'DEMO-01',model:'Ford',active:true},{id:'b',plate:'DEMO-02',model:'Ford',active:true}];confirmed=[{id:'x',vehicle_id:'a',seller:'Prueba',status:'confirmed',starts_at:'2020-12-24T11:00:00Z',ends_at:'2020-12-24T12:00:00Z',handed_over_at:'2020-12-24T11:10:00Z'},{id:'y',vehicle_id:'a',seller:'Prueba2',status:'confirmed',starts_at:'2020-12-24T12:00:00Z',ends_at:'2020-12-24T13:00:00Z'},{id:'z',vehicle_id:'b',seller:'Prueba3',status:'confirmed',starts_at:'2020-12-24T11:00:00Z',ends_at:'2020-12-24T12:00:00Z'}];render()");assert.equal(h.get('overdueStat').textContent,1);assert.equal(h.get('awaitingStat').textContent,1);assert.equal(h.get('blockedStat').textContent,1);});

test('Importación simultánea no registra otra operación y cero filas no equivale a éxito',async()=>{
 const h=harness();let release;let calls=0;
 h.get('fleetFile').files=[{text:async()=>JSON.stringify(Array.from({length:6},(_,i)=>({plate:'DEMO-0'+i,model:'Ford'})))}];
 h.context.window.confirm=()=>true;
 h.context.fakeDB={rpc(){calls++;return new Promise(resolve=>release=resolve)}};
 h.run("db=fakeDB;me={};dataReady=true;loadData=async()=>{};");const p=h.run("importVehicles()");await new Promise(r=>setImmediate(r));h.run("render()");assert.equal(h.get('importFleetBtn').disabled,true);await h.run("importVehicles()");assert.equal(calls,1);release({data:0,error:null});await p;
 assert.match(h.get('globalMessage').textContent,/ya estaba inicializada/);assert.doesNotMatch(h.get('globalMessage').textContent,/importado correctamente/);
});

function bookingRows(count){return Array.from({length:count},(_,i)=>({id:'00000000-0000-0000-0000-'+String(i+1).padStart(12,'0'),status:'confirmed',vehicle_id:'v',seller:'Prueba',starts_at:'2099-12-24T11:00:00Z',ends_at:'2099-12-24T12:00:00Z',created_at:'2026-12-24T10:00:00Z'}))}
function pagingDB(rows,{failPage=0}={}){let page=0,offset=0;return {from(table){return {select(){return this},eq(){return this},order(){return this},or(){return this},range(start,end){if(table==='vehicles')return Promise.resolve({data:[{id:'v',plate:'DEMO-01',model:'Ford',active:true}],count:1,error:null});if(end===0)return Promise.resolve({data:rows.slice(0,1),count:rows.length,error:null});page++;if(page===failPage)return Promise.resolve({data:null,error:new Error('fallo simulado')});const data=rows.slice(offset,offset+end-start+1),count=rows.length-offset;offset+=data.length;return Promise.resolve({data,count,error:null})}}}}}
test('1001 reservas abiertas se cargan completas; error página 2 conserva la última consulta',async()=>{
 const h=harness();h.context.fakeDB=pagingDB(bookingRows(1001));h.run("db=fakeDB;me={};loadHistory=async()=>{};");await h.run('loadData(true)');
 assert.equal(h.run('confirmed.length'),1001);assert.equal(h.run('stale'),false);
 h.context.fakeDB=pagingDB(bookingRows(1002),{failPage:2});h.run('db=fakeDB');await h.run('loadData(true)');assert.equal(h.run('confirmed.length'),1001);assert.equal(h.run('stale'),true);assert.equal(h.get('bookBtn').disabled,true);
});
test('SIGNED_OUT limpia resultados, opciones y credenciales, incluso durante escritura',()=>{
 const h=harness();h.run("me={display_name:'Prueba'};dataReady=true;vehicles=[{id:'v',plate:'DEMO-01',model:'Ford',active:true}];confirmed=[];render();actionBusy=true;");h.get('seller').value='Persona';h.get('password').value='secret-fixture';h.get('lookupResult').textContent='Prueba';h.run("handleAuthState('SIGNED_OUT')");
 assert.equal(h.get('dashboard').hidden,true);assert.equal(h.get('userLabel').textContent,'');assert.equal(h.get('seller').value,'');assert.equal(h.get('password').value,'');assert.equal(h.get('historyVehicle').innerHTML,'');assert.equal(h.run('confirmed.length'),0);assert.equal(h.run('me'),null);
});
test('Logout no interrumpe RPC crítico; si remoto falla no dice sesión cerrada',async()=>{
 const h=harness();let calls=0;h.context.fakeDB={auth:{signOut:async()=>{calls++;return {error:new Error('fallo simulado')}}}};h.run('db=fakeDB;me={};actionBusy=true;');
 await h.get('logoutBtn').listeners.click();assert.equal(calls,0);
 h.run('actionBusy=false');await h.get('logoutBtn').listeners.click();assert.equal(calls,1);assert.equal(h.get('dashboard').hidden,true);assert.match(h.get('globalMessage').textContent,/No se pudo confirmar/);assert.equal(h.get('loginBtn').disabled,false);
});
test('Un snapshot histórico no hereda matrícula/modelo actuales',()=>{
 const h=harness();h.run("me={};vehicles=[{id:'v',plate:'NUEVA',model:'Modelo actual',active:true}];confirmed=[];history=[{id:'b',vehicle_id:'v',seller:'actual',status:'completed',starts_at:'2026-12-24T10:00:00Z',ends_at:'2026-12-24T11:00:00Z'}];historyTotal=1;historySnapshots=new Map([['b',{plate_snapshot:'VIEJA',model_snapshot:'Modelo histórico',seller_snapshot:'Vendedor histórico'}]]);historyValid=true;renderHistory();");assert.match(h.get('historyRows').innerHTML,/VIEJA/);assert.doesNotMatch(h.get('historyRows').innerHTML,/NUEVA/);h.run('historySnapshots=new Map();renderHistory()');assert.match(h.get('historyRows').innerHTML,/Sin snapshot histórico/);
});
test('Libre ahora incluye reserva futura; alerta vehículo inactivo con reserva abierta; no se repiten alertas',()=>{
 const h=harness();h.run("me={};dataReady=true;vehicles=[{id:'a',plate:'DEMO-01',model:'Ford',active:true},{id:'b',plate:'DEMO-02',model:'Ford',active:false}];confirmed=[{id:'x',vehicle_id:'a',status:'confirmed',seller:'A',starts_at:'2099-12-24T11:00Z',ends_at:'2099-12-24T12:00Z'},{id:'y',vehicle_id:'b',status:'confirmed',seller:'B',starts_at:'2099-12-24T11:00Z',ends_at:'2099-12-24T12:00Z'}];render();");
 assert.equal(h.get('availableStat').textContent,1);assert.match(h.get('alertsList').innerHTML,/inactivo/);assert.match(h.get('fleetGrid').innerHTML,/Inactiva/);assert.match(h.get('activeRows').innerHTML,/aria-label="Cancelar reserva · DEMO-02 · B"/);
 let markup=h.get('alertsList').innerHTML,count=0;Object.defineProperty(h.get('alertsList'),'innerHTML',{get(){return markup},set(v){count++;markup=v}});h.run('render()');assert.equal(count,0);
});
test('Matrícula no aplica otros filtros pendientes y LIKE escapa barra, porcentaje y guion bajo',()=>{
 const h=harness();h.run("me={};appliedFilters=historyFilters({seller:'Anterior'});loadHistory=async()=>{};");h.get('historySeller').value='Pendiente';h.get('historyVehicle').value='v';h.get('historyVehicle').listeners.change();assert.equal(h.run('appliedFilters.seller'),'Anterior');assert.equal(h.run('appliedFilters.vehicle'),'v');assert.equal(logic.literalLike('a\\%_'),'%a\\\\\\%\\_%');
});

test('Cambio de conteo durante cursor y límite histórico se rechazan sin truncar',async()=>{
 const h=harness();let countCall=0;h.context.rows=bookingRows(1001);h.context.query=()=>({order(){return this},or(){return this},range(){countCall++;return Promise.resolve(countCall===1?{data:h.context.rows.slice(0,500),count:1001,error:null}:{data:h.context.rows.slice(500,1000),count:502,error:null})}});
 await assert.rejects(h.run("collectPages(query,'starts_at',true,500)"),/cambiaron/);
 h.context.query=()=>({order(){return this},range(){return Promise.resolve({data:[],count:20001,error:null})}});
 await assert.rejects(h.run("collectPages(query,'created_at',false,500,20000)"),/supera 20000/);
});
test('SIGNED_OUT invalida consulta de reservas en curso y no reconstruye DOM',async()=>{
 const h=harness(),pending=[];h.context.fakeDB={from(table){return {select(){return this},eq(){return this},order(){return this},range(){return new Promise(resolve=>pending.push(resolve));}}}};
 h.run("db=fakeDB;me={};loadHistory=async()=>{};");const p=h.run('loadData(true)');h.run("handleAuthState('SIGNED_OUT')");
 pending[0]({data:[{id:'v',plate:'PRUEBA',model:'Ford',active:true}],count:1,error:null});pending[1]({data:bookingRows(1),count:1,error:null});await p;
 assert.equal(h.get('dashboard').hidden,true);assert.equal(h.run('confirmed.length'),0);assert.doesNotMatch(h.get('fleetGrid').innerHTML,/PRUEBA/);
});

test('HTTP 401 invalida el DOM; fallo de red conserva sesión y advierte datos obsoletos',async()=>{
 const h=harness();let response={data:null,error:new Error('fallo de red'),status:0};
 h.context.fakeDB={from(table){return {select(){return this},eq(){return this},order(){return this},range(){if(table==='vehicles')return Promise.resolve({data:[],count:0,error:null});return Promise.resolve(response)}}}};
 h.run("db=fakeDB;me={};dataReady=true;confirmed=[];loadHistory=async()=>{};");await h.run('loadData(true)');assert.notEqual(h.run('me'),null);assert.equal(h.run('stale'),true);
 response={data:null,error:{message:'JWT expired'},status:401};await h.run('loadData(true)');assert.equal(h.run('me'),null);assert.equal(h.get('dashboard').hidden,true);assert.match(h.get('globalMessage').textContent,/sesión ya no es válida/);
});
test('Cierre remoto fallido bloquea reapertura automática; sesión puede abrirse por login voluntario',async()=>{
 const h=harness();let calls=0;h.context.fakeDB={auth:{signOut:async()=>({error:new Error('red')}),getUser:async()=>{calls++;return {data:{user:{id:'u'}},error:null}}},from(){return {select(){return this},eq(){return this},maybeSingle(){return Promise.resolve({data:{id:'u',display_name:'Prueba'},error:null})}}}};
 h.run("db=fakeDB;me={};loadData=async()=>{};");await h.get('logoutBtn').listeners.click();await h.run('checkStaffAndOpen()');assert.equal(calls,0);assert.equal(h.get('dashboard').hidden,true);await h.run('checkStaffAndOpen(true)');assert.equal(calls,1);assert.equal(h.get('dashboard').hidden,false);assert.equal(h.run('explicitLoginRequired()'),false);
});
test('El nombre accesible de devolución anticipada coincide con texto visible',()=>{
 const h=harness();h.run("me={};dataReady=true;vehicles=[{id:'v',plate:'DEMO-01',model:'Ford',active:true}];confirmed=[{id:'x',vehicle_id:'v',status:'confirmed',seller:'Prueba',starts_at:'2020-12-24T11:00Z',ends_at:'2099-12-24T12:00Z',handed_over_at:'2020-12-24T11:00Z'}];render();");assert.match(h.get('activeRows').innerHTML,/aria-label="Devolución anticipada · DEMO-01 · Prueba"/);
});
test('La consulta antigua no sigue página con nueva sesión y ocultamos resultados durante búsqueda',async()=>{
 const h=harness();let resolve,calls=0;h.context.fakeDB={from(){return {select(){return this},eq(){return this},order(){return this},range(){calls++;return new Promise(r=>resolve=r)}}}};h.run("db=fakeDB;me={};historyValid=true;");h.get('historyRows').innerHTML='Resultado privado previo';const p=h.run('loadHistory()');assert.doesNotMatch(h.get('historyRows').innerHTML,/privado previo/);assert.match(h.get('historyRows').innerHTML,/Consultando/);h.run("handleAuthState('SIGNED_OUT');me={};sessionEpoch++;");resolve({data:bookingRows(500),count:1001,error:null});await p;assert.equal(calls,1);assert.doesNotMatch(h.get('historyRows').innerHTML,/privado previo/);
});

const fakeBackup=(digest='a'.repeat(64))=>({schema_version:1,backup_at:'2026-12-24T11:00:00Z',booking_count:1,event_count:1,digest,bookings:[{id:'b',vehicle_id:'v',seller:'=TEST()',status:'completed',starts_at:'2026-12-23T09:00Z',ends_at:'2026-12-23T10:00Z',return_notes:'Prueba completa'}],events:[{id:1,booking_id:'b',vehicle_id:'v',seller_snapshot:'Vendedor histórico',plate_snapshot:'VIEJA',model_snapshot:'Modelo histórico',event_type:'registered',notes:'Original'}]});
function adminHarness({cap=true}={}){
 const h=harness();let calls=[],downloaded=[],backup=fakeBackup(),purgeError=null;
 h.context.fakeDB={rpc:async(name,args)=>{calls.push({name,args});
  if(name==='fleet_admin_capabilities')return cap?{data:{version:7,inventory_management:true,closed_history_purge:true},error:null}:{error:{code:'PGRST202',message:'Ausente'}};
  if(name==='prepare_closed_history_backup')return {data:backup,error:null};
  if(name==='purge_closed_history')return purgeError?{error:{message:purgeError}}:{data:{deleted_bookings:1,deleted_events:1},error:null};
  if(name==='create_vehicle')return {data:'new-uuid',error:null};
  return {data:null,error:null};
 }};
 h.context.downloads=downloaded;h.context.window.confirm=()=>true;
 h.run("db=fakeDB;me={};dataReady=true;stale=false;loadData=async()=>{};downloadBackup=(csv,at)=>downloads.push({csv,at});");
 return {h,calls,downloaded,setBackup:b=>backup=b,setPurgeError:e=>purgeError=e};
}
test('Backend antiguo falla cerrado: ni inventario ni borrado llaman RPC mutante',async()=>{
 const {h,calls}=adminHarness({cap:false});await h.run('checkAdminCapabilities()');h.run('render()');
 assert.equal(h.get('inventoryControls').hidden,true);assert.equal(h.get('purgeControls').hidden,true);
 await h.get('inventoryForm').listeners.submit({preventDefault(){}});await h.get('backupBtn').listeners.click();await h.get('purgeBtn').listeners.click();
 assert.deepEqual(calls.map(x=>x.name),['fleet_admin_capabilities']);
});
test('Inventario permite más de seis, editar, retira solo sin abiertas y reactiva',async()=>{
 const {h,calls}=adminHarness();await h.run('checkAdminCapabilities()');
 h.run("vehicles=Array.from({length:6},(_,i)=>({id:'v'+i,plate:'DEMO-0'+i,model:'Ford',active:i!==5}));confirmed=[{id:'b',vehicle_id:'v0',status:'confirmed',seller:'Prueba',starts_at:'2099-12-24T10:00Z',ends_at:'2099-12-24T11:00Z'}];render();");
 h.get('inventoryPlate').value='  nueva ';h.get('inventoryModel').value='Modelo';await h.get('inventoryForm').listeners.submit({preventDefault(){}});
 assert.equal(calls.at(-1).name,'create_vehicle');assert.equal(calls.at(-1).args.p_plate,'NUEVA');
 const click=(action,id)=>h.get('inventoryRows').listeners.click({target:{closest:()=>({dataset:{inventory:action,id}})}});
 await click('edit','v1');assert.equal(h.get('inventoryPlate').value,'DEMO-01');h.get('inventoryPlate').value='NUEVA-1';await h.get('inventoryForm').listeners.submit({preventDefault(){}});
 assert.equal(calls.at(-1).name,'update_vehicle');assert.equal(calls.at(-1).args.p_vehicle_id,'v1');
 const n=calls.length;await click('retire','v0');assert.equal(calls.length,n);assert.match(h.get('globalMessage').textContent,/reservas abiertas/);
 await click('retire','v1');assert.equal(calls.at(-1).name,'set_vehicle_active');assert.equal(calls.at(-1).args.p_active,false);
 await click('reactivate','v5');assert.equal(calls.at(-1).args.p_active,true);
});
test('Respaldo completo seguro y borrado guardado por descarga, frase exacta y confirmación final',async()=>{
 const {h,calls,downloaded}=adminHarness();await h.run('checkAdminCapabilities()');h.run('render()');await h.get('purgeBtn').listeners.click();assert.equal(calls.length,1);
 await h.get('backupBtn').listeners.click();assert.equal(downloaded.length,1);assert.match(downloaded[0].csv,/Prueba completa/);assert.match(downloaded[0].csv,/VIEJA/);assert.match(downloaded[0].csv,/'=TEST\(\)/);assert.doesNotMatch(downloaded[0].csv,/a{64}/);
 assert.equal(h.get('purgeBtn').disabled,true);h.get('backupConfirmed').checked=true;h.get('backupConfirmed').listeners.change();assert.equal(h.get('purgeBtn').disabled,true);
 h.get('purgePhrase').value='borrar histórico';h.get('purgePhrase').listeners.input();assert.equal(h.get('purgeBtn').disabled,true);
 h.get('purgePhrase').value='BORRAR HISTÓRICO';h.get('purgePhrase').listeners.input();assert.equal(h.get('purgeBtn').disabled,false);
 h.context.window.confirm=()=>false;await h.get('purgeBtn').listeners.click();assert.equal(calls.length,2);
 h.context.window.confirm=()=>true;await h.get('purgeBtn').listeners.click();assert.equal(calls.at(-1).name,'purge_closed_history');assert.equal(calls.at(-1).args.p_booking_count,1);assert.equal(calls.at(-1).args.p_confirmation,'BORRAR HISTÓRICO');assert.equal(h.run('backupToken'),null);
});
test('Segundo respaldo invalida confirmación anterior; error de digest exige regenerar y logout limpia token',async()=>{
 const {h,calls,setBackup,setPurgeError}=adminHarness();await h.run('checkAdminCapabilities()');
 const prepare=()=>h.get('backupBtn').listeners.click();await prepare();h.get('backupConfirmed').checked=true;h.get('purgePhrase').value='BORRAR HISTÓRICO';
 setBackup(fakeBackup('b'.repeat(64)));await prepare();assert.equal(h.get('backupConfirmed').checked,false);assert.equal(h.get('purgePhrase').value,'');
 h.get('backupConfirmed').checked=true;h.get('purgePhrase').value='BORRAR HISTÓRICO';setPurgeError('Digest obsoleto');await h.get('purgeBtn').listeners.click();assert.equal(calls.at(-1).args.p_digest,'b'.repeat(64));assert.equal(h.run('backupToken'),null);
 const n=calls.length;await h.get('purgeBtn').listeners.click();assert.equal(calls.length,n);await prepare();assert.ok(h.run('backupToken'));h.run("handleAuthState('SIGNED_OUT')");assert.equal(h.run('backupToken'),null);assert.equal(h.get('purgeControls').hidden,true);
});
test('Payload incompleto, eventos huérfanos o reservas abiertas no generan copia habilitante',()=>{
 const bad=fakeBackup();bad.bookings[0].status='confirmed';assert.throws(()=>logic.closedHistoryCsv(bad),/no cerrados/);
 const missing=fakeBackup();missing.event_count=2;assert.throws(()=>logic.closedHistoryCsv(missing),/incompleta/);
 const orphan=fakeBackup();orphan.events[0].booking_id='otro';assert.throws(()=>logic.closedHistoryCsv(orphan),/incongruentes/);
});

test('Los IDs bigint de eventos deben ser texto decimal o entero seguro',()=>{let b=fakeBackup();b.events[0].id='90071992547409931234';assert.match(logic.closedHistoryCsv(b),/90071992547409931234/);b.events[0].id=Number.MAX_SAFE_INTEGER+10;assert.throws(()=>logic.closedHistoryCsv(b),/incongruentes/);});

test('Inventario UUID pagina 1001 unidades, verifica total y conserva datos si falla la segunda página',async()=>{
 const h=harness();let fail=false;
 const rows=bookingRows(1001).map((b,i)=>({id:b.id,plate:'DEMO-'+String(1001-i).padStart(4,'0'),model:'Ford',active:true}));
 h.context.fakeDB={from(table){let cursor=null;return {select(){return this},eq(){return this},order(){return this},gt(k,id){assert.equal(k,'id');cursor=id;return this},range(start,end){if(table==='bookings')return Promise.resolve({data:[],count:0,error:null});if(fail&&cursor)return Promise.resolve({error:{message:'Error página 2'}});const remaining=rows.filter(v=>!cursor||v.id>cursor);return Promise.resolve({data:remaining.slice(0,end+1),count:remaining.length,error:null});}}},rpc:async()=>({data:{version:7,inventory_management:true,closed_history_purge:true},error:null})};
 h.run("db=fakeDB;me={};loadHistory=async()=>{};");await h.run('loadData(true)');assert.equal(h.run('vehicles.length'),1001);assert.equal(h.run('vehicles[0].plate'),'DEMO-0001');assert.equal(h.run('stale'),false);
 fail=true;await h.run('loadData(true)');assert.equal(h.run('vehicles.length'),1001);assert.equal(h.run('stale'),true);assert.equal(h.get('inventorySaveBtn').disabled,true);
});
