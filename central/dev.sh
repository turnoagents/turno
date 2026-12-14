#!/usr/bin/env bash
#
# The central, locally, without the account server (#302).
#
# The real token is minted by the account server behind its sign-in. For a local proof there is no
# account server and no session, so this script mints the same signed token directly with the
# shared code and a fixed development secret. That is why #476's `503 two_factor_required` cannot
# block the local test: the token is not obtained through the account route at all.
#
# Everything binds to 127.0.0.1 and the secret is a development value. Never run this on a host
# reachable from outside, and never reuse its secret anywhere real.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${CENTRAL_PORT:-3200}"
HOST="${CENTRAL_HOST:-127.0.0.1}"
# Stable across invocations so `start` and `token` agree. Override for a shared test run.
export ACCOUNT_SIGNING_SECRET="${ACCOUNT_SIGNING_SECRET:-dev-302-signaling-secret-not-for-production}"
export TURN_SHARED_SECRET="${TURN_SHARED_SECRET:-dev-302-turn-secret}"
export TURN_COLLECTOR_SECRET="${TURN_COLLECTOR_SECRET:-dev-302-collector-secret}"
export CENTRAL_TURN_PORT="$PORT"
export CENTRAL_BIND="$HOST"
export CENTRAL_TURN_DB="${CENTRAL_TURN_DB:-$ROOT/central/.dev-turn-usage.sqlite}"
export CENTRAL_COMPUTERS_DB="${CENTRAL_COMPUTERS_DB:-$ROOT/central/.dev-computers.sqlite}"

usage() {
  cat <<'EOF'
Uso:
  ./central/dev.sh start                 sobe o central em 127.0.0.1:3200
  ./central/dev.sh token computer [id]   imprime um token de computador (padrão: dev-mac)
  ./central/dev.sh token phone [id]      imprime um token de celular (padrão: dev-phone)
  ./central/dev.sh token-json <papel> [id]  idem, com token, papel, id, conta e expiração
  ./central/dev.sh env                   imprime as variáveis para outro terminal
  ./central/dev.sh help

Variáveis: CENTRAL_PORT (3200), CENTRAL_HOST (127.0.0.1),
           ACCOUNT_SIGNING_SECRET (valor de desenvolvimento fixo),
           DEV_ACCOUNT_ID (dev-account).
O token vale 120 s; cunhe outro quando vencer. O papel e o id vão assinados.
EOF
}

mint() {
  local role="$1" id="$2"
  DEV_ROLE="$role" DEV_ID="$id" DEV_ACCOUNT="${DEV_ACCOUNT_ID:-dev-account}" \
    bun -e '
      import { mintSignalingToken } from "./shared/signaling-token.ts";
      const role = process.env.DEV_ROLE;
      const id = process.env.DEV_ID;
      const accountId = process.env.DEV_ACCOUNT;
      const secret = process.env.ACCOUNT_SIGNING_SECRET;
      const minted = mintSignalingToken({
        accountId,
        secret,
        role,
        ...(role === "computer" ? { computerId: id } : { deviceId: id }),
        name: role === "computer" ? "Central de desenvolvimento" : "Celular de desenvolvimento",
      });
      if (process.env.DEV_JSON === "1")
        console.log(JSON.stringify({ ...minted, role, id, accountId }, null, 2));
      else console.log(minted.token);
    '
}

case "${1:-help}" in
  start)
    echo "central em http://${HOST}:${PORT} (health: /health)" >&2
    echo "segredo de desenvolvimento: ${ACCOUNT_SIGNING_SECRET}" >&2
    cd "$ROOT/central"
    exec bun src/index.ts
    ;;
  token)
    role="${2:-}"
    if [[ "$role" != "computer" && "$role" != "phone" ]]; then
      echo "papel inválido: use computer ou phone" >&2
      exit 2
    fi
    if [[ "$role" == "computer" ]]; then
      mint "$role" "${3:-dev-mac}"
    else
      mint "$role" "${3:-dev-phone}"
    fi
    ;;
  token-json)
    role="${2:-}"
    if [[ "$role" != "computer" && "$role" != "phone" ]]; then
      echo "papel inválido: use computer ou phone" >&2
      exit 2
    fi
    if [[ "$role" == "computer" ]]; then
      DEV_JSON=1 mint "$role" "${3:-dev-mac}"
    else
      DEV_JSON=1 mint "$role" "${3:-dev-phone}"
    fi
    ;;
  env)
    cat <<EOF
export ACCOUNT_SIGNING_SECRET='${ACCOUNT_SIGNING_SECRET}'
export CENTRAL_PORT='${PORT}'
export CENTRAL_HOST='${HOST}'
export SIGNALING_URL='ws://${HOST}:${PORT}/v1/signal'
export HTTP_BASE='http://${HOST}:${PORT}'
export DEV_ACCOUNT_ID='${DEV_ACCOUNT_ID:-dev-account}'
EOF
    ;;
  help | -h | --help)
    usage
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
