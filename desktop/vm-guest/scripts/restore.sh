#!/bin/sh
# #654 M5 — restore a Docker install into this machine, once.
#
# scripts/vm/migrate-docker-to-vm.sh on the Mac writes an ext4 disk labelled TURNO-MIGRATE with the
# Docker database (pg_dump -Fc) and the server's three folders, and leaves it beside the data disk;
# the app attaches it as one more virtio-blk device. This oneshot runs after Postgres and before the
# migrations, so the restored database is brought to this version's schema by the same migrate step
# as any other boot, and `seed` finds people and creates nobody.
#
# THE DOCKER INSTALL IS NEVER TOUCHED: this side only reads the disk. A failure stops the boot here
# (migrate depends on this service), the Mac keeps the Docker volumes as they were, and deleting
# vm-data.img and vm-migration.img on the Mac takes the person back to the start.
set -eu

say() { echo "restore: $*" > /dev/console; echo "restore: $*"; }

DEVICE=$(blkid -L TURNO-MIGRATE 2>/dev/null || true)
[ -n "$DEVICE" ] || exit 0

MARKER=/var/lib/postgresql/.turno-restored
MOUNT=/run/turno-migrate
mkdir -p "$MOUNT"
mount -t ext4 -o ro,noload "$DEVICE" "$MOUNT"
trap 'umount "$MOUNT" 2>/dev/null || true' EXIT

ID=$(cat "$MOUNT/ID" 2>/dev/null || true)
[ -n "$ID" ] || { say "the migration disk has no ID; refusing"; exit 1; }
if [ -f "$MARKER" ]; then
  # Already done on an earlier boot. The disk is left attached until the Mac removes it.
  say "already restored ($(cat "$MARKER")); nothing to do"
  exit 0
fi
for file in db.dump opt-data.tar workspace.tar profiles.tar; do
  [ -f "$MOUNT/$file" ] || { say "the migration disk lacks $file; refusing"; exit 1; }
done
if [ -f "$MOUNT/SHA256SUMS" ]; then
  (cd "$MOUNT" && sha256sum -c --quiet SHA256SUMS) || { say "a file on the migration disk does not match its checksum; refusing"; exit 1; }
fi

BIN=/usr/lib/postgresql/17/bin
PSQL="$BIN/psql -h 127.0.0.1 -U openbot -v ON_ERROR_STOP=1 -tA"
wait=0
until "$BIN/pg_isready" -q -h 127.0.0.1 -p 5432; do
  [ "$wait" -ge 120 ] && { say "Postgres did not accept connections in 60s"; exit 1; }
  wait=$((wait + 1))
  sleep 0.5
done

# NEVER OVER SOMEBODY'S DATA. A database that already has people is refused; one with a schema and
# nobody in it (a boot that migrated before the disk arrived) is recreated empty.
HAS_USERS=$($PSQL -d openbot -c "select to_regclass('public.users') is not null")
if [ "$HAS_USERS" = "t" ]; then
  PEOPLE=$($PSQL -d openbot -c "select count(*) from users")
  if [ "$PEOPLE" != "0" ]; then
    say "this machine already has $PEOPLE people; refusing to restore over them"
    exit 1
  fi
fi
$PSQL -d postgres -c "drop database if exists openbot" >/dev/null
$PSQL -d postgres -c "create database openbot" >/dev/null

say "restoring the database ($ID)"
"$BIN/pg_restore" --exit-on-error --single-transaction --no-owner --no-acl \
  -h 127.0.0.1 -U openbot -d openbot "$MOUNT/db.dump"

# THE PERSON KEEPS THEIR ACCOUNT. In the personal edition the machine's one person is the same
# dev@openbot.local the Docker install had, so there is nothing to change. In the team edition this
# machine signs in as the person's own address (the app's connected account), so the Docker account
# takes that address, keeping its id and with it every agent, chat and file, and `seed` then gives it
# the vault password. Only when no account has the address yet, so a person who already had one is
# never merged into another.
if [ -r /opt/turno-env ]; then
  set -a
  . /opt/turno-env
  set +a
fi
ADMIN=$(printf '%s' "${OPENBOT_SEED_EMAILS:-${INITIAL_ADMIN_EMAILS:-}}" | cut -d, -f1 | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
if [ -n "$ADMIN" ] && [ "${OPENBOT_SINGLE_USER:-}" != "true" ]; then
  ADOPTED=$(printf '%s\n' \
    "update users set email = :'admin', email_verified = true, updated_at = now()" \
    " where email = 'dev@openbot.local'" \
    "   and not exists (select 1 from users where lower(email) = :'admin')" \
    " returning id;" | $PSQL -q -d openbot -v admin="$ADMIN" | grep -c . || true)
  say "the Docker account took the person's address: $ADOPTED"
fi

# The folders keep their numeric owners: the Docker image and this one share apiuser (1002) and
# pwuser (1001).
for pair in opt-data:/opt/data workspace:/workspace profiles:/profiles; do
  name=${pair%%:*}
  target=${pair#*:}
  find "$target" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  tar --numeric-owner -xpf "$MOUNT/$name.tar" -C "$target"
done

# The counts the Mac compares with the Docker database's, one line per table.
$PSQL -d openbot -F ' ' -c "select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1" |
  while read -r table; do
    rows=$($PSQL -d openbot -c "select count(*) from public.\"$table\"")
    say "count $table $rows"
  done
printf '%s\n' "$ID" > "$MARKER"
sync
say "done ($ID)"
