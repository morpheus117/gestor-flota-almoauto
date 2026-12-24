\set ON_ERROR_STOP on
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
insert into public.staff(id,display_name) values ('00000000-0000-0000-0000-000000000001','Administradora prueba');
select test.fails($q$insert into public.staff(id,display_name) values ('00000000-0000-0000-0000-000000000002','Segunda prueba')$q$,'duplicate key');
set role anon;
select test.fails('select * from public.vehicles','permission denied');
select test.fails('select * from public.bookings','permission denied');
select test.fails('select * from public.booking_events','permission denied');
select test.fails($q$select public.initialize_vehicles('[]')$q$,'permission denied');
select test.fails($q$select * from public.lookup_vehicle_usage(null,now())$q$,'permission denied');
select test.fails($q$select public.create_booking(null,'Anónimo',now(),now()+interval '1 hour')$q$,'permission denied');
select test.fails('select public.register_handover(null)','permission denied');
select test.fails($q$select public.complete_usage(null,'')$q$,'permission denied');
select test.fails('select public.cancel_booking(null)','permission denied');
select test.fails('select public.return_booking(null)','permission denied');
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
select test.fails($q$select public.initialize_vehicles('[]')$q$,'exactamente 6');
select test.ok(public.initialize_vehicles('[{"plate":"TEST-1","model":"Ford 1"},{"plate":"TEST-2","model":"Ford 2"},{"plate":"TEST-3","model":"Ford 3"},{"plate":"TEST-4","model":"Ford 4"},{"plate":"TEST-5","model":"Ford 5"},{"plate":"TEST-6","model":"Ford 6"}]')=6,'importar seis');
select test.ok(public.initialize_vehicles('[]')=0,'segunda importación devuelve cero');
select test.ok((select count(*)=6 from public.vehicles),'staff ve inventario');
select test.fails($q$delete from public.vehicles$q$,'permission denied');
select public.create_booking((select id from public.vehicles where plate='TEST-1'),'Reserva futura',now()+interval '1 hour',now()+interval '2 hours');
select test.fails($q$select public.create_booking((select id from public.vehicles where plate='TEST-1'),'Solape',now()+interval '90 minutes',now()+interval '3 hours')$q$,'CONFLICTO');
-- Exact adjacency must use the persisted endpoint, not fresh now().
select public.create_booking(vehicle_id,'Contigua',ends_at,ends_at+interval '1 hour') from public.bookings where seller='Reserva futura';
select test.fails($q$select public.register_handover((select id from public.bookings where seller='Reserva futura'))$q$,'Todavía no');
select test.ok((select count(*)=1 and bool_and(handed_over_at is null) from public.lookup_vehicle_usage((select id from public.vehicles where plate='TEST-1'),(select starts_at from public.bookings where seller='Reserva futura'))),'lookup planificado');
select test.ok((select count(*)=0 from public.lookup_vehicle_usage((select id from public.vehicles where plate='TEST-1'),now()+interval '4 hours')),'lookup planeado fuera de franja');
reset role;

-- Owner seeds an aged synthetic fixture to test elapsed windows without waiting or bypassing the application in production.
insert into public.bookings(vehicle_id,seller,starts_at,ends_at,created_by)
select id,'Turno anterior',now()-interval '2 hours',now()-interval '1 hour','00000000-0000-0000-0000-000000000001' from public.vehicles where plate='TEST-2';
insert into public.bookings(vehicle_id,seller,starts_at,ends_at,created_by)
select id,'Turno posterior',now()-interval '1 hour',now()+interval '1 hour','00000000-0000-0000-0000-000000000001' from public.vehicles where plate='TEST-2';
insert into public.bookings(vehicle_id,seller,starts_at,ends_at,created_by)
select id,'Vencida sin entrega',now()-interval '3 hours',now()-interval '2 hours','00000000-0000-0000-0000-000000000001' from public.vehicles where plate='TEST-3';

