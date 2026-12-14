#!/usr/bin/env bash
# Backup of a Turno VPS: a consistent pg_dump of the embedded database plus the persistent volumes.
#
#   sudo /opt/turno/vps-backup.sh
#   sudo TURNO_BACKUP_DAYS=30 /opt/turno/vps-backup.sh
#
# Files go to /opt/turno/backups (0600) and older ones are removed after TURNO_BACKUP_DAYS
# (default 14). Nothing here prints a secret: the database password is read inside the container.
#
# The dump is the database; the volumes are the Bots' files and browser profiles and Caddy's
# certificates. Restore steps are in docs/vps.md.
set -euo pipefail

DIR=${TURNO_DIR:-/opt/turno}
DAYS=${TURNO_BACKUP_DAYS:-14}
DEST=${TURNO_BACKUP_DIR:-$DIR/backups}
COMPOSE=(docker compose --project-directory "$DIR" -p turno)

say() { printf 'turno-backup: %s\n' "$*"; }
fail() { printf 'turno-backup: %s\n' "$*" >&2; exit 1; }

[ -f "$DIR/.env" ] || fail "não encontrei $DIR/.env; rode o instalador primeiro"
set -a
# shellcheck disable=SC1090
. "$DIR/.env"
set +a
: "${TURNO_IMAGE:?TURNO_IMAGE ausente em $DIR/.env}"

container=$("${COMPOSE[@]}" ps -q turno 2>/dev/null || true)
[ -n "$container" ] || fail "o contêiner turno não está rodando"
status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container")
[ "$status" = "healthy" ] || fail "o contêiner turno não está saudável (estado: $status)"

umask 077
mkdir -p "$DEST"
chmod 700 "$DEST"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FILES=()

# 1. The database, through the process beside it. DATABASE_URL is s6's runtime value, which carries
# the generated password; pg_dump runs as postgres and never writes the password to a log or argv.
dump="$DEST/postgres-$STAMP.dump"
say "pg_dump -> $dump"
"${COMPOSE[@]}" exec -T turno sh -c '
  set -eu
  PATH=/command:$PATH
  export PATH
  PGPASSWORD=$(cat /var/lib/postgresql/pgpassword)
  export PGPASSWORD
  exec s6-setuidgid postgres /usr/lib/postgresql/16/bin/pg_dump \
    -h 127.0.0.1 -U openbot -d openbot --format=custom --no-owner --no-privileges
' > "$dump"
[ -s "$dump" ] || fail "o pg_dump saiu vazio"
FILES+=("$dump")

# 2. The volumes that are not the database. A small container of the same image reads them, so the
# backup does not depend on the Docker root directory's layout.
# Extra arguments are tar options for that volume only; they come before the path to archive.
backup_volume() {
  local volume=$1 name=$2 file="$DEST/$2-$STAMP.tar.gz"
  shift 2
  if ! docker volume inspect "$volume" >/dev/null 2>&1; then
    say "volume $volume não existe; pulando $name"
    return
  fi
  say "volume $volume -> $file"
  docker run --rm --entrypoint sh \
    -v "$volume":/data:ro \
    -v "$DEST":/backup \
    "$TURNO_IMAGE" -c 'file=$1; shift; exec tar czf "$file" -C /data "$@" .' \
    sh "/backup/$name-$STAMP.tar.gz" "$@"
  # The helper container writes with its own umask; the directory is 700, but the file itself
  # should not be world-readable either.
  chmod 600 "$file"
  FILES+=("$file")
}

backup_volume turno_turno-workspace turno-workspace
backup_volume turno_turno-profiles turno-profiles
# The beta installers (and the update manifest beside them) live in Caddy's volume and were 99% of
# this file. They are published again with scripts/publish-desktop-beta.sh, so only the
# certificates are kept (#496).
backup_volume turno_caddy-data caddy-data --exclude=./turno-beta
backup_volume turno_caddy-config caddy-config

# 3. Checksums, then retention. A partial backup is removed if any step above failed because of
# `set -e`; the trap makes that explicit for the temp state.
cd "$DEST"
sha256sum "${FILES[@]##*/}" > "SHA256SUMS-$STAMP"
say "checksums -> $DEST/SHA256SUMS-$STAMP"

removed=0
while IFS= read -r old; do
  rm -f -- "$old"
  removed=$((removed + 1))
done < <(find "$DEST" -maxdepth 1 -type f -mtime +"$DAYS" \
  \( -name 'postgres-*.dump' -o -name 'turno-*.tar.gz' -o -name 'caddy-*.tar.gz' -o -name 'SHA256SUMS-*' \))
[ "$removed" -eq 0 ] || say "retenção: $removed arquivo(s) com mais de $DAYS dias removido(s)"

# Retention by SET, not by file age (#385): the age rule above takes all five files of a set or
# none, and it was written for a cron that writes less than this one does. The helper keeps the
# newest N, the first of each day and week, and today; it never removes the last set standing.
# Absent (an older install), the age rule alone still applies.
RETENTION="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/vps-backup-retention.sh"
if [ -x "$RETENTION" ]; then
  # Deleting backups is the owner's call: it only applies with TURNO_BACKUP_RETENTION_APPLY=1;
  # otherwise the helper reports what it would remove.
  if [ "${TURNO_BACKUP_RETENTION_APPLY:-0}" = "1" ]; then
    TURNO_BACKUP_DIR="$DEST" "$RETENTION" --apply || say "aviso: a retenção por conjunto falhou"
  else
    TURNO_BACKUP_DIR="$DEST" "$RETENTION" || say "aviso: a simulação da retenção falhou"
  fi
else
  say "aviso: não encontrei vps-backup-retention.sh; só a retenção por idade foi aplicada"
fi

say "pronto: $DEST (retenção: $DAYS dias, $(find "$DEST" -maxdepth 1 -name 'postgres-*.dump' | wc -l) conjunto(s))"
