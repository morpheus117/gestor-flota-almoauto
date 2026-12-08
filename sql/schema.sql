-- GESTOR DE FLOTA ALMOAUTO - esquema para ejecutar UNA VEZ en Supabase SQL Editor.
-- No incluye contraseñas ni datos reales. Ejecutar como propietario del proyecto.

create extension if not exists btree_gist;

-- La tabla staff admite SOLO UNA responsable por el índice unique singleton.
-- Los vendedores NO acceden a la aplicación.
create table if not exists public.staff (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 2 and 100),
  singleton boolean not null default true unique check (singleton), -- SOLO UNA administradora
  created_at timestamptz not null default now()
);

create table if not exists public.vehicles (
  id uuid primary key default gen_random_uuid(),
  plate text not null unique check (char_length(btrim(plate)) between 3 and 20),
  model text not null check (char_length(btrim(model)) between 2 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.vehicles(id),
  seller text not null check (char_length(btrim(seller)) between 2 and 100),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'confirmed'
    check (status in ('confirmed', 'cancelled', 'completed')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id),
  returned_at timestamptz,
  returned_by uuid references auth.users(id),
  constraint valid_window check (ends_at > starts_at),
  constraint valid_return_state check (
    (status = 'completed' and returned_at is not null)
    or (status <> 'completed' and returned_at is null)
  ),
  constraint valid_cancel_state check (
    (status = 'cancelled' and cancelled_at is not null)
    or (status <> 'cancelled' and cancelled_at is null)
  ),
  -- Punto clave: imposible guardar dos reservas CONFIRMADAS solapadas
  -- para la misma furgoneta, incluso con peticiones concurrentes.
  constraint no_overlapping_confirmed_bookings exclude using gist (
    vehicle_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (status = 'confirmed')
);

create index if not exists bookings_vehicle_start_idx on public.bookings(vehicle_id, starts_at);
create index if not exists bookings_created_idx on public.bookings(created_at desc);

-- Nadie modifica tablas directamente desde el navegador.
alter table public.staff enable row level security;
alter table public.vehicles enable row level security;
alter table public.bookings enable row level security;

create policy staff_view_self on public.staff
  for select to authenticated using (id = (select auth.uid()));
create policy staff_view_vehicles on public.vehicles
  for select to authenticated using (
    exists (select 1 from public.staff s where s.id = (select auth.uid()))
  );
create policy staff_view_bookings on public.bookings
  for select to authenticated using (
    exists (select 1 from public.staff s where s.id = (select auth.uid()))
  );

revoke all on public.staff, public.vehicles, public.bookings from anon;
revoke all on public.staff, public.vehicles, public.bookings from authenticated;
grant select on public.staff, public.vehicles, public.bookings to authenticated;

-- Importación inicial, SOLO si no hay ninguna furgoneta.
-- La administradora importa un archivo JSON LOCAL desde el navegador.
-- No subas a un repositorio público las matrículas reales.
create or replace function public.initialize_vehicles(p_vehicles jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.staff where id = (select auth.uid())
  ) then
    raise exception 'Usuario no autorizado.';
  end if;

  -- Evita que dos primeros accesos intenten sembrar los mismos registros.
  perform pg_catalog.pg_advisory_xact_lock(2026, 6);
  if exists (select 1 from public.vehicles) then
    return 0;
  end if;
  if p_vehicles is null or jsonb_typeof(p_vehicles) <> 'array' then
    raise exception 'vehicles.json debe contener un array JSON.';
  end if;
  if jsonb_array_length(p_vehicles) <> 6 then
    raise exception 'El archivo inicial debe contener exactamente 6 vehículos.';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_vehicles) as x(plate text, model text)
    where x.plate is null or x.model is null
  ) then raise exception 'Cada registro debe incluir matrícula y modelo.'; end if;
  insert into public.vehicles(plate, model)
    select upper(btrim(x.plate)), btrim(x.model)
    from jsonb_to_recordset(p_vehicles) as x(plate text, model text);
  return 6;
end;
$$;

