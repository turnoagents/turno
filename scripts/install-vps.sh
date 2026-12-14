#!/usr/bin/env bash
# Turno on a fresh Ubuntu 22.04/24.04 VPS, in one command.
#
#   sudo bash scripts/install-vps.sh
#   sudo bash scripts/install-vps.sh --no-domain --http-port 8080   # local test, no TLS
#
# It installs Docker when absent, asks for the domain and the first administrator's address,
# generates the deployment secrets into /opt/turno/.env (0600, never printed), starts Caddy with
# automatic HTTPS in front of the one Turno container, and creates the first administrator.
#
# IDEMPOTENT. Running it again keeps the existing .env secrets, the administrator's password file
# and the volumes; it only rewrites the configuration and recreates what changed. A domain or
# address passed on the command line replaces the stored one.
#
# The image is not published by this repository. Build it with `docker build -t turno:local .`,
# move it with `docker save`, or name a registry reference you control with --image.
set -euo pipefail

DIR=${TURNO_DIR:-/opt/turno}
REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=scripts/vps-address.sh
. "$REPO_ROOT/scripts/vps-address.sh"
ARG_MODE=""
ARG_DOMAIN=""
ARG_ALT_DOMAIN=""
ARG_EMAIL=""
ARG_PUBLIC_URL=""
ARG_HTTP_PORT=""
ARG_HTTPS_PORT=""
ARG_IMAGE=""
ARG_IMAGE_TAR=""
MODE=""
DOMAIN=""
EMAIL=""
HTTP_PORT=""
HTTPS_PORT=""
IMAGE=""

STARTED_AT=$(date +%s)

usage() {
  cat <<'EOF'
Uso: sudo bash scripts/install-vps.sh [opções]

  --domain <domínio>     Domínio público (ex.: turno.suaempresa.com). Sem ele, o instalador pergunta.
  --alt-domain <domínio> Nome antigo que continua servindo o mesmo app (ex.: o IP.sslip.io da troca).
  --email <e-mail>       E-mail do primeiro administrador. Sem ele, o instalador pergunta.
  --no-domain            Só HTTP, sem TLS; o endereço público é detectado (ou use --public-url).
  --public-url <url>     Endereço pelo qual as pessoas chegam (ex.: http://203.0.113.10:8080).
                         Sem ele, --no-domain detecta o IP público e o domínio usa https://<domínio>.
  --http-port <porta>    Porta HTTP publicada no host (padrão: 80; em --no-domain, 8080 se 80 ocupada).
  --https-port <porta>   Porta HTTPS publicada no host (padrão: 443).
  --image <referência>   Imagem Turno (padrão: turno:local, ou o que já estiver em .env).
  --image-tar <arquivo>  Carrega a imagem do tar (.tar ou .tar.gz) quando ela não estiver local.
  --dir <diretório>      Onde ficam .env, Caddyfile, compose e backups (padrão: /opt/turno).
  -h, --help             Mostra esta ajuda.

O instalador nunca imprime BETTER_AUTH_SECRET nem KEY_ENCRYPTION_KEY. A senha inicial do
administrador fica em <dir>/admin-password (0600); leia com `sudo cat`.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) ARG_DOMAIN=${2:?--domain precisa de um valor}; shift 2 ;;
    --alt-domain) ARG_ALT_DOMAIN=${2:?--alt-domain precisa de um valor}; shift 2 ;;
    --email) ARG_EMAIL=${2:?--email precisa de um valor}; shift 2 ;;
    --no-domain) ARG_MODE=http; shift ;;
    --public-url) ARG_PUBLIC_URL=${2:?--public-url precisa de um valor}; shift 2 ;;
    --http-port) ARG_HTTP_PORT=${2:?--http-port precisa de um valor}; shift 2 ;;
    --https-port) ARG_HTTPS_PORT=${2:?--https-port precisa de um valor}; shift 2 ;;
    --image) ARG_IMAGE=${2:?--image precisa de um valor}; shift 2 ;;
    --image-tar) ARG_IMAGE_TAR=${2:?--image-tar precisa de um valor}; shift 2 ;;
    --dir) DIR=${2:?--dir precisa de um valor}; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Opção desconhecida: $1" >&2; usage >&2; exit 2 ;;
  esac
