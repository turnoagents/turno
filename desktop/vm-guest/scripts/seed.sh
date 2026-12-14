#!/bin/sh
# #491 M3 — create the first real account only when the database has none. A restored Docker
# database (M5) already has people, so this never resets a password there.
set -eu
set -a
. /opt/turno-env
set +a
# The personal edition has one person and no sign-in: the server keeps that account itself.
[ "${OPENBOT_SINGLE_USER:-}" = "true" ] && exit 0
PSQL="/usr/lib/postgresql/17/bin/psql -h 127.0.0.1 -U openbot -d openbot -tA"
COUNT=$($PSQL -c 'select count(*) from users' | tr -d '[:space:]')
# A restored Docker account (restore.sh gave it the person's address) has no password yet: it gets
# the vault's, once. An account that already has a password is never touched.
ADMIN=$(printf '%s' "${OPENBOT_SEED_EMAILS:-}" | cut -d, -f1 | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
NO_PASSWORD=0
if [ -n "$ADMIN" ]; then
  NO_PASSWORD=$(printf '%s\n' \
    "select count(*) from users u where lower(u.email) = :'admin'" \
    " and not exists (select 1 from accounts a where a.user_id = u.id and a.provider_id = 'credential');" |
    $PSQL -v admin="$ADMIN" | tr -d '[:space:]')
fi
if [ "$COUNT" = "0" ] || [ "$NO_PASSWORD" != "0" ]; then
  cd /app/server
  exec s6-setuidgid apiuser /usr/local/bin/bun scripts/seed-user.ts
fi
