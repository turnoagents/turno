#!/bin/sh
# #491 M2 — first boot of the data disk: create the PG17 cluster if data/ has no PG_VERSION.
# On later boots the cluster exists, but the openbot database may not (the first initdb can be
# interrupted); this always starts the server, ensures the database and stops it again so the
# longrun postgres starts clean. Loopback trust auth is enough here: the database never leaves
# 127.0.0.1.
set -eu

DATA=/var/lib/postgresql/data
BIN=/usr/lib/postgresql/17/bin

# /run is a fresh tmpfs on every boot; Postgres needs its socket directory before pg_ctl starts,
# not only on the first initdb.
mkdir -p /run/postgresql
chown postgres:postgres /run/postgresql

# #491 M3 — the environment is taken from the app through the vsock before this service. It holds
# the identity, the model, the generated keys and the worker secret; none of it is generated here.
# A missing file is a boot failure, never the bench's single-user fallback. The clock agent writes it
# and the marker when the host sends the ENV command; wait for that before Postgres.
waited=0
while [ ! -f /run/turno-env.ready ]; do
  [ "$waited" -ge 180 ] && {
    echo "postgres-init: the app did not write the environment" >&2
    exit 1
  }
  waited=$((waited + 1))
  sleep 0.5
done
if [ -f /run/turno-selftest ]; then
  printf "TURNO_SELFTEST='1'\n" >> /opt/turno-env
fi
set -a
. /opt/turno-env
set +a
: "${KEY_ENCRYPTION_KEY:?postgres-init: the app did not write KEY_ENCRYPTION_KEY}"
: "${WORKER_SHARED_SECRET:?postgres-init: the app did not write WORKER_SHARED_SECRET}"

if [ ! -s "$DATA/PG_VERSION" ]; then
  mkdir -p "$DATA" /run/postgresql
  chown postgres:postgres "$DATA" /var/lib/postgresql /run/postgresql
  if [ -n "$(ls -A "$DATA" 2>/dev/null)" ]; then
    echo "postgres-init: $DATA holds files but no cluster; refusing to initdb" >&2
    exit 1
  fi
  s6-setuidgid postgres "$BIN/initdb" -D "$DATA" -A trust -U openbot >/dev/null
fi

# A kill -9 or a power-off leaves the previous VM's postmaster.pid behind. This oneshot runs
# before the postgres service, so no Postgres of this boot can own it; the pid may even name an
# unrelated process in the fresh guest. Remove it and let Postgres recover its own data.
rm -f "$DATA/postmaster.pid"
s6-setuidgid postgres "$BIN/pg_ctl" -D "$DATA" -o "-c listen_addresses=127.0.0.1" -w start >/dev/null
if ! s6-setuidgid postgres "$BIN/psql" -U openbot -d postgres -tAc \
    "select 1 from pg_database where datname='openbot'" | grep -q 1; then
  s6-setuidgid postgres "$BIN/createdb" -U openbot openbot
fi
s6-setuidgid postgres "$BIN/pg_ctl" -D "$DATA" -m fast -w stop >/dev/null
