-- v4: inicio de uso EXCLUSIVAMENTE manual por la administradora.
-- Ejecutar tras schema.sql y upgrade-v2-history.sql. No modifica datos históricos.
begin;

-- Refuerzo contra dos entregas activas simultáneas de la misma unidad.
create unique index if not exists bookings_one_active_handover_per_vehicle
  on public.bookings(vehicle_id)
  where status = 'confirmed' and handed_over_at is not null;

create or replace function public.create_booking(
  p_vehicle_id uuid, p_seller text, p_starts_at timestamptz, p_ends_at timestamptz
) returns uuid language plpgsql security definer set search_path = '' as $$
declare new_id uuid;
begin
  if (select auth.uid()) is null or not exists
    (select 1 from public.staff where id = (select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  if p_vehicle_id is null or char_length(btrim(coalesce(p_seller,''))) not between 2 and 100 then
    raise exception 'Selecciona furgoneta y nombre válido del vendedor.';
  end if;
  if p_starts_at is null or p_ends_at is null
     or p_starts_at < now() - interval '2 minutes'
     or p_ends_at <= now() or p_ends_at <= p_starts_at
     or p_ends_at > p_starts_at + interval '30 days' then
    raise exception 'Fechas inválidas: inicio actual/futuro y duración máxima 30 días.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('fleet:' || p_vehicle_id::text,0));
  if not exists (select 1 from public.vehicles where id=p_vehicle_id and active) then
    raise exception 'La furgoneta no existe o está inactiva.';
  end if;
  -- Solo un uso con entrega física confirmada bloquea todas las reservas nuevas.
  -- Las reservas pendientes bloquean únicamente su franja programada.
  if exists (select 1 from public.bookings
             where vehicle_id=p_vehicle_id and status='confirmed'
               and handed_over_at is not null) then
    raise exception 'Furgoneta EN USO: registra su devolución antes de reservar.';
  end if;
  if exists (select 1 from public.bookings
             where vehicle_id=p_vehicle_id and status='confirmed'
               and tstzrange(starts_at,ends_at,'[)') &&
                   tstzrange(p_starts_at,p_ends_at,'[)')) then
    raise exception 'CONFLICTO: reserva confirmada en ese horario.';
  end if;
  insert into public.bookings(vehicle_id,seller,starts_at,ends_at,created_by)
  values (p_vehicle_id,btrim(p_seller),p_starts_at,p_ends_at,(select auth.uid()))
  returning id into new_id;
  return new_id;
end;
$$;

-- Se pueden cancelar reservas NO INICIADAS aunque haya pasado su inicio teórico.
create or replace function public.cancel_booking(p_booking_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_vehicle uuid; b public.bookings%rowtype;
begin
  if (select auth.uid()) is null or not exists
    (select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  select vehicle_id into v_vehicle from public.bookings where id=p_booking_id;
  if v_vehicle is null then raise exception 'Reserva inexistente.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet:'||v_vehicle::text,0));
  select * into b from public.bookings where id=p_booking_id for update;
  if b.status <> 'confirmed' then raise exception 'La reserva ya está cerrada.'; end if;
  if b.handed_over_at is not null then
    raise exception 'Uso iniciado: registra la devolución; no puedes cancelar.';
  end if;
  update public.bookings set status='cancelled',cancelled_at=clock_timestamp(),
      cancelled_by=(select auth.uid()) where id=p_booking_id;
end;
$$;

-- El inicio operativo es la hora del servidor al pulsar «Iniciar uso».
create or replace function public.register_handover(p_booking_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_vehicle uuid; b public.bookings%rowtype;
begin
  if (select auth.uid()) is null or not exists
    (select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  select vehicle_id into v_vehicle from public.bookings where id=p_booking_id;
  if v_vehicle is null then raise exception 'Reserva inexistente.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet:'||v_vehicle::text,0));
  select * into b from public.bookings where id=p_booking_id for update;
  if b.status <> 'confirmed' then raise exception 'La reserva no está abierta.'; end if;
  if b.handed_over_at is not null then raise exception 'Este uso ya se ha iniciado.'; end if;
  if b.starts_at > now() then
    raise exception 'Todavía no ha llegado el inicio previsto. Para entregar ahora crea una reserva inmediata.';
  end if;
  if exists (
    select 1 from public.bookings older
    where older.vehicle_id=v_vehicle and older.status='confirmed' and older.id <> b.id
      and (older.handed_over_at is not null
           or (older.starts_at < b.starts_at and older.starts_at <= now()))
  ) then
    raise exception 'Furgoneta ocupada o reserva anterior pendiente: resuélvela antes de iniciar este uso.';
  end if;
  update public.bookings
     set handed_over_at=clock_timestamp(),handed_over_by=(select auth.uid())
   where id=p_booking_id;
end;
$$;

-- La devolución solo cierra un uso que realmente fue iniciado.
create or replace function public.complete_usage(p_booking_id uuid,p_return_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_vehicle uuid; b public.bookings%rowtype;
begin
  if (select auth.uid()) is null or not exists
    (select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  if char_length(coalesce(p_return_note,'')) > 1000 then
    raise exception 'Las observaciones no pueden superar 1000 caracteres.';
  end if;
  select vehicle_id into v_vehicle from public.bookings where id=p_booking_id;
  if v_vehicle is null then raise exception 'Reserva inexistente.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet:'||v_vehicle::text,0));
  select * into b from public.bookings where id=p_booking_id for update;
  if b.status <> 'confirmed' then raise exception 'La reserva ya está cerrada.'; end if;
  if b.handed_over_at is null then
    raise exception 'La reserva no se ha iniciado. Debes cancelarla o iniciar el uso.';
  end if;
  update public.bookings set status='completed',returned_at=clock_timestamp(),
      returned_by=(select auth.uid()),
      return_notes=nullif(btrim(coalesce(p_return_note,'')),'')
    where id=p_booking_id;
end;
$$;

-- Mantener el RPC antiguo coherente para no permitir devoluciones sin inicio.
create or replace function public.return_booking(p_booking_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_vehicle uuid; b public.bookings%rowtype;
begin
  if (select auth.uid()) is null or not exists
    (select 1 from public.staff where id=(select auth.uid())) then
    raise exception 'Usuario no autorizado.';
  end if;
  select vehicle_id into v_vehicle from public.bookings where id=p_booking_id;
  if v_vehicle is null then raise exception 'Reserva inexistente.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet:'||v_vehicle::text,0));
  select * into b from public.bookings where id=p_booking_id for update;
  if b.status <> 'confirmed' then raise exception 'La reserva ya está cerrada.'; end if;
  if b.handed_over_at is null then
    raise exception 'Esta reserva no tiene entrega confirmada: cancélala o inicia su uso.';
  end if;
  update public.bookings set status='completed',returned_at=clock_timestamp(),
      returned_by=(select auth.uid()) where id=p_booking_id;
end;
$$;

-- Investigación histórica: nunca atribuir uso físico a una reserva sin entrega.
-- Las planificaciones sin entrega solo figuran durante su franja prevista.
create or replace function public.lookup_vehicle_usage(p_vehicle_id uuid,p_at timestamptz)
returns table(booking_id uuid,seller text,starts_at timestamptz,ends_at timestamptz,
              handed_over_at timestamptz,returned_at timestamptz,status text)
language sql stable set search_path = '' as $$
  select b.id,b.seller,b.starts_at,b.ends_at,b.handed_over_at,b.returned_at,b.status
    from public.bookings b
   where b.vehicle_id=p_vehicle_id and b.status in ('confirmed','completed')
     and (
       (b.handed_over_at is not null and b.handed_over_at <= p_at
         and (b.returned_at is null or p_at < b.returned_at))
       or (b.handed_over_at is null and b.starts_at <= p_at and p_at < b.ends_at
         and (b.returned_at is null or p_at < b.returned_at))
     )
   order by case when b.handed_over_at is null then 1 else 0 end, b.starts_at desc;
$$;

-- Conservar permisos RPC mínimos: todas las funciones verifican auth.uid() en staff.
revoke all on function public.create_booking(uuid,text,timestamptz,timestamptz),
  public.cancel_booking(uuid), public.register_handover(uuid),
  public.complete_usage(uuid,text), public.return_booking(uuid)
  from public, anon;
grant execute on function public.create_booking(uuid,text,timestamptz,timestamptz),
  public.cancel_booking(uuid), public.register_handover(uuid),
  public.complete_usage(uuid,text), public.return_booking(uuid)
  to authenticated;
commit;