-- FIFO: la primera solicitud registrada/confirmada por el servidor gana.
-- El orden de solicitudes verbales lo controla la administradora.
-- Por adquisición del bloqueo de transacción en el servidor.
-- La restricción EXCLUDE proporciona la garantía final en concurrencia.
create or replace function public.create_booking(
  p_vehicle_id uuid, p_seller text, p_starts_at timestamptz, p_ends_at timestamptz
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  new_id uuid;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.staff where id = (select auth.uid())
  ) then
    raise exception 'Usuario no autorizado.';
  end if;
  if p_vehicle_id is null or char_length(btrim(coalesce(p_seller, ''))) not between 2 and 100 then
    raise exception 'Selecciona furgoneta y nombre válido del vendedor.';
  end if;
  -- Acepta inicio inmediato registrado por la administradora: margen de 2 min
  -- por la latencia entre el navegador y la base de datos.
  if p_starts_at is null or p_ends_at is null
     or p_starts_at < now() - interval '2 minutes'
     or p_ends_at <= now() or p_ends_at <= p_starts_at
     or p_ends_at > p_starts_at + interval '30 days' then
    raise exception 'Fechas inválidas: inicio actual/futuro y duración máxima 30 días.';
  end if;

  -- Bloquea solamente esta furgoneta mientras se decide su reserva.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('fleet:' || p_vehicle_id::text, 0)
  );
  if not exists (select 1 from public.vehicles where id = p_vehicle_id and active) then
    raise exception 'La furgoneta no existe o está inactiva.';
  end if;
  if exists (
    select 1 from public.bookings
    where vehicle_id = p_vehicle_id and status = 'confirmed'
      and starts_at <= now()
  ) then
    raise exception 'Furgoneta EN USO: no se aceptan nuevas reservas hasta la devolución manual.';
  end if;
  if exists (
    select 1 from public.bookings
    where vehicle_id = p_vehicle_id and status = 'confirmed'
      and tstzrange(starts_at, ends_at, '[)') && tstzrange(p_starts_at, p_ends_at, '[)')
  ) then
    raise exception 'CONFLICTO: otro vendedor tiene una reserva confirmada en ese horario.';
  end if;

  insert into public.bookings(vehicle_id, seller, starts_at, ends_at, created_by)
  values (p_vehicle_id, btrim(p_seller), p_starts_at, p_ends_at, (select auth.uid()))
  returning id into new_id;
  return new_id;
end;
$$;

-- La cancelación solo es posible ANTES del inicio.
create or replace function public.cancel_booking(p_booking_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  target_vehicle uuid;
  current_booking public.bookings%rowtype;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.staff where id = (select auth.uid())
  ) then raise exception 'Usuario no autorizado.'; end if;

  select vehicle_id into target_vehicle from public.bookings where id = p_booking_id;
  if target_vehicle is null then raise exception 'Reserva inexistente.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('fleet:' || target_vehicle::text, 0)
  );
  select * into current_booking from public.bookings where id = p_booking_id for update;
  if current_booking.status <> 'confirmed' then
    raise exception 'La reserva ya está cancelada o devuelta.';
  end if;
  if current_booking.starts_at <= now() and not exists (
    -- Un turno posterior que nunca pudo comenzar por falta de devolución previa
    -- se puede anular aunque su hora teórica ya haya llegado.
    select 1 from public.bookings older
    where older.vehicle_id = target_vehicle and older.status = 'confirmed'
      and older.starts_at < current_booking.starts_at and older.starts_at <= now()
  ) then
    raise exception 'La reserva ya está EN USO. Debes registrar su devolución.';
  end if;

  update public.bookings
  set status = 'cancelled', cancelled_at = now(), cancelled_by = (select auth.uid())
  where id = p_booking_id;
end;
$$;

-- Una reserva iniciada se libera exclusivamente registrando la devolución.
create or replace function public.return_booking(p_booking_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  target_vehicle uuid;
  current_booking public.bookings%rowtype;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.staff where id = (select auth.uid())
  ) then raise exception 'Usuario no autorizado.'; end if;

  select vehicle_id into target_vehicle from public.bookings where id = p_booking_id;
  if target_vehicle is null then raise exception 'Reserva inexistente.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('fleet:' || target_vehicle::text, 0)
  );
  select * into current_booking from public.bookings where id = p_booking_id for update;
  if current_booking.status <> 'confirmed' then
    raise exception 'La reserva ya está cancelada o devuelta.';
  end if;
  if current_booking.starts_at > now() then
    raise exception 'La reserva aún no ha comenzado. Puedes cancelarla.';
  end if;
  if exists (
    select 1 from public.bookings older
    where older.vehicle_id = target_vehicle and older.status = 'confirmed'
      and older.starts_at < current_booking.starts_at and older.starts_at <= now()
  ) then
    raise exception 'Este turno está bloqueado por una devolución previa pendiente.';
  end if;

  update public.bookings
  set status = 'completed', returned_at = now(), returned_by = (select auth.uid())
  where id = p_booking_id;
end;
$$;

-- Protege los RPC: acceso únicamente con sesión autenticada.
revoke all on function public.initialize_vehicles(jsonb) from public, anon;
revoke all on function public.create_booking(uuid, text, timestamptz, timestamptz) from public, anon;
revoke all on function public.cancel_booking(uuid) from public, anon;
revoke all on function public.return_booking(uuid) from public, anon;
grant execute on function public.initialize_vehicles(jsonb) to authenticated;
grant execute on function public.create_booking(uuid, text, timestamptz, timestamptz) to authenticated;
grant execute on function public.cancel_booking(uuid) to authenticated;
grant execute on function public.return_booking(uuid) to authenticated;

-- PASO MANUAL (ejecutar después de crear usuarios en Authentication > Users):
-- insert into public.staff(id, display_name)
-- select id, 'Responsable de flota' from auth.users
-- where lower(email) = lower('responsable@empresa.es')
-- on conflict (id) do update set display_name = excluded.display_name;