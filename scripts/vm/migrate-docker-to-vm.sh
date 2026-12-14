#!/usr/bin/env bash
# #654 M5 — move a Turno install from Docker to the Turno machine, by copy.
#
#   migrate-docker-to-vm.sh prepare --assets DIR   copy the Docker data out, write the migration disk
#   migrate-docker-to-vm.sh verify                 after Turno opened on the machine: compare counts
#   migrate-docker-to-vm.sh finish                 after verify passed: remove the migration disk
#   migrate-docker-to-vm.sh rollback               drop the machine's disks and start Docker again
#
# COPY, NEVER MOVE. Nothing here deletes or writes a Docker volume. `prepare` stops the server and
# the worker so the copy is consistent, dumps the database through the running Postgres container,
# and archives the server's three folders with `docker cp` (owners kept). The Docker install stays
# as it was until the person decides to remove it, and `rollback` puts it back in service.
#
# Environment: TURNO_DESKTOP_ROOT (default ~/Turno), TURNO_COMPOSE_PROJECT (default turno-desktop),
# TURNO_VM_ASSETS_DIR (the app's override of ~/Library/Application Support/Turno/vm, for a rehearsal
# that must not touch the person's Mac), MKE2FS (default Homebrew e2fsprogs).
set -euo pipefail

ROOT=${TURNO_DESKTOP_ROOT:-$HOME/Turno}
PROJECT=${TURNO_COMPOSE_PROJECT:-turno-desktop}
MKE2FS=${MKE2FS:-/opt/homebrew/opt/e2fsprogs/sbin/mke2fs}
VM_BASE="${TURNO_VM_ASSETS_DIR:-$HOME/Library/Application Support/Turno/vm}/local"
STATE="$ROOT/vm-migration"
DISK="$ROOT/vm-migration.img"
POSTGRES="$PROJECT-postgres-1"
SERVER="$PROJECT-server-1"
WORKER="$PROJECT-worker-1"
ASSETS=(vfkit kernel.raw initrd-vsock.img rootfs.img)

say() { printf '%s\n' "$*"; }
die() { printf 'migrate: %s\n' "$*" >&2; exit 1; }

# A rehearsal against a copy (TURNO_MIGRATE_REHEARSAL=1) does not wait for the person's own app.
turno_running() {
  [ -n "${TURNO_MIGRATE_REHEARSAL:-}" ] && return 1
  pgrep -f "/Turno.app/Contents/MacOS/Turno" >/dev/null 2>&1
}

counts_from_docker() {
  docker exec "$POSTGRES" psql -U openbot -d openbot -tA -F ' ' -c "
    select table_name from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE' order by 1" |
    while read -r table; do
      [ -n "$table" ] || continue
      rows=$(docker exec "$POSTGRES" psql -U openbot -d openbot -tA -c "select count(*) from public.\"$table\"")
      printf '%s %s\n' "$table" "$rows"
    done
}

