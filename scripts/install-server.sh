#!/usr/bin/env bash
# Turno num servidor novo, em um comando (#392, #103).
#
#   { echo TURNO_CLAIM=tc_...; echo TURNO_ACCOUNT_URL=https://app.turnoagents.com; curl -fsSL https://app.turnoagents.com/install-server.sh; } | sudo bash -s
#
# O comando vem da tela do app ("Novo servidor em outro computador"), que cria o claim. Ele vale
# uma vez, 15 minutos, e troca o direito de entrar na conta.
#
# O QUE ESTE SCRIPT É. O mesmo `scripts/install-vps.sh` que já instala o Turno num VPS — Docker se
# faltar, o compose do kit, o `.env` com os segredos gerados, o Caddy na frente — mais a checagem
# de requisitos antes do Docker, o progresso em tempo real para a conta, o registro e o heartbeat.
#
# IDEMPOTENTE, como o instalador. Rodar de novo mantém `.env`, senha e volumes; com um claim novo,
# ele re-registra o servidor (a conta fica com o mesmo servidor, atualizado) e com um claim já
# usado responde 410 e não mexe em nada.
set -euo pipefail

DIR=${TURNO_DIR:-/opt/turno}
ACCOUNT=${TURNO_ACCOUNT_URL:-https://app.turnoagents.com}
VERSION=${TURNO_VERSION:-}
CLAIM=${TURNO_CLAIM:-}
# Onde o instalador é buscado quando não veio do repositório (o caso do `curl | bash`).
REPO_TARBALL=${TURNO_REPO_TARBALL:-https://github.com/turnoagents/turno/archive/refs/heads/main.tar.gz}
PROGRESS_READY=0
FAILED_REPORTED=0

say() { printf 'turno-install: %s\n' "$*"; }

json_escape() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/ }
  s=${s//$'\r'/ }
  s=${s//$'\t'/ }
  printf '%s' "$s"
}

# Report installation progress or failure back to the account without exposing the claim in argv.
report_progress() {
  local state=$1 detail=${2:-} code=${3:-}
  [ "$PROGRESS_READY" = "1" ] || return 0
  [ -n "$CLAIM" ] || return 0
  [ -n "$ACCOUNT" ] || return 0
  command -v curl >/dev/null 2>&1 || return 0

  local pdir
  pdir=$(mktemp -d 2>/dev/null || true)
  [ -n "$pdir" ] || return 0
  (
    umask 077
    if [ "$state" = "failed" ]; then
      printf '{"claim":"%s","state":"failed","code":"%s","message":"%s"}' \
        "$(json_escape "$CLAIM")" \
        "$(json_escape "${code:-install_failed}")" \
        "$(json_escape "$detail")" >"$pdir/progress.json"
    else
      printf '{"claim":"%s","state":"installing","step":"%s"}' \
        "$(json_escape "$CLAIM")" \
        "$(json_escape "$detail")" >"$pdir/progress.json"
    fi
    chmod 600 "$pdir/progress.json"
    curl -sS -o /dev/null --max-time 8 \
      -H 'content-type: application/json' \
      --data-binary "@$pdir/progress.json" \
      "$ACCOUNT/api/servers/claim/progress" >/dev/null 2>&1 || true
  )
  rm -rf "$pdir" >/dev/null 2>&1 || true
}

fail() {
  local code="install_failed"
  local msg=""
  if [ "$#" -ge 2 ]; then
    code=$1
    shift
    msg="$*"
  else
    msg="${1:-erro na instalação}"
  fi
  FAILED_REPORTED=1
  report_progress failed "$msg" "$code" || true
  printf 'turno-install: %s\n' "$msg" >&2
  exit 1
}

# Notify the account once if `set -e` aborts outside `fail()`, so the UI never hangs on "installing" (#815).
# Um `trap` novo apaga o anterior: a limpeza da pasta mora aqui, junto do aviso, e não num segundo.
work=""
on_unexpected_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ "$FAILED_REPORTED" = "0" ] && [ "$PROGRESS_READY" = "1" ]; then
    FAILED_REPORTED=1
    report_progress failed "Unexpected installer error (exit $rc)." unexpected_exit || true
  fi
  if [ -n "$work" ]; then rm -rf "$work"; fi
}
trap on_unexpected_exit EXIT

