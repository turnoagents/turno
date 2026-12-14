#!/usr/bin/env bash
# Install or refresh the two host cron jobs the single container cannot run itself: the routines
# sweep and the attachment culler. Called by install-vps.sh on a fresh install and by
# vps-update.sh on every update, so a server that only gets updated keeps them too.
#
#   sudo scripts/vps-cron.sh [DIR]
#
# DIR is the compose project directory (/opt/turno by default). CRON_DIR and LOG_DIR exist so the
# kit's test can write into a temporary directory; a deployment leaves them alone.
set -euo pipefail

DIR=${1:-${TURNO_DIR:-/opt/turno}}
CRON_DIR=${CRON_DIR:-/etc/cron.d}
LOG_DIR=${LOG_DIR:-/var/log}

[ -d "$DIR" ] || {
  printf 'turno-cron: diretório não encontrado: %s\n' "$DIR" >&2
  exit 1
}

if ! command -v crontab >/dev/null 2>&1; then
  printf 'turno-cron: instalando o cron\n'
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y >/dev/null
  apt-get install -y cron
fi

mkdir -p "$CRON_DIR" "$LOG_DIR"
cat > "$CRON_DIR/turno" <<EOF
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
*/15 * * * * root cd "$DIR" && docker compose -p turno --project-directory "$DIR" exec -T turno sh -c 'cd /app/server && export DATABASE_URL="\$(cat /run/s6/container_environment/DATABASE_URL)" && export WORKER_SHARED_SECRET="\$(cat /run/s6/container_environment/WORKER_SHARED_SECRET)" && SERVER_INTERNAL_URL=http://127.0.0.1:3001 bun scripts/fire-routines.ts' >> "$LOG_DIR/turno-routines.log" 2>&1
17 * * * * root cd "$DIR" && docker compose -p turno --project-directory "$DIR" exec -T turno sh -c 'cd /app/server && export DATABASE_URL="\$(cat /run/s6/container_environment/DATABASE_URL)" && bun scripts/cull-staged-attachments.ts 24' >> "$LOG_DIR/turno-attachments.log" 2>&1
EOF
chmod 0644 "$CRON_DIR/turno"
touch "$LOG_DIR/turno-routines.log" "$LOG_DIR/turno-attachments.log"
if [ "$(ps -p 1 -o comm= 2>/dev/null || true)" = "systemd" ]; then
  systemctl enable --now cron >/dev/null 2>&1 || true
else
  pgrep -x cron >/dev/null 2>&1 || cron
fi
