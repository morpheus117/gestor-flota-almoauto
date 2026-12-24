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
sql -f tests/sql-v7-regression.sql
sql -f sql/upgrade-v7-fleet-admin.sql
sql -c "select test.ok((select count(*)=1 from private.history_purges),'reaplicar v7 conserva registro de purga')"
echo 'Regresiones PostgreSQL v7 completadas.'
