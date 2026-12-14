#!/usr/bin/env bash
# Update a Turno VPS to a new image, with a backup first and rollback if the new one does not get
# healthy.
#
#   sudo /opt/turno/vps-update.sh                 # pulls TURNO_IMAGE, migrates on start, restarts
#   sudo /opt/turno/vps-update.sh --local         # uses the local image (docker load), no pull
#   sudo /opt/turno/vps-update.sh --no-backup     # skips the pre-update backup
#
# Migrations run inside the image at start (s6 migrate), before the API. If the new container does
# not become healthy, the script recreates the previous image, which is kept by Docker, and waits
# for health again. A destructive migration is not undone by this: the backup is the answer, which
# is why it runs first by default.
set -euo pipefail

DIR=${TURNO_DIR:-/opt/turno}
COMPOSE=(docker compose --project-directory "$DIR" -p turno)
LOCAL=false
BACKUP=true

say() { printf 'turno-update: %s\n' "$*"; }
fail() { printf 'turno-update: %s\n' "$*" >&2; exit 1; }

for arg in "$@"; do
  case "$arg" in
    --local) LOCAL=true ;;
    --no-backup) BACKUP=false ;;
    -h|--help)
      sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) fail "opção desconhecida: $arg" ;;
  esac
done

[ -f "$DIR/.env" ] || fail "não encontrei $DIR/.env; rode o instalador primeiro"
set -a
# shellcheck disable=SC1090,SC1091
. "$DIR/.env"
set +a
: "${TURNO_IMAGE:?TURNO_IMAGE ausente em $DIR/.env}"

# The image build is scripts/vps-build-image.sh, which refuses below 18 GiB. This guard covers the
# other half of the same failure: the pull/unpack/update, which needs the new image and the rollback
# image at the same time. It runs before the backup and before any Docker mutation, so a full disk
# cannot take the backup or the old container down with it.
MIN_DISK_KIB=${TURNO_UPDATE_MIN_DISK_KIB:-$((10 * 1024 * 1024))}
disk_before=$(df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 {print $4}' || true)
[ -n "${disk_before:-}" ] || disk_before=$(df -Pk / | awk 'NR==2 {print $4}')
[ -n "${disk_before:-}" ] || fail "não consegui ler o espaço livre do disco"
say "disco antes do update: $((disk_before / 1024)) MiB livres (mínimo $((MIN_DISK_KIB / 1024)) MiB)"
if [ "$disk_before" -lt "$MIN_DISK_KIB" ]; then
  fail "disco insuficiente para o update: $((disk_before / 1024)) MiB livres; o mínimo é $((MIN_DISK_KIB / 1024)) MiB. Libere o cache do builder com 'docker builder prune -af' e imagens antigas sem uso com 'docker image prune -f'; não apague os volumes de dados nem os backups. Rode o update de novo."
fi

container=$("${COMPOSE[@]}" ps -q turno 2>/dev/null || true)
[ -n "$container" ] || fail "o contêiner turno não está rodando"

# The cron jobs are host-side and independent of the image. Refresh them on every update: a server
# that only updates used to keep whatever the install left, which for an older install is nothing.
# The helper is installed beside this script; when the update is run from the repository, its
# sibling is the same file.
CRON_HELPER="$DIR/vps-cron.sh"
if [ ! -x "$CRON_HELPER" ]; then
  CRON_HELPER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/vps-cron.sh"
fi
[ -x "$CRON_HELPER" ] || fail "não encontrei vps-cron.sh; ele deve acompanhar o vps-update.sh"
say "atualizando o cron do host"
"$CRON_HELPER" "$DIR"

PREVIOUS_REF=$(docker inspect -f '{{.Config.Image}}' "$container")
PREVIOUS_ID=$(docker inspect -f '{{.Image}}' "$container")
PREVIOUS_TAG=turno:previous
if docker tag "$PREVIOUS_ID" "$PREVIOUS_TAG" 2>/dev/null; then
  say "imagem em uso: $PREVIOUS_REF (guardada como $PREVIOUS_TAG)"
elif docker image inspect "$PREVIOUS_TAG" >/dev/null 2>&1; then
  say "imagem em uso: $PREVIOUS_REF (rollback em $PREVIOUS_TAG)"
else
  # The build replaced the tag and pruned the old layers; the backup is the only rollback. Do not
  # fail before the update: the new image is the thing being tested, and the data is already safe.
  say "a imagem anterior não está no store; o backup é o rollback"
  PREVIOUS_TAG=""
fi

if [ "$BACKUP" = true ]; then
  say "backup antes da atualização"
  "$DIR/vps-backup.sh"
fi

if [ "$LOCAL" = false ]; then
  say "baixando $TURNO_IMAGE"
  "${COMPOSE[@]}" pull turno || fail "não consegui baixar $TURNO_IMAGE; use --local para uma imagem carregada"
else
  say "--local: usando a imagem já carregada"
fi

wait_healthy() {
  local id state
  for _ in $(seq 1 90); do
    id=$("${COMPOSE[@]}" ps -q turno 2>/dev/null || true)
    if [ -n "$id" ]; then
      state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)
      [ "$state" = "healthy" ] && return 0
      if [ "$state" = "exited" ] || [ "$state" = "dead" ]; then return 1; fi
    fi
    sleep 2
  done
  return 1
}

