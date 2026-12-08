-- Evolución v2: trazabilidad de entregas y devoluciones. Ejecutar DESPUÉS de sql/schema.sql.
-- Idempotente y no destructivo para datos históricos.
begin;
alter table public.bookings add column if not exists handed_over_at timestamptz;
alter table public.bookings add column if not exists handed_over_by uuid references auth.users(id);
alter table public.bookings add column if not exists return_notes text;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists public.booking_events (
 id bigint generated always as identity primary key,
 booking_id uuid not null references public.bookings(id),
 vehicle_id uuid not null references public.vehicles(id),
 event_type text not null check (event_type in ('registered','handed_over','returned','cancelled')),
 happened_at timestamptz not null,
 recorded_at timestamptz not null default clock_timestamp(),
 actor_id uuid references auth.users(id),
 seller_snapshot text not null,
 plate_snapshot text not null,
 model_snapshot text not null,
 planned_start_snapshot timestamptz not null,
 planned_end_snapshot timestamptz not null,
 notes text,
 unique (booking_id,event_type)
);
alter table public.booking_events enable row level security;
revoke all on public.booking_events from public,anon,authenticated;
grant select on public.booking_events to authenticated;
drop policy if exists staff_read_booking_events on public.booking_events;
create policy staff_read_booking_events on public.booking_events for select to authenticated using (exists(select 1 from public.staff s where s.id=(select auth.uid())));

create or replace function private.audit_booking_changes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_plate text; v_model text;
begin
  select plate, model into v_plate, v_model from public.vehicles where id = new.vehicle_id;
  if tg_op = 'INSERT' then
    insert into public.booking_events
      (booking_id,vehicle_id,event_type,happened_at,actor_id,seller_snapshot,plate_snapshot,model_snapshot,planned_start_snapshot,planned_end_snapshot)
    values
      (new.id,new.vehicle_id,'registered',new.created_at,new.created_by,new.seller,v_plate,v_model,new.starts_at,new.ends_at);
  elsif tg_op = 'UPDATE' then
    if new.handed_over_at is distinct from old.handed_over_at and new.handed_over_at is not null then
      insert into public.booking_events
        (booking_id,vehicle_id,event_type,happened_at,actor_id,seller_snapshot,plate_snapshot,model_snapshot,planned_start_snapshot,planned_end_snapshot)
      values
        (new.id,new.vehicle_id,'handed_over',new.handed_over_at,new.handed_over_by,new.seller,v_plate,v_model,new.starts_at,new.ends_at)
      on conflict (booking_id,event_type) do nothing;
    end if;
    if new.status = 'completed' and old.status is distinct from new.status then
      insert into public.booking_events
        (booking_id,vehicle_id,event_type,happened_at,actor_id,seller_snapshot,plate_snapshot,model_snapshot,planned_start_snapshot,planned_end_snapshot,notes)
      values
        (new.id,new.vehicle_id,'returned',new.returned_at,new.returned_by,new.seller,v_plate,v_model,new.starts_at,new.ends_at,new.return_notes)
      on conflict (booking_id,event_type) do nothing;
    end if;
    if new.status = 'cancelled' and old.status is distinct from new.status then
      insert into public.booking_events
        (booking_id,vehicle_id,event_type,happened_at,actor_id,seller_snapshot,plate_snapshot,model_snapshot,planned_start_snapshot,planned_end_snapshot)
      values
        (new.id,new.vehicle_id,'cancelled',new.cancelled_at,new.cancelled_by,new.seller,v_plate,v_model,new.starts_at,new.ends_at)
      on conflict (booking_id,event_type) do nothing;
    end if;
  end if;
  return new;
end;
$function$
;

create or replace function public.complete_usage(p_booking_id uuid, p_return_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id uuid; b public.bookings%rowtype;
begin
  if (select auth.uid()) is null or not exists
    (select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  if char_length(coalesce(p_return_note,'')) > 1000 then
    raise exception 'Las observaciones no pueden superar 1000 caracteres.';
  end if;
  select vehicle_id into v_id from public.bookings where id=p_booking_id;
  if v_id is null then raise exception 'Reserva inexistente.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet:'||v_id::text,0));
  select * into b from public.bookings where id=p_booking_id for update;
  if b.status <> 'confirmed' then raise exception 'La reserva ya ha sido cerrada.'; end if;
  if b.starts_at > now() then raise exception 'La reserva aun no ha comenzado. Puedes cancelarla.'; end if;
  if exists (select 1 from public.bookings older where
      older.vehicle_id=v_id and older.status='confirmed'
      and older.starts_at < b.starts_at and older.starts_at <= now())
  then raise exception 'La reserva esta bloqueada por otra devolucion pendiente.'; end if;
  update public.bookings
    set status='completed',returned_at=clock_timestamp(),
        returned_by=(select auth.uid()),return_notes=nullif(btrim(coalesce(p_return_note,'')),'')
    where id=p_booking_id;
