// Real Chromium acceptance with isolated local files and synthetic Supabase/auth.
// Never reads a production config or sends requests to a real service.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { resolve,dirname } from 'node:path';

const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const files=new Set(['index.html','app.js','logic.mjs','styles.css']);
const mime={html:'text/html; charset=utf-8',js:'application/javascript',mjs:'application/javascript',css:'text/css'};
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname.slice(1)||'index.html';
  if(!files.has(path)){res.writeHead(404);res.end();return}
  try{res.writeHead(200,{'Content-Type':mime[path.split('.').pop()]});res.end(await readFile(resolve(root,path)))}
  catch{res.writeHead(404);res.end()}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const client=`
const t=Date.now(), date=m=>new Date(t+m*60000).toISOString();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const vehicles=Array.from({length:6},(_,i)=>({id:id(i+1),plate:'TEST-'+(i+1),model:'Modelo prueba',active:i!==5}));
const booking=(n,v,s,a,b,h,status='confirmed',ret=null)=>({id:id(100+n),vehicle_id:id(v),seller:s,starts_at:date(a),ends_at:date(b),handed_over_at:h===null?null:date(h),returned_at:ret===null?null:date(ret),status,created_at:date(-1200+n),return_notes:null});
const bookings=[
 booking(1,1,'Vendedor A',-120,-60,-115),
 booking(2,1,'Vendedor B',-60,40,null),
 booking(3,2,'Vendedor C',-30,30,null),
 booking(4,3,'Vendedor D',60,120,null),
 booking(5,4,'Vendedor E',-180,-120,-179,'completed',-140),
 booking(6,6,'Vendedor F',70,130,null),
];
const snapshots=bookings.map(b=>({booking_id:b.id,plate_snapshot:b.seller==='Vendedor E'?'TEST-ANTIGUA':vehicles.find(x=>x.id===b.vehicle_id).plate,model_snapshot:'Modelo histórico',seller_snapshot:b.seller,event_type:'registered'}));
const tables={vehicles,bookings,booking_events:snapshots,staff:[{id:id(99),display_name:'Administración sintética'}]};
function query(table){
  let filters=[],sort=[],range=null;
  const rows=()=>{let data=tables[table].filter(r=>filters.every(f=>f(r)));
    if(sort.length)data.sort((a,b)=>{for(const [k,asc] of sort){if(a[k]!==b[k])return (a[k]<b[k]?-1:1)*(asc?1:-1)}return 0});
    return data};
  const q={select(){return q},eq(k,v){filters.push(r=>r[k]===v);return q},
    ilike(k,v){filters.push(r=>r[k].toLowerCase().includes(v.slice(1,-1).toLowerCase()));return q},
    gte(k,v){filters.push(r=>r[k]>=v);return q},gt(k,v){filters.push(r=>r[k]>v);return q},lt(k,v){filters.push(r=>r[k]<v);return q},
    in(k,v){filters.push(r=>v.includes(r[k]));return q},
    order(k,o){sort.push([k,o.ascending]);return q},
    range(a,b){range=[a,b];return q},
    maybeSingle(){return Promise.resolve({data:rows()[0]||null,error:null})},
    then(resolve){const data=rows();return Promise.resolve({data:range?data.slice(range[0],range[1]+1):data,count:data.length,error:null}).then(resolve)}};
  return q;
}
export function createClient(){
  let signed=false, callback;
  return {auth:{
    getUser:async()=>({data:{user:signed?{id:id(99)}:null},error:null}),
    signInWithPassword:async()=>{signed=true;return {error:null}},
    onAuthStateChange:fn=>{callback=fn;return {data:{subscription:{unsubscribe(){}}}}},
    signOut:async()=>{signed=false;callback?.('SIGNED_OUT',null);return {error:null}}
  },from:query,rpc:async(name,args)=>{
    if(name==='fleet_admin_capabilities')return {data:{version:7,inventory_management:true,closed_history_purge:true},error:null};
    if(name==='create_vehicle'){vehicles.push({id:id(70),plate:args.p_plate,model:args.p_model,active:true});return {data:id(70),error:null};}
    if(name==='update_vehicle'){const v=vehicles.find(x=>x.id===args.p_vehicle_id);Object.assign(v,{plate:args.p_plate,model:args.p_model});return {data:null,error:null};}
    if(name==='set_vehicle_active'){vehicles.find(x=>x.id===args.p_vehicle_id).active=args.p_active;return {data:null,error:null};}
    if(name==='prepare_closed_history_backup'){const closed=bookings.filter(b=>b.status==='completed'||b.status==='cancelled');const events=snapshots.filter(s=>closed.some(b=>b.id===s.booking_id)).map((s,i)=>({...s,id:String(i+1)}));return {data:{schema_version:1,backup_at:date(0),booking_count:closed.length,event_count:events.length,digest:'a'.repeat(64),bookings:closed,events},error:null};}
    if(name==='purge_closed_history'){if(args.p_confirmation!=='BORRAR HISTÓRICO')throw new Error('Sin confirmación sintética');return {data:{deleted_bookings:args.p_booking_count,deleted_events:args.p_event_count},error:null};}
    throw new Error('RPC no simulado: '+name);
  }};
}
`;
const browser=await chromium.launch({headless:true});
try{
 for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
  const ctx=await browser.newContext({viewport});
  const page=await ctx.newPage(); const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  const blockedRequests=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin&&url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:"export const SUPABASE_URL='https://test.invalid';export const SUPABASE_PUBLISHABLE_KEY='sb_publishable_SINTETICO';export const FORD_LOGO_APPROVED=false;"});
    if(url.origin==='https://cdn.jsdelivr.net'&&url.pathname.includes('/@supabase/supabase-js@'))return route.fulfill({contentType:'application/javascript',headers:{'Access-Control-Allow-Origin':'*'},body:client});
    if(url.origin===origin)return route.continue();
    blockedRequests.push(route.request().url());return route.abort();
  });
  await page.goto(origin);
  await page.locator('#email').fill('prueba@example.invalid');await page.locator('#password').fill('sintetica');
  await page.locator('#loginBtn').click();
  await page.locator('#dashboard').waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#historyRows').textContent.includes('TEST-ANTIGUA'));
  for(const key of ['overdueStat','awaitingStat','blockedStat'])assert.equal((await page.locator('#'+key).innerText()).trim(),'1',key);
  assert.match(await page.locator('#alertsList').innerText(),/Vehículo inactivo con reserva abierta: TEST-6/);
  assert.match(await page.locator('#fleetGrid').innerText(),/Inactiva · reserva abierta/);
  assert.equal(await page.getByRole('button',{name:'Registrar devolución · TEST-1 · Vendedor A'}).count(),1);
  assert.equal(await page.getByRole('button',{name:'Iniciar uso · TEST-2 · Vendedor C'}).count(),1);
  assert.equal(await page.getByRole('button',{name:'Cancelar reserva · TEST-1 · Vendedor B'}).count(),1);
  const scope=await page.locator('table th').evaluateAll(nodes=>nodes.every(x=>x.getAttribute('scope')==='col'));
  assert.ok(scope);assert.equal(await page.locator('table caption').count(),2);
  assert.equal(await page.locator('#fordOfficialLogo').getAttribute('src'),null);
  const bounds=await page.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth,tables:[...document.querySelectorAll('.table-scroll')].map(e=>({scroll:e.scrollWidth,client:e.clientWidth})),overflow:[...document.querySelectorAll('body *')].filter(e=>!e.closest('.table-scroll')&&e.getBoundingClientRect().right>innerWidth+1).map(e=>({tag:e.tagName,id:e.id,cls:typeof e.className==='string'?e.className:'',right:Math.round(e.getBoundingClientRect().right),scroll:e.scrollWidth,client:e.clientWidth})).slice(0,20)}));
  assert.ok(bounds.page<=bounds.viewport+1,JSON.stringify(bounds));if(viewport.width===390)assert.ok(bounds.tables.some(x=>x.scroll>x.client),'tabla mobile desplazable');
  await page.locator('#historySeller').fill('Nombre inexistente');
  await page.locator('#historyVehicle').selectOption({label:'TEST-4'});
  await page.waitForFunction(()=>document.querySelector('#historyCount').textContent.startsWith('1 registros'));
  assert.match(await page.locator('#historyRows').innerText(),/TEST-ANTIGUA/);
  assert.doesNotMatch(await page.locator('#historyRows').innerText(),/Vendedor A/);
  await page.locator('#historySearchBtn').click();
  await page.locator('#historyRows').getByText('No hay registros con estos filtros.').waitFor();
  await page.locator('#inventoryControls').waitFor({state:'visible'});
  await page.locator('#inventoryPlate').fill('NUEVA-7');await page.locator('#inventoryModel').fill('Modelo nuevo');await page.locator('#inventorySaveBtn').click();
  await page.getByRole('button',{name:'Editar NUEVA-7'}).waitFor();await page.getByRole('button',{name:'Editar NUEVA-7'}).click();await page.locator('#inventoryModel').fill('Modelo editado');await page.locator('#inventorySaveBtn').click();
  await page.getByText('Modelo editado',{exact:true}).first().waitFor();
  page.on('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'Retirar NUEVA-7'}).click();await page.getByRole('button',{name:'Reactivar NUEVA-7'}).waitFor();await page.getByRole('button',{name:'Reactivar NUEVA-7'}).click();await page.getByRole('button',{name:'Retirar NUEVA-7'}).waitFor();
  await page.locator('#purgeControls').waitFor({state:'visible'});assert.equal(await page.locator('#purgeBtn').isEnabled(),false);
  const pendingDownload=page.waitForEvent('download');await page.locator('#backupBtn').click();const download=await pendingDownload;assert.match(download.suggestedFilename(),/almoauto-respaldo-historico/);assert.equal(await page.locator('#purgeBtn').isEnabled(),false);
  await page.locator('#backupConfirmed').check();await page.locator('#purgePhrase').fill('BORRAR HISTÓRICO');assert.equal(await page.locator('#purgeBtn').isEnabled(),true);await page.locator('#purgeBtn').click();await page.getByText(/Histórico cerrado eliminado/).waitFor();assert.equal(await page.locator('#purgeBtn').isEnabled(),false);
  await page.locator('#logoutBtn').click();await page.locator('#loginSection').waitFor({state:'visible'});
  assert.equal(await page.locator('#dashboard').isVisible(),false);
  assert.doesNotMatch(await page.locator('#dashboard').innerText(),/Vendedor A|TEST-ANTIGUA/);
  assert.deepEqual(errors,[]);
  assert.ok(blockedRequests.every(u=>!u.includes('supabase.co')&&!u.includes('Ford_logo')),'no llamadas al backend ni logo');
  console.log('Aceptación Chromium post-login sintética OK: '+viewport.width+'×'+viewport.height);
  await ctx.close();
 }
}finally{await browser.close();await new Promise(r=>server.close(r))}
