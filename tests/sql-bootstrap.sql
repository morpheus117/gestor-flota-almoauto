\set ON_ERROR_STOP on
-- Exclusively a disposable PostgreSQL database; never run against Supabase.
do $$ begin
  if current_database() <> 'almoauto_ci' or to_regclass('public.bookings') is not null
     or to_regclass('auth.users') is not null then
    raise exception 'Se requiere una base almoauto_ci vacía';
  end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
grant usage on schema auth to anon,authenticated;
grant execute on function auth.uid() to anon,authenticated;
create schema test;
create function test.ok(condition boolean, label text) returns void language plpgsql as $$
begin
  if condition is distinct from true then raise exception 'Prueba fallida: %',label; end if;
end $$;
create function test.fails(statement text, expected text) returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if position(expected in SQLERRM)>0 then return; end if;
    raise exception 'Error inesperado: %, esperado %',SQLERRM,expected;
  end;
  raise exception 'Debía fallar: %',statement;
end $$;
grant usage on schema test to anon,authenticated;
grant execute on all functions in schema test to anon,authenticated;