prepare() {
  local assets=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --assets) assets=$2; shift 2 ;;
      *) die "unknown option $1" ;;
    esac
  done
  [ -n "$assets" ] || die "say where the machine's files are: prepare --assets DIR"
  for file in "${ASSETS[@]}"; do
    [ -s "$assets/$file" ] || die "$assets/$file is missing or empty"
  done
  [ -x "$MKE2FS" ] || die "mke2fs not found at $MKE2FS (brew install e2fsprogs)"
  turno_running && die "close Turno first (Turno > Quit), so it does not restart the containers"
  docker inspect "$POSTGRES" >/dev/null 2>&1 || die "no container $POSTGRES: is this the Docker install?"
  [ "$(docker inspect -f '{{.State.Running}}' "$POSTGRES")" = true ] || docker start "$POSTGRES" >/dev/null
  [ -e "$ROOT/vm-data.img" ] && die "$ROOT/vm-data.img already exists: this install already has a machine. Run rollback first if it should be replaced."
  [ -e "$DISK" ] && die "$DISK already exists: run finish or rollback first"

  local need_kb free_kb
  need_kb=$(( $(du -sk "$assets" | cut -f1) + 2 * 1024 * 1024 ))
  free_kb=$(df -k "$ROOT" | awk 'NR==2 {print $4}')
  [ "$free_kb" -gt "$need_kb" ] || die "not enough free space: need $((need_kb / 1024)) MB, have $((free_kb / 1024)) MB"

  say "1/5 stopping the Docker server and worker (the database stays up for the copy)"
  docker stop "$SERVER" "$WORKER" >/dev/null 2>&1 || true

  rm -rf "$STATE"
  mkdir -p "$STATE/disk"
  chmod 700 "$STATE"

  say "2/5 dumping the database"
  counts_from_docker > "$STATE/counts-docker.txt"
  docker exec "$POSTGRES" pg_dump -U openbot -d openbot -Fc > "$STATE/disk/db.dump"
  [ -s "$STATE/disk/db.dump" ] || die "the dump is empty"

  say "3/5 archiving /opt/data, /workspace and /profiles"
  docker cp "$SERVER:/opt/data/." - > "$STATE/disk/opt-data.tar"
  docker cp "$SERVER:/workspace/." - > "$STATE/disk/workspace.tar"
  docker cp "$SERVER:/profiles/." - > "$STATE/disk/profiles.tar"

  local id
  id="docker-$(date -u +%Y%m%dT%H%M%SZ)"
  printf '%s\n' "$id" > "$STATE/disk/ID"
  (cd "$STATE/disk" && shasum -a 256 db.dump opt-data.tar workspace.tar profiles.tar > SHA256SUMS)

  say "4/5 writing the migration disk"
  local size_mb
  size_mb=$(( $(du -sk "$STATE/disk" | cut -f1) / 1024 * 2 + 64 ))
  # The whole database is in it: the owner's alone, from the first byte.
  rm -f "$DISK"; (umask 077; : > "$DISK")
  "$MKE2FS" -q -t ext4 -L TURNO-MIGRATE -d "$STATE/disk" -F "$DISK" "${size_mb}M"
  rm -rf "$STATE/disk"
  printf '%s\n' "$id" > "$STATE/ID"

  say "5/5 placing the machine's files in $VM_BASE"
  mkdir -p "$VM_BASE"
  for file in "${ASSETS[@]}"; do
    cp -c "$assets/$file" "$VM_BASE/$file" 2>/dev/null || cp "$assets/$file" "$VM_BASE/$file"
  done
  chmod +x "$VM_BASE/vfkit"
  # A fresh console log, so verify reads only this restore.
  rm -f "$VM_BASE/guest-console.log"

  say ""
  say "Ready ($id). Docker is stopped, not removed."
  say "Next: open Turno. It starts on the machine and restores this copy once."
  say "Then run: $0 verify"
}

verify() {
  [ -f "$STATE/counts-docker.txt" ] || die "nothing prepared: run prepare first"
  local log="$VM_BASE/guest-console.log" id
  id=$(cat "$STATE/ID")
  [ -f "$log" ] || die "no console log at $log: did Turno start on the machine?"
  grep -q "restore: done ($id)" "$log" || {
    grep "restore:" "$log" | tail -5 >&2 || true
    die "the machine has not finished restoring $id"
  }
  sed -n 's/^.*restore: count \([^ ]*\) \([0-9]*\).*$/\1 \2/p' "$log" | sort -u > "$STATE/counts-vm.txt"
  sort "$STATE/counts-docker.txt" > "$STATE/counts-docker.sorted"
  if diff -u "$STATE/counts-docker.sorted" "$STATE/counts-vm.txt" > "$STATE/counts.diff"; then
    say "Every table has the same number of rows ($(wc -l < "$STATE/counts-vm.txt" | tr -d ' ') tables)."
    say "Open Turno and check: your agents, a long conversation, and an answer to a new message."
    say "Then run: $0 finish"
  else
    cat "$STATE/counts.diff" >&2
    die "the counts differ (above). Nothing was removed; run rollback to go back to Docker."
  fi
}

finish() {
  [ -f "$STATE/counts-vm.txt" ] || die "run verify first"
  turno_running && die "close Turno first, so the migration disk is not in use"
  rm -f "$DISK"
  say "The migration disk is removed. The Docker volumes are still there; remove them only when you no longer want to go back."
}

rollback() {
  turno_running && die "close Turno first"
  rm -f "$DISK" "$ROOT/vm-data.img" "$ROOT/vm-data.img.format"
  rm -rf "$STATE"
  docker start "$POSTGRES" "$SERVER" "$WORKER" >/dev/null 2>&1 || true
  # The app opens on the machine while its files are in VM_BASE; set aside, Turno opens on Docker.
  if [ -d "$VM_BASE" ]; then
    rm -rf "$VM_BASE.set-aside"
    mv "$VM_BASE" "$VM_BASE.set-aside"
  fi
  say "The machine's disks are removed and the Docker containers are started; Turno opens on Docker."
  say "The machine's files are set aside in $VM_BASE.set-aside (delete them to free the space)."
}

command=${1:-}
[ $# -gt 0 ] && shift
case "$command" in
  prepare) prepare "$@" ;;
  verify) verify ;;
  finish) finish ;;
  rollback) rollback ;;
  *) sed -n '2,8p' "$0"; exit 2 ;;
esac
