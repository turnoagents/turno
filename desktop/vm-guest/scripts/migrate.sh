#!/bin/sh
# #491 M2 — the same migrations the Docker `migrate` service runs, once per boot.
set -eu

# s6 counts `postgres` as started when the process exists, not when it accepts connections.
wait=0
until /usr/lib/postgresql/17/bin/pg_isready -q -h 127.0.0.1 -p 5432; do
  [ "$wait" -ge 120 ] && { echo "migrate: Postgres did not accept connections in 60s" >&2; exit 1; }
  wait=$((wait + 1))
  sleep 0.5
done

set -a
. /opt/turno/image-env
. /opt/turno-env
set +a
cd /app
exec s6-setuidgid apiuser /usr/local/bin/bun server/scripts/migrate.ts