# TUDO QUE ESTE SCRIPT BAIXA É UM SCRIPT QUE RODA COMO ROOT (#392, security).
#
# `--proto '=https'` é o cinto: o `curl` recusa `http`, mesmo que alguém troque a URL. E a checagem
# da URL é o suspensório, porque um `file://` ou um `ftp://` não passa por `--proto`: só `https`, ou
# `http` em loopback, que é a máquina da própria pessoa e o único caso em que não há caminho para
# trocar. `TURNO_REPO_TARBALL` continua podendo ser um `http://127.0.0.1:...` de teste.
require_secure_url() {
  local url=$1 name=$2 host
  case "$url" in
    https://*) return 0 ;;
    http://*)
      host=${url#http://}
      host=${host%%/*}
      host=${host%%:*}
      case "$host" in
        localhost|127.0.0.1|\[::1\]|::1) return 0 ;;
      esac
      ;;
  esac
  fail invalid_url "$name precisa ser https (ou http em localhost): $url"
}

# `--proto '=https'` só quando a URL é https; em loopback o `curl` do teste aponta para http.
secure_curl() {
  local url=$1
  case "$url" in
    https://*) curl -fsSL --proto '=https' "$url" ;;
    *) curl -fsSL "$url" ;;
  esac
}

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}
for arg in "$@"; do
  case "$arg" in
    -h|--help) usage ;;
    *) fail invalid_arg "opção desconhecida: $arg (use TURNO_CLAIM=... no ambiente)" ;;
  esac
done

# O claim e a URL da conta vêm do ambiente ou do stdin (`{ echo TURNO_CLAIM=...; echo TURNO_ACCOUNT_URL=...; curl ...; } | sudo bash -s`)
# para o código nunca aparecer em `ps`. Só lê stdin quando o claim ainda está vazio (#815): assim
# comandos antigos sem TURNO_ACCOUNT_URL não engolem o script e execuções via SSH sem TTY não travam.
if [ ! -t 0 ] && [ -z "$CLAIM" ]; then
  stdin_lines=$(cat || true)
  CLAIM=$(printf '%s\n' "$stdin_lines" | sed -n 's/^TURNO_CLAIM=//p' | head -1 || true)
  if [ -z "${TURNO_ACCOUNT_URL:-}" ]; then
    stdin_account=$(printf '%s\n' "$stdin_lines" | sed -n 's/^TURNO_ACCOUNT_URL=//p' | head -1 || true)
    if [ -n "$stdin_account" ]; then
      ACCOUNT="$stdin_account"
    fi
  fi
fi
[ -n "$CLAIM" ] || fail missing_claim "falta o código do servidor. Copie o comando inteiro na tela do Turno (\`{ echo TURNO_CLAIM=...; curl -fsSL $ACCOUNT/install-server.sh; } | sudo bash -s\`)."
printf '%s' "$CLAIM" | grep -Eq '^[A-Za-z0-9_-]{8,200}$' || fail invalid_claim "o código do servidor não tem o formato esperado."

# A conta recebe o token e o progresso deste servidor; também não pode ir em claro (#392, security).
require_secure_url "$ACCOUNT" "a conta do Turno"
PROGRESS_READY=1
report_progress installing received

# Um comando fecha a porta quando chega a hora: nada de esperar para responder 410 no fim.
[ "$(id -u)" = "0" ] || fail root_required "rode com sudo: o instalador escreve em $DIR e usa o Docker."
command -v curl >/dev/null || fail missing_curl "curl não está instalado; instale com 'apt-get install -y curl'."
command -v openssl >/dev/null || fail missing_openssl "openssl não está instalado; instale com 'apt-get install -y openssl'."

# Checagem de requisitos mínimos ANTES de instalar Docker (#103):
# - Ubuntu 22.04 ou 24.04
# - pelo menos 2 vCPU
# - pelo menos 3,5 GB de RAM (3584 MB)
# - pelo menos 40 GB livres em disco
# - portas 80 e 443 livres (ou 8080 quando `--no-domain` estiver em TURNO_INSTALL_ARGS)
has_no_domain_flag() {
  case " ${TURNO_INSTALL_ARGS:-} " in
    *" --no-domain "*) return 0 ;;
    *) return 1 ;;
  esac
}

detect_cpus() {
  if [ -n "${TURNO_CHECK_CPUS:-}" ]; then
    printf '%s' "$TURNO_CHECK_CPUS"
    return 0
  fi
  nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || printf '0'
}

detect_ram_mb() {
  if [ -n "${TURNO_CHECK_RAM_MB:-}" ]; then
    printf '%s' "$TURNO_CHECK_RAM_MB"
    return 0
  fi
  if [ -r /proc/meminfo ]; then
    awk '/^MemTotal:/ { printf "%d", int($2 / 1024) }' /proc/meminfo 2>/dev/null || printf '0'
    return 0
  fi
  printf '0'
}

detect_disk_gb() {
  if [ -n "${TURNO_CHECK_DISK_GB:-}" ]; then
    printf '%s' "$TURNO_CHECK_DISK_GB"
    return 0
  fi
  local target="/"
  [ -d "$DIR" ] && target="$DIR"
  df -BG --output=avail "$target" 2>/dev/null | tail -1 | tr -dc '0-9' || printf '0'
}

port_in_use() {
  local port=$1
  if [ -n "${TURNO_CHECK_PORTS_IN_USE+x}" ]; then
    case ",${TURNO_CHECK_PORTS_IN_USE}," in
      *,"$port",*) return 0 ;;
      *) return 1 ;;
    esac
  fi
  if command -v ss >/dev/null 2>&1; then
    ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\\])${port}\$"
    return $?
  fi
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
    return $?
  fi
  return 1
}

check_requirements() {
  [ "${TURNO_SKIP_PREFLIGHT:-0}" = "1" ] && return 0

  local os_file=${TURNO_OS_RELEASE_FILE:-/etc/os-release}
  local os_id="" os_ver=""
  if [ -r "$os_file" ]; then
    os_id=$(sed -n 's/^ID=//p' "$os_file" | head -1 | tr -d '"')
    os_ver=$(sed -n 's/^VERSION_ID=//p' "$os_file" | head -1 | tr -d '"')
  fi
  if [ "$os_id" != "ubuntu" ] || { [ "$os_ver" != "22.04" ] && [ "$os_ver" != "24.04" ]; }; then
    fail unsupported_os "Sistema não suportado (${os_id:-desconhecido} ${os_ver:-?}). O Turno precisa de Ubuntu 22.04 ou 24.04."
  fi

  local cpus
  cpus=$(detect_cpus)
  cpus=${cpus:-0}
  if [ "$cpus" -lt 2 ] 2>/dev/null; then
    fail insufficient_cpu "Pouca CPU (${cpus} vCPU). O Turno precisa de pelo menos 2 vCPU."
  fi

  local ram_mb
  ram_mb=$(detect_ram_mb)
  ram_mb=${ram_mb:-0}
  if [ "$ram_mb" -lt 3584 ] 2>/dev/null; then
    fail insufficient_ram "Pouca memória RAM (${ram_mb} MB). O Turno precisa de pelo menos 3,5 GB de RAM (recomendado: 4 GB)."
  fi

  local disk_gb
  disk_gb=$(detect_disk_gb)
  disk_gb=${disk_gb:-0}
  if [ "$disk_gb" -lt 40 ] 2>/dev/null; then
    fail insufficient_disk "Pouco espaço livre em disco (${disk_gb} GB). O Turno precisa de pelo menos 40 GB livres."
  fi

  local required_ports=(80 443)
  if has_no_domain_flag; then
    required_ports=(8080)
  fi
  local busy=()
  local p
  for p in "${required_ports[@]}"; do
    if port_in_use "$p"; then
      busy+=("$p")
    fi
  done
  if [ "${#busy[@]}" -gt 0 ]; then
    fail port_in_use "Porta(s) já em uso: ${busy[*]}. Libere essa(s) porta(s) antes de instalar o Turno."
  fi
}

check_requirements

# O instalador do repositório, quando este script está sozinho numa máquina limpa. Quando o script
# é rodado do próprio clone, o vizinho já está lá e nada é baixado. `TURNO_INSTALLER` aponta outro
# instalador — o teste usa um de mentira, e uma pessoa pode usar o de um branch.
installer=${TURNO_INSTALLER:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/install-vps.sh}
if [ ! -f "$installer" ]; then
  require_secure_url "$REPO_TARBALL" "o instalador do Turno"
  say "baixando o instalador do Turno de $REPO_TARBALL"
  work=$(mktemp -d)
  secure_curl "$REPO_TARBALL" | tar xz -C "$work" --strip-components=1 \
    || fail download_failed "não consegui baixar o instalador de $REPO_TARBALL"
  installer="$work/scripts/install-vps.sh"
  [ -f "$installer" ] || fail download_failed "o pacote baixado não trouxe o scripts/install-vps.sh"
fi

# A IMAGEM, and which tag it is (#392). The quick install follows the `beta` tag until a release
# promotes one: `v1.0.1` predates the embedded PostgreSQL this lane starts the server with, so a
# stable tag here is the one image the install cannot boot. `TURNO_IMAGE` overrides everything, and
# `TURNO_IMAGE_TAG` picks another tag (`beta` by default).
REGISTRY_OWNER="turnoagents"
if [ -z "${TURNO_IMAGE:-}" ]; then
  tag=${TURNO_IMAGE_TAG:-beta}
  IMAGE="ghcr.io/$REGISTRY_OWNER/turno-server:$tag"
else
  IMAGE="$TURNO_IMAGE"
fi
if [ -z "$VERSION" ]; then
  # The version the image was built for, as the registry reports it; the tag `beta` only says
  # "newest beta", which is what the person reads on the screen.
  VERSION=${IMAGE##*:}
fi

report_progress installing installing
say "instalando o Turno $VERSION em $DIR"
# `--no-domain` quando a pessoa ainda não tem domínio: o instalador detecta o endereço público, e o
# endereço que ele escrever é o que o registro manda para a conta. `--public-url`/`--domain` da
# pessoa passam por `TURNO_INSTALL_ARGS`.
install_args=(--image "$IMAGE" --dir "$DIR")
if [ -n "${TURNO_INSTALL_ARGS:-}" ]; then
  read -r -a extra <<<"$TURNO_INSTALL_ARGS"
  install_args+=("${extra[@]}")
fi
bash "$installer" "${install_args[@]}" || fail installer_failed "a instalação do Turno falhou. Confira os logs do Docker no servidor."

# O endereço que o instalador gravou é o da pessoa, e é o que a conta deve abrir.
[ -f "$DIR/.env" ] || fail missing_env "o instalador não escreveu $DIR/.env"
set -a
# shellcheck disable=SC1090,SC1091
. "$DIR/.env"
set +a
address=${PUBLIC_URL:-}
[ -n "$address" ] || fail missing_public_url "o instalador não gravou PUBLIC_URL em $DIR/.env"
name=${TURNO_SERVER_NAME:-$(hostname -f 2>/dev/null || hostname)}

wait_turno_up() {
  local deadline=$(($(date +%s) + 180))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if curl -fsS -o /dev/null --max-time 5 "$address/api/v2/organizations/default/deployment"; then
      return 0
    fi
    sleep 3
  done
  return 1
}
say "esperando o Turno responder em $address"
wait_turno_up || fail healthcheck_timeout "o Turno não respondeu em $address em 3 minutos. Veja: docker compose -p turno --project-directory $DIR logs --tail=120 turno"

report_progress installing linking

# O registro: o claim é trocado pelo token do servidor. O token NÃO é impresso e vai direto para o
# `.env` (0600), que o compose já lê.
#
# O corpo vai por um arquivo 0600, e não por `-d` na linha de comando: o claim e o token são segredos
# e não devem aparecer em `ps` nem em log. `curl` sem `-f` para o status e o corpo do erro chegarem.
work=$(mktemp -d)
printf '{"claim":"%s","address":"%s","name":"%s","version":"%s","kind":"other"}' \
  "$CLAIM" "$address" "$name" "${VERSION#v}" >"$work/claim.json"
chmod 600 "$work/claim.json"
status=$(curl -sS -o "$work/answer.json" -w '%{http_code}' \
  -H 'content-type: application/json' --data-binary "@$work/claim.json" \
  "$ACCOUNT/api/servers/claim" || true)
status=${status:-000}
case "$status" in
  201) ;;
  410) fail claim_expired "Este comando não vale mais. Crie outro na tela do Turno e rode de novo." ;;
  429) fail rate_limited "Muitas tentativas deste endereço. Espere alguns minutos e rode de novo." ;;
  400)
    fail claim_rejected "A conta recusou os dados deste servidor: $(head -c 300 "$work/answer.json" 2>/dev/null)"
    ;;
  *) fail claim_error "a conta respondeu $status ao registro: $(head -c 300 "$work/answer.json" 2>/dev/null)" ;;
esac

token=$(sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$work/answer.json" | head -1)
server_id=$(sed -n 's/.*"id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$work/answer.json" | head -1)
[ -n "$token" ] || fail missing_token "a conta aceitou o registro mas não devolveu o token do servidor."
[ -n "$server_id" ] || fail missing_server_id "a conta aceitou o registro mas não devolveu o id do servidor."

# O token no `.env`, 0600, sem passar por log nem por argv. Uma linha só, substituída se já existir.
secret_file="$DIR/server-token"
( umask 077; printf '%s\n' "$token" >"$secret_file" )
chmod 600 "$secret_file"
if grep -q '^TURNO_SERVER_TOKEN=' "$DIR/.env"; then
  tmp=$(mktemp)
  grep -v '^TURNO_SERVER_TOKEN=' "$DIR/.env" >"$tmp"
  mv "$tmp" "$DIR/.env"
fi
{
  printf 'TURNO_SERVER_ID=%s\n' "$server_id"
  printf 'TURNO_SERVER_ADDRESS=%s\n' "$address"
  printf 'TURNO_SERVER_TOKEN_FILE=%s\n' "$secret_file"
} >>"$DIR/.env"
chmod 600 "$DIR/.env"

# O relógio do `online`: um timer de 5 minutos, como os outros scripts do kit.
install -m 0755 "$(dirname "$installer")/../scripts/vps-cron.sh" "$DIR/vps-cron.sh" 2>/dev/null || true
# `TURNO_BIN_DIR` e `TURNO_SYSTEMD_DIR` existem para o teste rodar sem root de verdade; numa VPS são
# os caminhos do sistema.
bin_dir=${TURNO_BIN_DIR:-/usr/local/bin}
systemd_dir=${TURNO_SYSTEMD_DIR:-/etc/systemd/system}
mkdir -p "$bin_dir" "$systemd_dir"
heartbeat="$bin_dir/turno-server-heartbeat"
cat >"$heartbeat" <<EOF
#!/usr/bin/env bash
# Diz à conta que este servidor está vivo (#392). O token vem de um arquivo 0600.
set -euo pipefail
[ -f "$secret_file" ] || exit 0
exec curl -fsS -o /dev/null --max-time 15 \\
  -H "Authorization: Bearer \$(cat "$secret_file")" \\
  -X POST "\${TURNO_ACCOUNT_URL:-$ACCOUNT}/api/servers/$server_id/heartbeat"
EOF
chmod 0755 "$heartbeat"
cat >"$systemd_dir/turno-server-heartbeat.service" <<EOF
[Unit]
Description=Turno server heartbeat
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$heartbeat

[Install]
WantedBy=multi-user.target
EOF
cat >"$systemd_dir/turno-server-heartbeat.timer" <<EOF
[Unit]
Description=Turno server heartbeat every five minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min
Unit=turno-server-heartbeat.service

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload >/dev/null 2>&1 || true
systemctl enable --now turno-server-heartbeat.timer >/dev/null 2>&1 ||
  say "aviso: não consegui agendar o heartbeat; o servidor aparece offline depois de 5 minutos."
systemctl start turno-server-heartbeat.service >/dev/null 2>&1 || true

say ""
say "Turno instalado e ligado à sua conta."
say "  Endereço: $address"
say "  Servidor: $name"
say "  Na tela do Turno, clique em \"Abrir servidor\"."
say ""
say "A senha do primeiro administrador está em $DIR/admin-password (leia com: sudo cat $DIR/admin-password)."
