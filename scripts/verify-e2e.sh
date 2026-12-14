#!/usr/bin/env bash
# Verificação no app montado, em portas livres.
#
# Sobe o Postgres descartável, o servidor, o Vite, o computador do agente e o modelo falso pelo
# `e2e/run.ts`, roda só os e2e pedidos e derruba tudo no fim. Cada chamada escolhe portas livres,
# então dois agentes podem verificar ao mesmo tempo sem um derrubar o outro (16/11: dois e2e
# disputaram 3967/55470).
#
# Uso:  scripts/verify-e2e.sh composer-224,board-tools
#       VERIFY_LOG=/tmp/x.log scripts/verify-e2e.sh senhas-205
# Sai com o código do e2e. O resumo (passou/falhou por arquivo) vai para a saída e para o log.
set -euo pipefail

if [ $# -lt 1 ] || [ -z "$1" ]; then
  echo "uso: scripts/verify-e2e.sh <parte-do-nome>[,<outra>]  (arquivos em e2e/tests)" >&2
  exit 2
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
taken=""
free_port() {
  local port=$1
  while lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 ||
    case " $taken " in *" $port "*) true ;; *) false ;; esac; do
    port=$((port + 1))
  done
  taken="$taken $port"
  echo "$port"
}

start=$((41000 + (RANDOM % 18000)))
pg=$(free_port "$start")
# Sem Docker (11/12): E2E_PG_NATIVE=1 usa o Postgres já ligado na máquina (porta 55432 por padrão).
[ "${E2E_PG_NATIVE:-}" = "1" ] && pg="${E2E_PG_PORT:-55432}"
app=$(free_port $((pg + 1)))
server=$(free_port $((app + 1)))
computer=$(free_port $((server + 1)))
fake=$(free_port $((computer + 1)))
log="${VERIFY_LOG:-$(mktemp -t verify-e2e).log}"

echo "verify-e2e: $1 · app $app · api $server · pg $pg · log $log"
set +e
(
  cd "$root" &&
    E2E_ONLY="$1" E2E_PG_NATIVE="${E2E_PG_NATIVE:-}" E2E_PG_PORT="$pg" E2E_APP_PORT="$app" E2E_SERVER_PORT="$server" \
      E2E_COMPUTER_PORT="$computer" E2E_FAKE_MODEL_PORT="$fake" \
      E2E_BASE_URL="http://127.0.0.1:$app" bun e2e/run.ts
) >"$log" 2>&1
code=$?
set -e
grep -E '^\(fail\)|^ *[0-9]+ (pass|fail)$|^e2e: finished' "$log" || true
# A verde sem nenhum teste rodado não vale: exige pelo menos uma linha "N pass" com N > 0.
if [ "$code" -eq 0 ] && ! grep -qE '^ *[1-9][0-9]* pass$' "$log"; then
  echo "verify-e2e: nenhum teste rodou; isso não é verde" >&2
  code=1
fi
echo "verify-e2e: código $code"
exit "$code"