end;
$function$
;

create or replace function public.lookup_vehicle_usage(p_vehicle_id uuid, p_at timestamp with time zone)
 RETURNS TABLE(booking_id uuid, seller text, starts_at timestamp with time zone, ends_at timestamp with time zone, handed_over_at timestamp with time zone, returned_at timestamp with time zone, status text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select b.id,b.seller,b.starts_at,b.ends_at,b.handed_over_at,b.returned_at,b.status
  from public.bookings b
  where b.vehicle_id=p_vehicle_id and b.status in ('confirmed','completed')
    and coalesce(b.handed_over_at,b.starts_at)<=p_at
    and (b.returned_at is null or p_at < b.returned_at)
  order by case when b.handed_over_at is null then 1 else 0 end, b.starts_at desc;
$function$
;

create or replace function public.register_handover(p_booking_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id uuid; b public.bookings%rowtype;
begin
  if (select auth.uid()) is null or not exists
    (select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  select vehicle_id into v_id from public.bookings where id=p_booking_id;
  if v_id is null then raise exception 'Reserva inexistente.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet:'||v_id::text,0));
  select * into b from public.bookings where id=p_booking_id for update;
  if b.status <> 'confirmed' then raise exception 'La reserva no esta abierta.'; end if;
  if b.handed_over_at is not null then raise exception 'Esta entrega ya esta confirmada.'; end if;
  if b.starts_at > now() then raise exception 'Aun no ha llegado el inicio previsto. Para entregar antes, crea una reserva inmediata.'; end if;
  if exists (select 1 from public.bookings older where
      older.vehicle_id=v_id and older.status='confirmed'
      and older.id <> b.id and older.starts_at < b.starts_at and older.starts_at <= now())
  then raise exception 'Otra entrega anterior sigue abierta. Registra primero su devolucion.'; end if;
  update public.bookings set handed_over_at=clock_timestamp(),handed_over_by=(select auth.uid())
  where id=p_booking_id;
end;
$function$
;

revoke all on function private.audit_booking_changes() from public, anon, authenticated;
drop trigger if exists audit_booking_actions on public.bookings;
create trigger audit_booking_actions after insert or update on public.bookings
for each row execute function private.audit_booking_changes();
-- Migrar eventos existentes sin inventar una entrega física anterior:
insert into public.booking_events
 (booking_id,vehicle_id,event_type,happened_at,actor_id,seller_snapshot,plate_snapshot,model_snapshot,planned_start_snapshot,planned_end_snapshot)
select b.id,b.vehicle_id,'registered',b.created_at,b.created_by,b.seller,v.plate,v.model,b.starts_at,b.ends_at
from public.bookings b join public.vehicles v on v.id=b.vehicle_id on conflict (booking_id,event_type) do nothing;
insert into public.booking_events
 (booking_id,vehicle_id,event_type,happened_at,actor_id,seller_snapshot,plate_snapshot,model_snapshot,planned_start_snapshot,planned_end_snapshot,notes)
select b.id,b.vehicle_id,'returned',b.returned_at,b.returned_by,b.seller,v.plate,v.model,b.starts_at,b.ends_at,b.return_notes
from public.bookings b join public.vehicles v on v.id=b.vehicle_id where b.status='completed' and b.returned_at is not null
on conflict (booking_id,event_type) do nothing;
insert into public.booking_events
 (booking_id,vehicle_id,event_type,happened_at,actor_id,seller_snapshot,plate_snapshot,model_snapshot,planned_start_snapshot,planned_end_snapshot)
select b.id,b.vehicle_id,'cancelled',b.cancelled_at,b.cancelled_by,b.seller,v.plate,v.model,b.starts_at,b.ends_at
from public.bookings b join public.vehicles v on v.id=b.vehicle_id where b.status='cancelled' and b.cancelled_at is not null
on conflict (booking_id,event_type) do nothing;
revoke all on function public.register_handover(uuid),public.complete_usage(uuid,text),public.lookup_vehicle_usage(uuid,timestamptz) from public, anon;
grant execute on function public.register_handover(uuid),public.complete_usage(uuid,text),public.lookup_vehicle_usage(uuid,timestamptz) to authenticated;
commit;
