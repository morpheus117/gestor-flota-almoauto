import test from 'node:test';
import assert from 'node:assert/strict';
import { madridLocal, madridToISOString, overlap, vehicleState, bookingDisplayState, conflictWithConfirmed } from '../logic.mjs';

test('Madrid en invierno y verano', () => {
  assert.equal(madridToISOString('2026-12-08T10:00'), '2026-12-08T09:00:00.000Z');
  assert.equal(madridToISOString('2026-07-08T10:00'), '2026-07-08T08:00:00.000Z');
  assert.equal(madridLocal('2026-12-08T09:00:00Z'), '2026-12-08T10:00');
});
test('No acepta las horas inexistentes ni ambiguas por DST', () => {
  assert.throws(() => madridToISOString('2027-03-28T02:30'), /no existe/);
  assert.throws(() => madridToISOString('2027-10-31T02:30'), /se repite/);
});
test('Franjas adyacentes válidas; franjas solapadas denegadas', () => {
  assert.equal(overlap('2026-12-08T09:00Z', '2026-12-08T10:00Z', '2026-12-08T10:00Z', '2026-12-08T11:00Z'), false);
  assert.equal(overlap('2026-12-08T09:00Z', '2026-12-08T10:00Z', '2026-12-08T09:59Z', '2026-12-08T11:00Z'), true);
});
test('Nunca inicia el uso por llegar la hora, ni por vencer el fin', () => {
  const b = { id: 'primera', vehicle_id: 'a', status: 'confirmed', seller: 'Ana',
    starts_at: '2026-12-08T10:00:00Z', ends_at: '2026-12-08T12:00:00Z', handed_over_at: null };
  assert.equal(vehicleState('a', [b], new Date('2026-12-08T09:00:00Z')).status, 'reservada');
  assert.equal(vehicleState('a', [b], new Date('2026-12-08T10:00:00Z')).status, 'pendiente');
  assert.equal(vehicleState('a', [b], new Date('2026-12-08T13:00:00Z')).status, 'pendiente');
  assert.equal(vehicleState('a', [b], new Date('2026-12-08T13:00:00Z')).late, false);
  assert.equal(bookingDisplayState(b, [b], new Date('2026-12-08T13:00:00Z')), 'pendiente');
  assert.ok(conflictWithConfirmed('a', '2026-12-08T11:00:00Z', '2026-12-08T12:30:00Z', [b]));
});

test('Inicio manual registrado cambia a En uso y solo devolución lo libera', () => {
  const b = { id: 'primera', vehicle_id: 'a', status: 'confirmed', seller: 'Ana',
    starts_at: '2026-12-08T10:00:00Z', ends_at: '2026-12-08T12:00:00Z' };
  const afterStart = new Date('2026-12-08T11:00:00Z');
  const actual = { ...b, handed_over_at: '2026-12-08T11:00:00Z' };
  assert.equal(vehicleState('a', [b], afterStart).status, 'pendiente');
  assert.equal(vehicleState('a', [actual], afterStart).status, 'en-uso');
  assert.equal(bookingDisplayState(actual, [actual], afterStart), 'en-uso');
  assert.equal(vehicleState('a', [actual], new Date('2026-12-08T13:00:00Z')).late, true);
  assert.equal(vehicleState('a', [{...actual,status:'completed',returned_at:'2026-12-08T13:01:00Z'}], new Date('2026-12-08T14:00:00Z')).status, 'disponible');
});

test('Turnos encadenados: bloquea el segundo hasta cerrar el primero', () => {
  const b = { id: 'primera', vehicle_id: 'f1', status: 'confirmed', seller: 'Luis',
    starts_at: '2026-12-08T08:00:00Z', ends_at: '2026-12-08T09:00:00Z',
    handed_over_at: '2026-12-08T08:10:00Z' };
  const later = { id: 'segunda', vehicle_id: 'f1', status: 'confirmed', seller: 'Irene',
    starts_at: '2026-12-08T09:00:00Z', ends_at: '2026-12-08T10:00:00Z',
    handed_over_at: null };
  const now = new Date('2026-12-08T09:30:00Z');
  const state = vehicleState('f1', [b, later], now);
  assert.equal(state.status, 'en-uso');
  assert.equal(state.late, true);
  assert.equal(state.booking.id, 'primera');
  assert.equal(bookingDisplayState(later, [b, later], now), 'bloqueada');
  assert.equal(bookingDisplayState(b, [b, later], now), 'en-uso');
  const afterReturn = [{...b,status:'completed'}, later];
  assert.equal(vehicleState('f1', afterReturn, now).status, 'pendiente');
  assert.equal(vehicleState('f1', afterReturn, now).booking.id, 'segunda');
  assert.equal(bookingDisplayState(later, afterReturn, now), 'pendiente');
});

