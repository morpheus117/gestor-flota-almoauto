\set ON_ERROR_STOP on
set role anon;
select test.fails('select public.fleet_admin_capabilities()','permission denied');
select test.fails($q$select public.create_vehicle('ABC','Ford')$q$,'permission denied');
select test.fails($q$select public.update_vehicle(null,'ABC','Ford')$q$,'permission denied');
select test.fails('select public.set_vehicle_active(null,false)','permission denied');
select test.fails('select public.prepare_closed_history_backup()','permission denied');
select test.fails($q$select public.purge_closed_history(null,0,0,'BORRAR HISTÓRICO')$q$,'permission denied');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
select test.fails('select public.fleet_admin_capabilities()','Usuario no autorizado');
select test.fails($q$select public.create_vehicle('ABC','Ford')$q$,'Usuario no autorizado');
select test.fails($q$select public.update_vehicle(null,'ABC','Ford')$q$,'Usuario no autorizado');
select test.fails('select public.set_vehicle_active(null,false)','Usuario no autorizado');
select test.fails('select public.prepare_closed_history_backup()','Usuario no autorizado');
select test.fails($q$select public.purge_closed_history(null,0,0,'BORRAR HISTÓRICO')$q$,'Usuario no autorizado');
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
select test.ok(public.fleet_admin_capabilities() = '{"version":7,"inventory_management":true,"closed_history_purge":true}'::jsonb,'capacidades v7');
select test.fails('delete from public.vehicles','permission denied');
select test.fails('delete from public.bookings','permission denied');
select test.fails('delete from public.booking_events','permission denied');
select test.fails('select * from private.history_purges','permission denied');
select test.fails($q$insert into public.vehicles(plate,model) values('BYPASS','FORD')$q$,'permission denied');
select public.create_vehicle('  test-extra ',' Modelo ficticio ') as extra_id \gset
select test.ok((select plate='TEST-EXTRA' and model='Modelo ficticio' and active from public.vehicles where id=:'extra_id'::uuid),'alta normalizada');
select test.fails($q$select public.create_vehicle('test-extra','Modelo')$q$,'matrícula ya existe');
select test.fails($q$select public.create_vehicle('XX','Modelo')$q$,'inválidos');
select test.fails(format($q$select public.update_vehicle(%L,'test-1','Modelo')$q$,:'extra_id'),'matrícula ya existe');
select public.update_vehicle(:'extra_id'::uuid,' test-extramod ',' Modelo cambiado ');
select test.ok((select plate='TEST-EXTRAMOD' and model='Modelo cambiado' from public.vehicles where id=:'extra_id'::uuid),'editar datos');
select public.update_vehicle((select id from public.vehicles where plate='TEST-2-EDIT'),'TEST-2-V7','Modelo v7');
select test.ok((select count(*)=3 and bool_and(plate_snapshot='TEST-2' and model_snapshot='Ford 2') from public.booking_events where seller_snapshot='Turno anterior'),'editar matrícula no cambia histórico');
select public.set_vehicle_active((select id from public.vehicles where plate='TEST-2-V7'),false);
select test.ok((select not active from public.vehicles where plate='TEST-2-V7'),'retirada lógica cerrada');
select test.fails($q$select public.create_booking((select id from public.vehicles where plate='TEST-2-V7'),'Retirada',now()+interval '24 hours',now()+interval '25 hours')$q$,'inactiva');
select public.set_vehicle_active((select id from public.vehicles where plate='TEST-2-V7'),true);
select test.ok((select active from public.vehicles where plate='TEST-2-V7'),'reactivación');
select test.fails($q$select public.set_vehicle_active((select id from public.vehicles where plate='TEST-1'),false)$q$,'reservas abiertas');
select test.ok((select active from public.vehicles where plate='TEST-1'),'retiro bloqueado conserva activo');

