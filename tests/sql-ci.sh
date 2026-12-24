#!/usr/bin/env bash
# PostgreSQL service dedicated to this test; refuses non-local destinations.
set -euo pipefail
export PGHOST="${PGHOST:-127.0.0.1}" PGPORT="${PGPORT:-5432}" PGDATABASE="${PGDATABASE:-almoauto_ci}" PGUSER="${PGUSER:-postgres}"
if [[ "$PGHOST" != 127.0.0.1 || "$PGDATABASE" != almoauto_ci || "$PGUSER" != postgres ]]; then
  echo 'Use exclusivamente una instancia PostgreSQL efímera local / almoauto_ci.' >&2
  exit 1
fi
cd "$(dirname "$0")/.."
sql(){ psql -X -v ON_ERROR_STOP=1 "$@"; }
sql -f tests/sql-bootstrap.sql
sql -f sql/schema.sql
sql -f sql/upgrade-v2-history.sql
sql -f sql/upgrade-v4-manual-start.sql
sql -f tests/sql-regression.sql
sql -f sql/upgrade-v4-manual-start.sql
sql <<'SQL'
select test.ok((select bookings=(select md5(string_agg(to_jsonb(b)::text,',' order by b.id)) from public.bookings b)
 and events=(select md5(string_agg(to_jsonb(e)::text,',' order by e.id)) from public.booking_events e) from test.before_upgrade),
'actualización desde v4 preserva reservas y eventos');
SQL

# Both clients independently race for the same future slot.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
compete(){
  sql <<'SQL'
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
select public.create_booking((select id from public.vehicles where plate='TEST-6'),'Concurrencia',date_trunc('day',now())+interval '2 days',date_trunc('day',now())+interval '2 days 1 hour');
SQL
}
compete >"$tmp/a" 2>&1 & a=$!
compete >"$tmp/b" 2>&1 & b=$!
sa=0; wait "$a" || sa=$?
sb=0; wait "$b" || sb=$?
if [[ $sa == 0 && $sb != 0 ]]; then grep -q 'CONFLICTO' "$tmp/b"
elif [[ $sb == 0 && $sa != 0 ]]; then grep -q 'CONFLICTO' "$tmp/a"
else cat "$tmp/a" "$tmp/b"; echo 'La concurrencia no produjo exactamente un ganador' >&2; exit 1
fi
sql -c "select test.ok((select count(*)=1 from public.bookings where seller='Concurrencia'),'concurrencia: una sola reserva confirmada')"
echo 'Regresiones PostgreSQL completadas.'

sql -f sql/upgrade-v7-fleet-admin.sql

# Concurrency in real independent sessions: prove locks are actually observed.
poll_wait(){
  local name="$1" kind="$2"
  for attempt in {1..20}; do
    if [[ "$(sql -qAt -c "select exists(select 1 from pg_stat_activity where application_name='$name' and wait_event_type='$kind')")" == t ]]; then return 0; fi
    sleep .2
  done
  echo "No se observó espera $kind en $name" >&2; return 1
}
# Simulate the initial import lock; create_vehicle must wait for that same lock.
PGAPPNAME=almoauto-init-lock sql -q <<'SQL' >"$tmp/init-lock" 2>&1 &
begin;
select pg_advisory_xact_lock(2026,6);
select pg_sleep(7);
commit;
SQL
initial=$!
poll_wait almoauto-init-lock Timeout
PGAPPNAME=almoauto-manual-add sql -q <<'SQL' >"$tmp/manual-add" 2>&1 &
set role authenticated;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
select public.create_vehicle('TEST-RACE','Ficticio');
SQL
addition=$!
poll_wait almoauto-manual-add Lock
wait "$initial"; wait "$addition"
sql -c "select test.ok((select count(*)=1 from public.vehicles where plate='TEST-RACE'),'alta manual serializada con importación')"

# Force an event above Number.MAX_SAFE_INTEGER in the synthetic database.
sql -c "select setval(pg_get_serial_sequence('public.booking_events','id'),9007199254740992,true)"
# Cancel an open reservation in another transaction after preparing a backup;
# purge must wait on the bookings lock and then fail stale, not delete new history.
sql -q <<'SQL'
set role authenticated;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
select public.create_booking((select id from public.vehicles where plate='TEST-RACE'),'Purge race',now()+interval '1 hour',now()+interval '2 hours');
SQL
IFS='|' read -r digest nbook nevent <<< "$(sql -qAt <<'SQL'
set role authenticated;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
with b as materialized(select public.prepare_closed_history_backup() backup)
select backup->>'digest',backup->>'booking_count',backup->>'event_count' from b;
SQL
)"
PGAPPNAME=almoauto-cancel-racer sql -q <<'SQL' >"$tmp/closed-racer" 2>&1 &
begin;
set role authenticated;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
select public.cancel_booking((select id from public.bookings where seller='Purge race'));
select pg_sleep(7);
commit;
SQL
cancel_racer=$!
poll_wait almoauto-cancel-racer Timeout
PGAPPNAME=almoauto-purge-racer sql -q -v digest="$digest" -v nbook="$nbook" -v nevent="$nevent" <<'SQL' >"$tmp/purge-racer" 2>&1 &
set role authenticated;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
select public.purge_closed_history(:'digest',:nbook,:nevent,'BORRAR HISTÓRICO');
SQL
purge_racer=$!
poll_wait almoauto-purge-racer Lock
wait "$cancel_racer"
if wait "$purge_racer"; then cat "$tmp/purge-racer"; echo 'Purga obsoleta no debió completarse'; exit 1; fi
grep -q 'cambió después del respaldo' "$tmp/purge-racer"
sql -c "select test.ok((select count(*)=1 from public.bookings where seller='Purge race' and status='cancelled'),'purga concurrente no borró cancelación nueva')"
echo 'Bloqueos concurrentes v7 verificados.'

sql -f tests/sql-v7-regression.sql
sql -f sql/upgrade-v7-fleet-admin.sql
sql -c "select test.ok((select count(*)=1 from private.history_purges),'reaplicar v7 conserva registro de purga')"
echo 'Regresiones PostgreSQL v7 completadas.'
