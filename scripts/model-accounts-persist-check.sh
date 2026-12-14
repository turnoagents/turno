#!/usr/bin/env bash
# Prove the model-account vault survives recreating the server container.
#
# It writes a marker into the vault on the volume, recreates the server with
# `docker compose up -d --force-recreate`, waits for it, and reads the marker back. It touches no
# real account: the marker is a dotfile beside them and is removed at the end.
#
# Usage, from the directory that has the compose file:
#   sudo bash scripts/model-accounts-persist-check.sh
#   sudo bash scripts/model-accounts-persist-check.sh --project turno --dir /opt/turno --service turno
set -euo pipefail

PROJECT=${COMPOSE_PROJECT_NAME:-turno}
DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SERVICE=server

while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT=${2:?--project needs a value}; shift 2 ;;
    --dir) DIR=${2:?--dir needs a value}; shift 2 ;;
    --service) SERVICE=${2:?--service needs a value}; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

compose() {
  docker compose -p "$PROJECT" --project-directory "$DIR" "$@"
}

MARKER=".persist-check-$$"
VAULT='${HERMES_MODEL_ACCOUNTS_HOME:-/opt/data/model-accounts}'
TOKEN="turno-persist-$(date +%s)-$$"

echo "turno-persist: writing the marker into the vault in $PROJECT/$SERVICE"
compose exec -T "$SERVICE" sh -c "mkdir -p \"$VAULT\" && printf '%s' '$TOKEN' > \"$VAULT/$MARKER\""

echo "turno-persist: recreating $SERVICE"
compose up -d --force-recreate "$SERVICE" >/dev/null

echo "turno-persist: waiting for $SERVICE"
for _ in $(seq 1 60); do
  if compose exec -T "$SERVICE" sh -c "test -f \"$VAULT/$MARKER\"" 2>/dev/null; then
    got=$(compose exec -T "$SERVICE" sh -c "cat \"$VAULT/$MARKER\"")
    if [ "$got" = "$TOKEN" ]; then
      compose exec -T "$SERVICE" sh -c "rm -f \"$VAULT/$MARKER\""
      echo "turno-persist: ok — the vault survived the recreate"
      exit 0
    fi
  fi
  sleep 2
done

echo "turno-persist: FAILED — the marker did not survive; the vault is not on a persistent volume" >&2
exit 1
