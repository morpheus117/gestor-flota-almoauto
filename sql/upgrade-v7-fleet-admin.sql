-- v7: inventory maintenance and explicit backed-up purge of closed history.
-- Review and apply only after explicit production authorization. No data changes at install.
begin;

create table if not exists private.history_purges (
  id bigint generated always as identity primary key,
  purged_at timestamptz not null default clock_timestamp(),
  deleted_bookings integer not null check (deleted_bookings > 0),
  deleted_events integer not null check (deleted_events >= 0)
);
revoke all on private.history_purges from public, anon, authenticated;

create or replace function public.create_vehicle(p_plate text,p_model text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare plate_normalized text := upper(btrim(coalesce(p_plate,'')));
        model_normalized text := btrim(coalesce(p_model,'')); new_id uuid;
begin
  if (select auth.uid()) is null or not exists(select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  if char_length(plate_normalized) not between 3 and 20 or char_length(model_normalized) not between 2 and 100 then
    raise exception 'Matrícula y modelo inválidos.';
  end if;
  -- Serialize manual additions with initial six-vehicle import, even before an inventory exists.
  perform pg_catalog.pg_advisory_xact_lock(2026,6);
  -- Same normalization as initial import. Unique constraint is the final concurrency guard.
  if exists(select 1 from public.vehicles v where upper(btrim(v.plate))=plate_normalized) then
    raise exception 'La matrícula ya existe.';
  end if;
  insert into public.vehicles(plate,model) values(plate_normalized,model_normalized)
  returning id into new_id;
  return new_id;
exception when unique_violation then
  raise exception 'La matrícula ya existe.';
end $$;

create or replace function public.update_vehicle(p_vehicle_id uuid,p_plate text,p_model text)
returns void language plpgsql security definer set search_path = '' as $$
declare plate_normalized text := upper(btrim(coalesce(p_plate,'')));
        model_normalized text := btrim(coalesce(p_model,''));
begin
  if (select auth.uid()) is null or not exists(select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  if p_vehicle_id is null or char_length(plate_normalized) not between 3 and 20 or char_length(model_normalized) not between 2 and 100 then
    raise exception 'Matrícula y modelo inválidos.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet:'||p_vehicle_id::text,0));
  if exists(select 1 from public.vehicles v where v.id<>p_vehicle_id and upper(btrim(v.plate))=plate_normalized) then
    raise exception 'La matrícula ya existe.';
  end if;
  update public.vehicles set plate=plate_normalized,model=model_normalized where id=p_vehicle_id;
  if not found then raise exception 'La furgoneta no existe.'; end if;
  -- Never modify public.bookings or public.booking_events here.
exception when unique_violation then
  raise exception 'La matrícula ya existe.';
end $$;

create or replace function public.set_vehicle_active(p_vehicle_id uuid,p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or not exists(select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  if p_vehicle_id is null or p_active is null then raise exception 'Vehículo y estado obligatorios.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet:'||p_vehicle_id::text,0));
  if not p_active and exists(select 1 from public.bookings where vehicle_id=p_vehicle_id and status='confirmed') then
    raise exception 'No se puede retirar una furgoneta con reservas abiertas.';
  end if;
  update public.vehicles set active=p_active where id=p_vehicle_id;
  if not found then raise exception 'La furgoneta no existe.'; end if;
end $$;

-- Internal helper: deterministic, consistent single-statement snapshot of closed records only.
-- schema_version=1: event id is a decimal string to preserve bigint precision in JavaScript.
-- Counts and byte limit fail explicitly instead of producing truncated or partial backups.
create or replace function private.closed_history_payload()
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare payload jsonb; booking_count integer; event_count integer;
begin
  with closed as materialized (
    select b.* from public.bookings b where b.status in ('completed','cancelled') order by b.id limit 10001
  ), related as materialized (
    select e.* from public.booking_events e join closed b on b.id=e.booking_id order by e.id limit 40001
  )
  select jsonb_build_object(
    'schema_version',1,
    'booking_count',(select count(*) from closed),
    'event_count',(select count(*) from related),
    'bookings',coalesce((select jsonb_agg(to_jsonb(b) order by b.id) from closed b),'[]'::jsonb),
    'events',coalesce((select jsonb_agg((to_jsonb(e)||jsonb_build_object('id',e.id::text)) order by e.id) from related e),'[]'::jsonb)
  ) into payload;
  booking_count := (payload->>'booking_count')::integer;
  event_count := (payload->>'event_count')::integer;
  if booking_count>10000 or event_count>40000 or octet_length(payload::text)>10000000 then
    raise exception 'El histórico cerrado supera el tamaño seguro de respaldo. No se ha borrado ningún registro.';
  end if;
  return payload;
end $$;
revoke all on function private.closed_history_payload() from public,anon,authenticated;

create or replace function public.prepare_closed_history_backup()
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare payload jsonb;
begin
  if (select auth.uid()) is null or not exists(select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  payload:=private.closed_history_payload();
  return payload || jsonb_build_object(
    'backup_at',clock_timestamp(),
    'digest',encode(sha256(convert_to(payload::text,'UTF8')),'hex')
  );
end $$;

create or replace function public.purge_closed_history(p_digest text,p_booking_count integer,p_event_count integer,p_confirmation text)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare payload jsonb; digest text; expected_bookings integer; expected_events integer;
        deleted_bookings integer; deleted_events integer;
begin
  if (select auth.uid()) is null or not exists(select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  if p_confirmation is distinct from 'BORRAR HISTÓRICO' then raise exception 'Confirmación incorrecta.'; end if;
  if p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or p_booking_count is null or p_event_count is null then
    raise exception 'Respaldo inválido.';
  end if;
  -- Wait for any booking mutations and prevent new ones while comparing and deleting.
  -- All existing booking mutations lock bookings before their audit trigger touches events.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'La purga requiere una transacción READ COMMITTED.';
  end if;
  lock table public.bookings in exclusive mode;
  lock table public.booking_events in exclusive mode;
  payload:=private.closed_history_payload();
  digest:=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
  expected_bookings:=(payload->>'booking_count')::integer;
  expected_events:=(payload->>'event_count')::integer;
  if p_digest is distinct from digest or p_booking_count is distinct from expected_bookings or p_event_count is distinct from expected_events then
    raise exception 'El histórico cambió después del respaldo. Descarga una nueva copia antes de borrar.';
  end if;
  if expected_bookings=0 then raise exception 'No existe histórico cerrado para borrar.'; end if;
  delete from public.booking_events e using public.bookings b where e.booking_id=b.id and b.status in ('completed','cancelled');
  get diagnostics deleted_events = row_count;
  delete from public.bookings where status in ('completed','cancelled');
  get diagnostics deleted_bookings = row_count;
  if deleted_bookings<>expected_bookings or deleted_events<>expected_events then
    raise exception 'No coincide el recuento del respaldo; borrado revertido.';
  end if;
  insert into private.history_purges(deleted_bookings,deleted_events) values(deleted_bookings,deleted_events);
  return jsonb_build_object('deleted_bookings',deleted_bookings,'deleted_events',deleted_events);
end $$;

create or replace function public.fleet_admin_capabilities()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or not exists(select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  return jsonb_build_object('version',7,'inventory_management',true,'closed_history_purge',true);
end $$;

revoke all on function public.fleet_admin_capabilities(),public.create_vehicle(text,text),public.update_vehicle(uuid,text,text),
  public.set_vehicle_active(uuid,boolean),public.prepare_closed_history_backup(),
  public.purge_closed_history(text,integer,integer,text) from public,anon,authenticated;
grant execute on function public.fleet_admin_capabilities(),public.create_vehicle(text,text),public.update_vehicle(uuid,text,text),
  public.set_vehicle_active(uuid,boolean),public.prepare_closed_history_backup(),
  public.purge_closed_history(text,integer,integer,text) to authenticated;
commit;
