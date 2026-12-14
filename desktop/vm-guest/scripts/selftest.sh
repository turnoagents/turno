#!/bin/sh
# #491 M2 — boot self-test, run by the app/M8 with `TURNO_SELFTEST=1` (or by hand).
# Checks: API health, Postgres, migrations, and that the Mac's own listener is unreachable.
set -eu
set -a
. /opt/turno-env 2>/dev/null || true
set +a
[ "${TURNO_SELFTEST:-0}" = "1" ] || exit 0

fail=0
say() { echo "selftest: $*" > /dev/console; }
IP=$(command -v ip || echo /usr/sbin/ip)
PSQL=/usr/lib/postgresql/17/bin/psql

health=0
waited=0
while [ "$waited" -lt 60 ]; do
  if curl -fsS --max-time 2 http://127.0.0.1:3001/health >/dev/null 2>&1; then
    health=1
    break
  fi
  waited=$((waited + 1))
  sleep 0.5
done
if [ "$health" = 1 ]; then
  say "health ok"
else
  say "health FAILED"
  fail=1
fi

if su postgres -c "$PSQL -U openbot -tAc 'select 1'" >/dev/null 2>&1; then
  say "postgres ok"
else
  say "postgres FAILED"
  fail=1
fi

if su postgres -c "$PSQL -U openbot -d openbot -tAc 'select count(*) from drizzle.__drizzle_migrations'" 2>/dev/null | grep -Eq '^[1-9][0-9]*$'; then
  say "migrations applied"
else
  say "migrations FAILED"
  fail=1
fi

TABLES=$(su postgres -c "$PSQL -U openbot -d openbot -tAc \"select count(*) from information_schema.tables where table_schema='public'\"" 2>/dev/null | tr -d '[:space:]')
case "$TABLES" in
  ''|*[!0-9]*) say "tables FAILED"; fail=1 ;;
  *) say "tables $TABLES" ;;
esac

GW=$($IP route 2>/dev/null | awk '/default/ {print $3; exit}')
if [ -n "${GW:-}" ] && curl -sS --max-time 3 "http://$GW:38991/" >/dev/null 2>&1; then
  say "Mac listener reachable at $GW FAILED"
  fail=1
else
  say "Mac listener unreachable at ${GW:-the gateway} (expected)"
fi

[ "$fail" = 0 ] && say "ok" || say "FAILED"
exit "$fail"