# The update's own debris, and only that. The builder cache and the old turno tags are disposable;
# `turno:previous` is the rollback, `turno:local` is the running image, and volumes/backups are data
# we never touch here. No `docker system prune`: it reaches containers and networks that are not
# ours to remove.
cleanup_after_update() {
  say "liberando cache do builder e imagens antigas sem uso (mantendo turno:local, turno:previous e turno:base)"
  docker builder prune -af >/dev/null 2>&1 ||
    say "aviso: não consegui limpar o cache do builder"
  docker image prune -f >/dev/null 2>&1 ||
    say "aviso: não consegui limpar imagens sem tag"
  docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null |
    while IFS= read -r tag; do
      case "$tag" in
        # THE STABLE BASE IS NOT DEBRIS (#385). It is what the next fast deploy starts from; removed
        # here, every second deploy would pay for a full flatten again.
        turno:local | turno:previous | turno:base | '<none>:<none>') continue ;;
        turno:*) docker rmi "$tag" >/dev/null 2>&1 ||
          say "aviso: não consegui remover $tag" ;;
      esac
    done || true
  local disk_after
  disk_after=$(df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 {print $4}' || true)
  [ -n "${disk_after:-}" ] || disk_after=$(df -Pk / | awk 'NR==2 {print $4}')
  [ -n "${disk_after:-}" ] || disk_after=0
  say "disco após a limpeza: $((disk_after / 1024)) MiB livres"
}

say "subindo a imagem nova (as migrações rodam antes da API)"
# An `up` that cannot even create the container (missing image, bad reference) is a failed update
# like any other, and must reach the rollback below instead of exiting on `set -e`.
if "${COMPOSE[@]}" up -d turno && wait_healthy; then
  say "atualização concluída; saúde ok"
  cleanup_after_update
  exit 0
fi

"${COMPOSE[@]}" logs --tail=80 turno >&2 || true
if [ -z "$PREVIOUS_TAG" ]; then
  say "a imagem nova não ficou saudável e não há imagem anterior para rollback"
  say "restaure o backup em $DIR/backups ou reconstrua a imagem antiga do código-fonte"
  exit 1
fi

say "a imagem nova não ficou saudável; voltando para $PREVIOUS_REF"
TURNO_IMAGE="$PREVIOUS_TAG" "${COMPOSE[@]}" up -d --no-deps turno
if wait_healthy; then
  say "rollback concluído; a instância está na imagem anterior"
  say "a imagem nova continua em $TURNO_IMAGE para inspeção; o .env não foi alterado"
  exit 1
fi

say "o rollback também não ficou saudável; intervenção necessária"
say "veja: docker compose -p turno --project-directory $DIR logs --tail=120 turno"
exit 1
