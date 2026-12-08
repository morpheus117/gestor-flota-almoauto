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
test('Transición automática e incidencia sin devolución', () => {
  const b = { vehicle_id: 'a', status: 'confirmed', seller: 'Ana', starts_at: '2026-12-08T10:00:00Z', ends_at: '2026-12-08T12:00:00Z' };
  assert.equal(vehicleState('a', [b], new Date('2026-12-08T09:00:00Z')).status, 'reservada');
  assert.equal(vehicleState('a', [b], new Date('2026-12-08T11:00:00Z')).status, 'en-uso');
  assert.equal(vehicleState('a', [b], new Date('2026-12-08T13:00:00Z')).late, true);
  assert.equal(vehicleState('a', [{ ...b, status: 'completed' }], new Date('2026-12-08T13:00:00Z')).status, 'disponible');
  assert.ok(conflictWithConfirmed('a', '2026-12-08T11:00:00Z', '2026-12-08T12:30:00Z', [b]));
});

test('Tras vencer el fin sigue en uso hasta devolución manual', () => {
  const b = { id: 'primera', vehicle_id: 'f1', status: 'confirmed', seller: 'Luis',
    starts_at: '2026-12-08T08:00:00Z', ends_at: '2026-12-08T09:00:00Z' };
  const later = { id: 'segunda', vehicle_id: 'f1', status: 'confirmed', seller: 'Irene',
    starts_at: '2026-12-08T09:00:00Z', ends_at: '2026-12-08T10:00:00Z' };
  const now = new Date('2026-12-08T09:30:00Z');
  const state = vehicleState('f1', [b, later], now);
  assert.equal(state.status, 'en-uso');
  assert.equal(state.late, true);
  assert.equal(state.booking.id, 'primera');
  assert.equal(bookingDisplayState(later, [b, later], now), 'bloqueada');
  assert.equal(bookingDisplayState(b, [b, later], now), 'en-uso');
  // Al registrar la devolución, el primer turno desaparece de abiertos.
  assert.equal(vehicleState('f1', [{ ...b, status: 'completed' }, later], now).booking.id, 'segunda');
  assert.equal(bookingDisplayState(later, [{ ...b, status: 'completed' }, later], now), 'en-uso');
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
