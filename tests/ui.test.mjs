
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import * as logic from '../logic.mjs';
function harness(){
 const elements=new Map();const get=id=>{if(!elements.has(id))elements.set(id,{value:'',checked:false,hidden:false,textContent:'',disabled:false,innerHTML:'',dataset:{},children:[],listeners:{},querySelectorAll:()=>[],addEventListener(e,fn){this.listeners[e]=fn;}});return elements.get(id)};
 const context=vm.createContext({...logic,document:{getElementById:get,hidden:false},window:{scrollTo(){},confirm(){return false}},setInterval(){},clearInterval(){},console});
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
 h.run("db=fakeDB;me={};dataReady=true;");const p1=h.run("loadHistory()");const p2=h.run("loadHistory()");
 pending[1]({data:[],count:7,error:null}); await p2;pending[0]({data:[],count:99,error:null}); await p1;
 assert.equal(h.get('historyCount').textContent,'7 registros · página 1');
});

test('Los cambios de consulta de incidencia invalidan inmediatamente el resultado previo',()=>{const h=harness();h.get('lookupResult').textContent='Resultado anterior';h.get('lookupAt').listeners.change();assert.match(h.get('lookupResult').textContent,/criterios han cambiado/);});

test('un refresco solicitado tras una mutación espera una lectura posterior',async()=>{
 const h=harness();const queue=[];
 h.context.fakeDB={from(table){return {select(){return this},eq(){return this},order(){if(table==='vehicles')return new Promise(resolve=>queue.push({table,resolve}));return this},range(){if(table==='bookings')return new Promise(resolve=>queue.push({table,resolve}));}}}};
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