set role authenticated;
select test.ok((select count(*)=3 and bool_and(handed_over_at is null) from public.bookings where seller in ('Turno anterior','Turno posterior','Vencida sin entrega')),'reloj no inicia');
select test.fails($q$select public.register_handover((select id from public.bookings where seller='Turno posterior'))$q$,'reserva anterior pendiente');
select test.fails($q$select public.complete_usage((select id from public.bookings where seller='Vencida sin entrega'),'')$q$,'no se ha iniciado');
select test.fails($q$select public.return_booking((select id from public.bookings where seller='Vencida sin entrega'))$q$,'no tiene entrega confirmada');
select public.cancel_booking((select id from public.bookings where seller='Vencida sin entrega'));
select test.ok((select status='cancelled' and handed_over_at is null and returned_at is null from public.bookings where seller='Vencida sin entrega'),'cancelar vencida sin inventar uso');
select public.register_handover((select id from public.bookings where seller='Turno anterior'));
select test.fails($q$select public.register_handover((select id from public.bookings where seller='Turno posterior'))$q$,'Furgoneta ocupada');
select test.fails($q$select public.create_booking((select id from public.vehicles where plate='TEST-2'),'Otra futura',now()+interval '3 hours',now()+interval '4 hours')$q$,'Furgoneta EN USO');
select test.fails($q$select public.cancel_booking((select id from public.bookings where seller='Turno anterior'))$q$,'Uso iniciado');
select test.ok((select count(*)=1 from public.bookings where status='confirmed' and handed_over_at is not null),'una entrega activa');
select test.ok((select count(*)=2 and count(*) filter(where handed_over_at is not null)=1 from public.lookup_vehicle_usage((select id from public.vehicles where plate='TEST-2'),clock_timestamp())),'lookup entrega real y turno previsto diferenciados');
select public.complete_usage((select id from public.bookings where seller='Turno anterior'),'Nota ficticia');
select public.register_handover((select id from public.bookings where seller='Turno posterior'));
select public.complete_usage((select id from public.bookings where seller='Turno posterior'),'');
select test.ok((select count(*)=2 and bool_and(handed_over_at is not null and returned_at>=handed_over_at) from public.bookings where seller in ('Turno anterior','Turno posterior')),'devoluciones manuales');
select test.ok((select count(*)=3 and bool_and(plate_snapshot='TEST-2' and seller_snapshot='Turno anterior' and model_snapshot='Ford 2') from public.booking_events where booking_id=(select id from public.bookings where seller='Turno anterior')),'tres snapshots auditados');
select test.ok((select notes='Nota ficticia' from public.booking_events where seller_snapshot='Turno anterior' and event_type='returned'),'nota auditable');
select test.fails('delete from public.booking_events','permission denied');
select test.fails('delete from public.bookings','permission denied');
reset role;
update public.vehicles set plate='TEST-2-EDIT',model='Ford editado' where plate='TEST-2';
select test.ok((select count(*)=3 and bool_and(plate_snapshot='TEST-2' and model_snapshot='Ford 2') from public.booking_events where seller_snapshot='Turno anterior'),'corrección de inventario no cambia snapshots');
-- The partial unique index independently rejects a second active handover.
begin;
insert into public.bookings(vehicle_id,seller,starts_at,ends_at,created_by,handed_over_at,handed_over_by)
select id,'Unica activa test',now()-interval '2 hours',now()-interval '1 hour','00000000-0000-0000-0000-000000000001',now(),'00000000-0000-0000-0000-000000000001' from public.vehicles where plate='TEST-4';
select test.fails($q$insert into public.bookings(vehicle_id,seller,starts_at,ends_at,created_by,handed_over_at,handed_over_by)
select id,'Segunda activa test',now()-interval '1 hour',now(),'00000000-0000-0000-0000-000000000001',now(),'00000000-0000-0000-0000-000000000001' from public.vehicles where plate='TEST-4'$q$,'bookings_one_active_handover_per_vehicle');
rollback;
select test.ok(exists(select 1 from pg_indexes where schemaname='public' and indexname='bookings_one_active_handover_per_vehicle'),'índice único instalado');

select id as known_vehicle_id from public.vehicles where plate='TEST-1' \gset
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
select test.ok((select count(*)=0 from public.vehicles),'nonstaff sin inventario');
select test.ok((select count(*)=0 from public.bookings),'nonstaff sin reservas');
select test.ok((select count(*)=0 from public.booking_events),'nonstaff sin eventos');
select test.ok((select count(*)=0 from public.lookup_vehicle_usage(:'known_vehicle_id'::uuid,now()+interval '90 minutes')),'nonstaff lookup sin filas');
select test.fails($q$select public.create_booking(null,'No autorizado',now(),now()+interval '1 hour')$q$,'Usuario no autorizado');
select test.fails('select public.register_handover(null)','Usuario no autorizado');
select test.fails($q$select public.complete_usage(null,'')$q$,'Usuario no autorizado');
select test.fails('select public.cancel_booking(null)','Usuario no autorizado');
select test.fails('select public.return_booking(null)','Usuario no autorizado');
select test.fails($q$select public.initialize_vehicles('[]')$q$,'Usuario no autorizado');
reset role;
-- Preserve exact booking and event contents when re-applying only v4 to v4.
create table test.before_upgrade as select (select md5(string_agg(to_jsonb(b)::text,',' order by b.id)) from public.bookings b) as bookings,
 (select md5(string_agg(to_jsonb(e)::text,',' order by e.id)) from public.booking_events e) as events;