-- Backup closure, linked events, digest and deterministic timestamp exclusion.
with b as materialized(select public.prepare_closed_history_backup() as backup)
select backup->>'digest' as digest, (backup->>'booking_count')::int as nbook, (backup->>'event_count')::int as nevent from b \gset
select test.ok(:'digest' ~ '^[0-9a-f]{64}$' and :nbook>0 and :nevent>0,'digest SHA256 y recuentos');
select test.ok((select count(*)=:nbook from public.bookings where status in ('cancelled','completed')),'recuento cerrado exacto');
with q as materialized(select public.prepare_closed_history_backup() as backup)
select test.ok((backup->>'schema_version')::int=1 and backup ? 'backup_at' and backup->>'digest'=:'digest'
 and jsonb_array_length(backup->'bookings')=:nbook and jsonb_array_length(backup->'events')=:nevent
 and not exists(select 1 from jsonb_array_elements(backup->'events') e where jsonb_typeof(e->'id')<>'string' or e->>'id' !~ '^[0-9]+
 and not exists(select 1 from jsonb_array_elements(backup->'bookings') x where x->>'status'='confirmed')
 and not exists(select 1 from jsonb_array_elements(backup->'events') e where not exists(
   select 1 from jsonb_array_elements(backup->'bookings') b where b->>'id'=e->>'booking_id'))
 and exists(select 1 from jsonb_array_elements(backup->'events') e where e->>'plate_snapshot'='TEST-2')
 ,'respaldo completo y exclusivo de cerradas') from q;
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'borrar')$q$,:'digest',:nbook,:nevent),'Confirmación incorrecta');
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'BORRAR HISTÓRICO')$q$,:'digest',:nbook+1,:nevent),'cambió después');
-- Stale digest with equal counts: synthetic modification of a closed row.
reset role;
update public.bookings set return_notes='Nota sintética modificada' where seller='Turno anterior';
set role authenticated;
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'BORRAR HISTÓRICO')$q$,:'digest',:nbook,:nevent),'cambió después');
select test.ok((select count(*)=:nbook from public.bookings where status in ('cancelled','completed')),'fallo stale no borra');
-- Stale membership after new closed booking.
with b as materialized(select public.prepare_closed_history_backup() as backup)
select backup->>'digest' as digest, (backup->>'booking_count')::int as nbook, (backup->>'event_count')::int as nevent from b \gset
select public.create_booking(:'extra_id'::uuid,'Cambio v7',now()+interval '1 hour',now()+interval '2 hours') as extra_booking \gset
select public.cancel_booking(:'extra_booking'::uuid);
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'BORRAR HISTÓRICO')$q$,:'digest',:nbook,:nevent),'cambió después');
reset role;

-- Owner test helper for exact open-record preservation.
create table test.v7_open_before as
select (select md5(string_agg(to_jsonb(b)::text,',' order by b.id)) from public.bookings b where b.status='confirmed') as bookings,
 (select md5(string_agg(to_jsonb(e)::text,',' order by e.id)) from public.booking_events e join public.bookings b on b.id=e.booking_id where b.status='confirmed') as events;
set role authenticated;
with b as materialized(select public.prepare_closed_history_backup() as backup)
select backup->>'digest' as digest, (backup->>'booking_count')::int as nbook, (backup->>'event_count')::int as nevent from b \gset
begin;
select test.ok(public.purge_closed_history(:'digest',:nbook,:nevent,'BORRAR HISTÓRICO')=jsonb_build_object('deleted_bookings',:nbook,'deleted_events',:nevent),'purga transaccional');
select test.ok((select count(*)=0 from public.bookings where status<>'confirmed'),'purga solo cerradas');
rollback;
select test.ok((select count(*)=:nbook from public.bookings where status<>'confirmed'),'rollback restaura histórico');
select test.ok(public.purge_closed_history(:'digest',:nbook,:nevent,'BORRAR HISTÓRICO')=jsonb_build_object('deleted_bookings',:nbook,'deleted_events',:nevent),'purga exacta y confirmada');
select test.ok((select count(*)=0 from public.bookings where status<>'confirmed'),'cerradas eliminadas');
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'BORRAR HISTÓRICO')$q$,:'digest',:nbook,:nevent),'cambió después');
with b as materialized(select public.prepare_closed_history_backup() as backup)
select backup->>'digest' as empty_digest from b \gset
select test.fails(format($q$select public.purge_closed_history(%L,0,0,'BORRAR HISTÓRICO')$q$,:'empty_digest'),'No existe histórico cerrado');
reset role;
select test.ok((select bookings=(select md5(string_agg(to_jsonb(b)::text,',' order by b.id)) from public.bookings b where b.status='confirmed')
 and events=(select md5(string_agg(to_jsonb(e)::text,',' order by e.id)) from public.booking_events e join public.bookings b on b.id=e.booking_id where b.status='confirmed') from test.v7_open_before),'reservas abiertas y eventos intactos');
select test.ok((select count(*)=1 and bool_and(deleted_bookings=:nbook and deleted_events=:nevent) from private.history_purges),'registro mínimo de una purga, no del rollback');
select test.ok((select count(*)=0 from public.booking_events e left join public.bookings b on b.id=e.booking_id where b.id is null),'sin eventos huérfanos');