done

say() { printf 'turno: %s\n' "$*"; }
fail() { printf 'turno: %s\n' "$*" >&2; exit 1; }

# Root is needed for apt, /opt/turno and Docker. Re-exec once instead of failing halfway.
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || fail "rode como root: sudo bash $0"
  exec sudo -E bash "$0" "$@"
fi

[ -f /etc/os-release ] || fail "este instalador espera Ubuntu 22.04 ou 24.04"
# shellcheck disable=SC1091
. /etc/os-release
case "${ID:-}:${VERSION_ID:-}" in
  ubuntu:22.04|ubuntu:24.04) ;;
  *) fail "sistema ${PRETTY_NAME:-desconhecido}; use Ubuntu 22.04 ou 24.04" ;;
esac

# Existing settings are the defaults for a re-run. Sourcing our own 0600 file is safe: the values
# are single-line KEY=value pairs and none of them is ever echoed.
if [ -f "$DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1090,SC1091
  . "$DIR/.env"
  set +a
fi
# Command-line values win over the stored file; the file wins over the defaults. Passing a domain
# to an instance stored as --no-domain is a request to switch back to HTTPS.
if [ -n "$ARG_MODE" ]; then
  MODE=$ARG_MODE
elif [ -n "$ARG_DOMAIN" ]; then
  MODE=domain
else
  MODE=${TURNO_MODE:-domain}
fi
DOMAIN=${ARG_DOMAIN:-${TURNO_DOMAIN:-}}
ALT_DOMAIN=${ARG_ALT_DOMAIN:-${TURNO_ALT_DOMAIN:-}}
# An alternative name only exists while the deployment is served over TLS.
[ "$MODE" = "domain" ] || ALT_DOMAIN=""
EMAIL=${ARG_EMAIL:-${INITIAL_ADMIN_EMAILS:-}}
HTTP_PORT=${ARG_HTTP_PORT:-${HTTP_PORT:-80}}
HTTPS_PORT=${ARG_HTTPS_PORT:-${HTTPS_PORT:-443}}
IMAGE=${ARG_IMAGE:-${TURNO_IMAGE:-turno:local}}
[ "$MODE" = "http" ] || MODE=domain
if [ "$MODE" = "http" ] && [ "$HTTP_PORT" = "80" ]; then
  # The usual local test: 80 may be taken and the address should not need root-bound ports.
  HTTP_PORT=8080
fi

prompt_if_needed() {
  if [ "$MODE" = "domain" ] && [ -z "$DOMAIN" ]; then
    [ -t 0 ] || fail "sem terminal para perguntar o domínio; passe --domain"
    read -r -p "Domínio público (ex.: turno.suaempresa.com): " DOMAIN
  fi
  if [ -z "$EMAIL" ]; then
    [ -t 0 ] || fail "sem terminal para perguntar o e-mail; passe --email"
    read -r -p "E-mail do primeiro administrador: " EMAIL
  fi
}
prompt_if_needed

if [ "$MODE" = "domain" ]; then
  [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]] \
    || fail "domínio inválido: $DOMAIN"
  if [ -n "$ALT_DOMAIN" ]; then
    [[ "$ALT_DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]] \
      || fail "domínio alternativo inválido: $ALT_DOMAIN"
  fi
fi
[[ "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] \
  || fail "e-mail inválido: $EMAIL"
[[ "$HTTP_PORT" =~ ^[0-9]+$ ]] && [ "$HTTP_PORT" -ge 1 ] && [ "$HTTP_PORT" -le 65535 ] \
  || fail "porta HTTP inválida: $HTTP_PORT"
[[ "$HTTPS_PORT" =~ ^[0-9]+$ ]] && [ "$HTTPS_PORT" -ge 1 ] && [ "$HTTPS_PORT" -le 65535 ] \
  || fail "porta HTTPS inválida: $HTTPS_PORT"

resolve_address

say "modo: $MODE; endereço: $ADDRESS; imagem: $IMAGE"
if [ "$MODE" = "domain" ]; then
  say "os registros A/AAAA de $DOMAIN precisam apontar para este servidor e as portas 80/443 precisam estar livres."
fi

install_docker() {
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    say "Docker já está instalado e respondendo"
    return
  fi
  say "instalando o Docker Community Edition"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg openssl
  install -m 0755 -d /etc/apt/keyrings
  if [ ! -s /etc/apt/keyrings/docker.asc ]; then
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
  fi
  local arch codename
  arch=$(dpkg --print-architecture)
  codename=${VERSION_CODENAME:?não foi possível ler VERSION_CODENAME}
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\n' \
    "$arch" "$codename" > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

  # A VPS has systemd; the disposable Ubuntu used to prove this installer may not. Either way the
  # daemon has to be running before the first compose call.
  if [ "$(ps -p 1 -o comm=)" = "systemd" ]; then
    systemctl enable --now docker
  else
    if ! pgrep -x dockerd >/dev/null 2>&1; then
      dockerd >/var/log/turno-dockerd.log 2>&1 &
    fi
    for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 1; done
  fi
  docker info >/dev/null 2>&1 || fail "o Docker não respondeu; veja /var/log/turno-dockerd.log"
}

ensure_buildx() {
  docker buildx version >/dev/null 2>&1 && return
  say "instalando o plugin docker buildx"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y >/dev/null
  if apt-cache show docker-buildx-plugin >/dev/null 2>&1; then
    apt-get install -y docker-buildx-plugin
  elif apt-cache show docker-buildx >/dev/null 2>&1; then
    apt-get install -y docker-buildx
  else
    fail "docker buildx não está disponível; instale o plugin docker-buildx e rode de novo"
  fi
  docker buildx version >/dev/null 2>&1 || fail "o docker buildx não respondeu"
}

ensure_compose() {
  docker compose version >/dev/null 2>&1 && return
  say "instalando o plugin docker compose"
  export DEBIAN_FRONTEND=noninteractive
  if apt-cache show docker-compose-plugin >/dev/null 2>&1; then
    apt-get install -y docker-compose-plugin
  elif apt-cache show docker-compose-v2 >/dev/null 2>&1; then
    apt-get install -y docker-compose-v2
  else
    fail "docker compose não está disponível; instale o plugin docker-compose e rode de novo"
  fi
  docker compose version >/dev/null 2>&1 || fail "o plugin docker compose não respondeu"
}

# The container does not schedule anything itself. The host cron jobs live in vps-cron.sh, installed
# beside this script, so a server that is only updated refreshes them too.


compose() {
  docker compose --project-directory "$DIR" -p turno "$@"
}

wait_healthy() {
  local container status
  for _ in $(seq 1 90); do
    container=$(compose ps -q turno 2>/dev/null || true)
    if [ -n "$container" ]; then
      status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container" 2>/dev/null || true)
      [ "$status" = "healthy" ] && return 0
      if [ "$status" = "exited" ] || [ "$status" = "dead" ]; then break; fi
    fi
    sleep 2
  done
  say "o contêiner não ficou saudável; últimas linhas do log:"
  compose logs --tail=80 turno >&2 || true
  return 1
}

ensure_image() {
  if ! docker image inspect "$IMAGE" >/dev/null 2>&1 && [ -n "$ARG_IMAGE_TAR" ]; then
    [ -f "$ARG_IMAGE_TAR" ] || fail "não encontrei o tar da imagem: $ARG_IMAGE_TAR"
    say "carregando a imagem de $ARG_IMAGE_TAR"
    case "$ARG_IMAGE_TAR" in
      *.gz) gunzip -c "$ARG_IMAGE_TAR" | docker load ;;
      *) docker load -i "$ARG_IMAGE_TAR" ;;
    esac
  fi
  if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    say "a imagem $IMAGE não está local; tentando baixar"
    if ! docker pull "$IMAGE"; then
      fail "imagem $IMAGE não encontrada. Carregue o tar com 'docker load -i turno-image.tar.gz' ou passe --image <referência>."
    fi
  fi
}

install_docker
ensure_buildx
ensure_compose
ensure_image

mkdir -p "$DIR/backups"
chmod 700 "$DIR"

# Secrets: generated once, kept across re-runs. Never printed.
if [ ! -f "$DIR/.env" ]; then
  BETTER_AUTH_SECRET=$(openssl rand -hex 32)
  KEY_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr -d '\n')
else
  : "${BETTER_AUTH_SECRET:?o .env existente não tem BETTER_AUTH_SECRET}"
  : "${KEY_ENCRYPTION_KEY:?o .env existente não tem KEY_ENCRYPTION_KEY}"
fi
# The routines cron reads this; generating it here means a later update never invalidates the
# worker's token.
if [ -z "${WORKER_SHARED_SECRET:-}" ]; then
  WORKER_SHARED_SECRET=$(openssl rand -hex 32)
fi

# The Hermes gateway's key: per installation, kept across re-runs, never printed. The gateway refuses
# to serve without it (deploy/vps/docker-compose.yml).
if [ -z "${HERMES_API_KEY:-}" ]; then
  HERMES_API_KEY=$(openssl rand -hex 32)
fi
# The managed agent token: the server calls the Hermes bridge with it, and the bridge calls back with it.
if [ -z "${MANAGED_AGENT_TOKEN:-}" ]; then
  MANAGED_AGENT_TOKEN=$(openssl rand -hex 32)
fi

# The first administrator's password. It is read by the seed only, never passed as an argument,
# and the file stays 0600 so a re-run can reset the same account deliberately.
if [ ! -s "$DIR/admin-password" ]; then
  ( umask 077; openssl rand -base64 24 | tr -d '\n' > "$DIR/admin-password" )
fi
chmod 600 "$DIR/admin-password"

# The Hermes gateway runs when its key exists and its image is on this machine. Without the image the
# profile stays off, so the install does not fail on a pull the release does not publish.
HERMES_ENV=""
if [ -n "${HERMES_API_KEY:-}" ] && docker image inspect "${HERMES_IMAGE:-turno-hermes:local}" >/dev/null 2>&1; then
  HERMES_ENV="HERMES_BASE_URL=http://hermes:8642
COMPOSE_PROFILES=hermes"
fi

umask 077
# Written by scripts/vps-env.sh so the test can read the same file the installer writes. The export
# stays inside the subshell: the secrets reach the file and nothing else spawns with them.
TURNO_MEMORY_LIMIT="${TURNO_MEMORY_LIMIT:-3584m}"
(
  export PUBLIC_URL MODE DOMAIN ALT_DOMAIN EMAIL IMAGE HTTP_PORT HTTPS_PORT TURNO_MEMORY_LIMIT
  export BETTER_AUTH_SECRET KEY_ENCRYPTION_KEY WORKER_SHARED_SECRET
  export HERMES_API_KEY MANAGED_AGENT_TOKEN HERMES_ENV HERMES_IMAGE
  bash "$REPO_ROOT/scripts/vps-env.sh"
) > "$DIR/.env"
chmod 600 "$DIR/.env"

# COMPOSE GIVES THE SHELL ENVIRONMENT PRECEDENCE OVER .env. This run sourced the old file, and a
# change of mode, domain or port would otherwise reach the containers as yesterday's values — the
# domain stayed empty while the Caddyfile asked for it, and Caddy restarted in a loop. Reload the
# file that was just written so this run's values are the ones compose interpolates.
set -a
# shellcheck disable=SC1090,SC1091
. "$DIR/.env"
set +a

install -m 0644 "$REPO_ROOT/deploy/vps/docker-compose.yml" "$DIR/docker-compose.yml"
install -m 0755 "$REPO_ROOT/scripts/vps-backup.sh" "$DIR/vps-backup.sh"
install -m 0755 "$REPO_ROOT/scripts/vps-backup-retention.sh" "$DIR/vps-backup-retention.sh"
install -m 0755 "$REPO_ROOT/scripts/vps-base-image.sh" "$DIR/vps-base-image.sh"
install -m 0755 "$REPO_ROOT/scripts/vps-update.sh" "$DIR/vps-update.sh"
install -m 0755 "$REPO_ROOT/scripts/vps-cron.sh" "$DIR/vps-cron.sh"

if [ "$MODE" = "domain" ]; then
  (
    export MODE DOMAIN ALT_DOMAIN EMAIL
    bash "$REPO_ROOT/scripts/vps-caddyfile.sh"
  ) > "$DIR/Caddyfile"
else
  (
    export MODE
    bash "$REPO_ROOT/scripts/vps-caddyfile.sh"
  ) > "$DIR/Caddyfile"
fi
chmod 0644 "$DIR/Caddyfile"

say "subindo Turno e Caddy"
(
  cd "$DIR"
  compose up -d
  # THE CADDYFILE IS A MOUNTED FILE, NOT PART OF THE CONTAINER'S CONFIG. Compose sees no change and
  # leaves the old process serving the old template — a mode switch kept the HTTP-only Caddyfile in
  # memory while the file on disk already had the domain. Recreate it so today's file is the one
  # serving.
  compose up -d --force-recreate caddy
)
wait_healthy || fail "a instância não subiu; veja 'docker compose -p turno logs turno'"

# The first administrator. The password goes into a root-only file inside the container, is read
# there and removed before the seed runs, so it never appears in argv, a log, or Compose's stdin
# handling. DATABASE_URL comes from s6's runtime environment, which carries the database password.
say "criando o primeiro administrador"
compose cp "$DIR/admin-password" turno:/tmp/turno-admin-password >/dev/null
# The seed script's variables expand inside the container.
# shellcheck disable=SC2016
compose exec -T -e OPENBOT_SEED_EMAIL="$EMAIL" turno sh -c '
  set -eu
  PATH=/command:$PATH
  export PATH
  DATABASE_URL=$(cat /run/s6/container_environment/DATABASE_URL)
  export DATABASE_URL
  OPENBOT_SEED_PASSWORD=$(cat /tmp/turno-admin-password)
  rm -f /tmp/turno-admin-password
  export OPENBOT_SEED_PASSWORD
  cd /app/server
  exec s6-setuidgid apiuser /usr/local/bin/bun scripts/seed-user.ts
' >/dev/null

# The seed only writes the account; the role is granted by INITIAL_ADMIN_EMAILS at first sign-in,
# exactly as for a person who arrives later.
"$DIR/vps-cron.sh" "$DIR"
say "pronto em $(( $(date +%s) - STARTED_AT ))s"
say "endereço: $ADDRESS"
say "senha inicial: $DIR/admin-password (0600); leia com: sudo cat $DIR/admin-password"
if [ "$MODE" = "domain" ]; then
  say "os certificados são emitidos na primeira visita; acompanhe com: docker compose -p turno logs -f caddy"
else
  say "modo --no-domain: HTTP sem TLS, para teste local. Não use assim na internet."
fi
# THE ONE THING THIS INSTALL GIVES UP (#406 S-01). The single container shares one agent computer
# among everybody in the company, and an agent can read what another person's agent wrote there. It
# is right for one person and wrong before the second is invited, so it is said at the end, in both
# languages, where the person reads what the install did.
say ""
say "Este servidor usa um computador de agente compartilhado: indicado para uma pessoa."
say "Antes de convidar outras pessoas, ative um computador por pessoa."
say "This server uses one shared agent computer: meant for one person."
say "Before inviting anybody else, turn on a computer per person."