test('Dos reservas vencidas sin iniciar: solo la primera está pendiente, la segunda bloqueada', () => {
  const earlier = { id:'a', vehicle_id:'f1', status:'confirmed',
    starts_at:'2026-12-08T08:00Z',ends_at:'2026-12-08T09:00Z' };
  const later = { id:'b', vehicle_id:'f1', status:'confirmed',
    starts_at:'2026-12-08T09:00Z',ends_at:'2026-12-08T10:00Z' };
  const now = new Date('2026-12-08T11:00Z');
  assert.equal(bookingDisplayState(earlier,[earlier,later],now),'pendiente');
  assert.equal(bookingDisplayState(later,[earlier,later],now),'bloqueada');
  assert.equal(vehicleState('f1',[earlier,later],now).status,'pendiente');
});

test('Una reserva posterior, aunque libre, no equivale a disponible sin más', () => {
  const b = { id: 'b1', vehicle_id: 'f2', status: 'confirmed',
    starts_at: '2026-12-10T09:00:00Z', ends_at: '2026-12-10T12:00:00Z' };
  const now = new Date('2026-12-09T12:00:00Z');
  assert.equal(vehicleState('f2', [b], now).status, 'reservada');
  assert.equal(bookingDisplayState(b, [b], now), 'reservada');
  assert.equal(vehicleState('f3', [b], now).status, 'disponible');
});

test('Histórico: opción Todas y filtro independiente por matrícula', async () => {
  const { vehicleChoices } = await import('../logic.mjs');
  const vehicles = [
    { id: 'z', plate: '8765-ZZZ', active: true },
    { id: 'a', plate: '1111-AAA', active: true },
    { id: 'x', plate: '5555-XXX', active: false },
  ];
  const history = vehicleChoices(vehicles, {all:true});
  assert.deepEqual(history.map(x => x.label), [
    'Todas las furgonetas', '1111-AAA', '5555-XXX', '8765-ZZZ',
  ]);
  assert.deepEqual(history.map(x => x.value), ['', 'a', 'x', 'z']);
  // Una furgoneta desactivada conserva el acceso a su historial.
  assert.equal(vehicleChoices(vehicles, {activeOnly:true}).length, 3);
  assert.equal(vehicleChoices(vehicles, {activeOnly:true})[0].label,'Selecciona una furgoneta');
});

import { historyFilters, historyStatus } from '../logic.mjs';
test('Filtros congelados, fecha final inclusiva en Madrid y validación de rango',()=>{let input={vehicle:'v',seller:'  Ana  ',from:'2026-03-28',to:'2026-03-29'};let f=historyFilters(input);input.vehicle='other';assert.equal(f.vehicle,'v');assert.equal(f.seller,'Ana');assert.equal(f.from,'2026-03-27T23:00:00.000Z');assert.equal(f.to,'2026-03-29T22:00:00.000Z');assert.ok(Object.isFrozen(f));assert.throws(()=>historyFilters({from:'2026-12-30',to:'2026-12-29'}),/posterior/)});
test('El histórico distingue reservas de entregas confirmadas',()=>{let b={id:'a',vehicle_id:'v',status:'confirmed',starts_at:'2026-12-24T11:00Z',ends_at:'2026-12-24T12:00Z'};assert.equal(historyStatus(b,[b],new Date('2026-12-24T10:00Z')),'Reservada');assert.equal(historyStatus(b,[b],new Date('2026-12-24T13:00Z')),'Inicio pendiente');let actual={...b,handed_over_at:'2026-12-24T11:10Z'};assert.equal(historyStatus(actual,[actual],new Date('2026-12-24T13:00Z')),'En uso · retrasada');assert.equal(historyStatus({...actual,status:'completed'},[]),'Devuelta')});