-- Explicit limit test, only ephemeral data; abort before any deletion.
begin;
insert into public.bookings(vehicle_id,seller,starts_at,ends_at,created_by,status,cancelled_at,cancelled_by)
select v.id,'Límite sintético',now()-interval '2 hours',now()-interval '1 hour','00000000-0000-0000-0000-000000000001','cancelled',now(),'00000000-0000-0000-0000-000000000001'
from public.vehicles v cross join generate_series(1,10001) where v.id=:'extra_id'::uuid;
set role authenticated;
select test.fails('select public.prepare_closed_history_backup()','tamaño seguro de respaldo');
select test.ok((select count(*)=10001 from public.bookings where status='cancelled'),'respaldos excesivos no borran ni truncan');
reset role;
rollback;
)
 and exists(select 1 from jsonb_array_elements(backup->'events') e where e->>'id'='9007199254740993')
 and not exists(select 1 from jsonb_array_elements(backup->'bookings') x where x->>'status'='confirmed')
 and not exists(select 1 from jsonb_array_elements(backup->'events') e where not exists(
   select 1 from jsonb_array_elements(backup->'bookings') b where b->>'id'=e->>'booking_id'))
 and exists(select 1 from jsonb_array_elements(backup->'events') e where e->>'plate_snapshot'='TEST-2')
 ,'respaldo completo y exclusivo de cerradas') from q;
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'borrar')$q$,:'digest',:nbook,:nevent),'Confirmación incorrecta');
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'BORRAR HISTÓRICO')$q$,:'digest',:nbook+1,:nevent),'cambió después');
-- Stale digest with equal counts: synthetic modification of a closed row.
reset role;
update public.bookings set return_notes='Nota sintética modificada' where seller='Turno anterior';
set role authenticated;
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'BORRAR HISTÓRICO')$q$,:'digest',:nbook,:nevent),'cambió después');
select test.ok((select count(*)=:nbook from public.bookings where status in ('cancelled','completed')),'fallo stale no borra');
-- Stale membership after new closed booking.
with b as materialized(select public.prepare_closed_history_backup() as backup)
select backup->>'digest' as digest, (backup->>'booking_count')::int as nbook, (backup->>'event_count')::int as nevent from b \gset
select public.create_booking(:'extra_id'::uuid,'Cambio v7',now()+interval '1 hour',now()+interval '2 hours') as extra_booking \gset
select public.cancel_booking(:'extra_booking'::uuid);
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'BORRAR HISTÓRICO')$q$,:'digest',:nbook,:nevent),'cambió después');
reset role;

-- Owner test helper for exact open-record preservation.
create table test.v7_open_before as
select (select md5(string_agg(to_jsonb(b)::text,',' order by b.id)) from public.bookings b where b.status='confirmed') as bookings,
 (select md5(string_agg(to_jsonb(e)::text,',' order by e.id)) from public.booking_events e join public.bookings b on b.id=e.booking_id where b.status='confirmed') as events;
set role authenticated;
with b as materialized(select public.prepare_closed_history_backup() as backup)
select backup->>'digest' as digest, (backup->>'booking_count')::int as nbook, (backup->>'event_count')::int as nevent from b \gset
begin;
select test.ok(public.purge_closed_history(:'digest',:nbook,:nevent,'BORRAR HISTÓRICO')=jsonb_build_object('deleted_bookings',:nbook,'deleted_events',:nevent),'purga transaccional');
select test.ok((select count(*)=0 from public.bookings where status<>'confirmed'),'purga solo cerradas');
rollback;
select test.ok((select count(*)=:nbook from public.bookings where status<>'confirmed'),'rollback restaura histórico');
select test.ok(public.purge_closed_history(:'digest',:nbook,:nevent,'BORRAR HISTÓRICO')=jsonb_build_object('deleted_bookings',:nbook,'deleted_events',:nevent),'purga exacta y confirmada');
select test.ok((select count(*)=0 from public.bookings where status<>'confirmed'),'cerradas eliminadas');
select test.fails(format($q$select public.purge_closed_history(%L,%s,%s,'BORRAR HISTÓRICO')$q$,:'digest',:nbook,:nevent),'cambió después');
with b as materialized(select public.prepare_closed_history_backup() as backup)
select backup->>'digest' as empty_digest from b \gset
select test.fails(format($q$select public.purge_closed_history(%L,0,0,'BORRAR HISTÓRICO')$q$,:'empty_digest'),'No existe histórico cerrado');
reset role;
select test.ok((select bookings=(select md5(string_agg(to_jsonb(b)::text,',' order by b.id)) from public.bookings b where b.status='confirmed')
 and events=(select md5(string_agg(to_jsonb(e)::text,',' order by e.id)) from public.booking_events e join public.bookings b on b.id=e.booking_id where b.status='confirmed') from test.v7_open_before),'reservas abiertas y eventos intactos');
select test.ok((select count(*)=1 and bool_and(deleted_bookings=:nbook and deleted_events=:nevent) from private.history_purges),'registro mínimo de una purga, no del rollback');
select test.ok((select count(*)=0 from public.booking_events e left join public.bookings b on b.id=e.booking_id where b.id is null),'sin eventos huérfanos');

-- Explicit limit test, only ephemeral data; abort before any deletion.
begin;
insert into public.bookings(vehicle_id,seller,starts_at,ends_at,created_by,status,cancelled_at,cancelled_by)
select v.id,'Límite sintético',now()-interval '2 hours',now()-interval '1 hour','00000000-0000-0000-0000-000000000001','cancelled',now(),'00000000-0000-0000-0000-000000000001'
from public.vehicles v cross join generate_series(1,10001) where v.id=:'extra_id'::uuid;
set role authenticated;
select test.fails('select public.prepare_closed_history_backup()','tamaño seguro de respaldo');
select test.ok((select count(*)=10001 from public.bookings where status='cancelled'),'respaldos excesivos no borran ni truncan');
reset role;
rollback;
