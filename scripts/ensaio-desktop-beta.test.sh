#!/usr/bin/env bash
# The rehearsal script's own test (#483, v2): every path, with commands faked.
#
#   bash scripts/ensaio-desktop-beta.test.sh
#
# It runs `ensaio-desktop-beta.sh` against a throwaway HOME, two fake `.app` bundles, a fake local
# release and a PATH of stubs for Docker, curl, lsof, pgrep, df, security, python3 and bun. No Docker
# daemon, no network, no app, no Playwright, and nothing outside the temporary directory is touched.
#
# The red/green evidence: the same test, run with TURNO_ENSAIO_SCRIPT pointing at the v1 script,
# must fail on the ownership, keychain, ports, confirmation and report-leftovers checks.
set -uo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SUBJECT=${TURNO_ENSAIO_SCRIPT:-$ROOT/scripts/ensaio-desktop-beta.sh}
TMP=$(mktemp -d "${TMPDIR:-/tmp}/ensaio-desktop-test.XXXXXX")
trap 'rm -rf "${TMP:?}"' EXIT
CASE_NUMBER=0
PASSED=0
FAILED=0
CURRENT=""
SUFFIX=10
PROJECT="turno-ensaio$SUFFIX-$SUFFIX"

say() { printf '\n== %s\n' "$*"; }
ok() { PASSED=$((PASSED + 1)); printf 'ok   %s\n' "$*"; }
bad() { FAILED=$((FAILED + 1)); printf 'FAIL %s\n' "$*"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

stubs() {
  local dir=$1
  mkdir -p "$dir"

  cat >"$dir/docker" <<'STUB'
#!/usr/bin/env bash
printf 'docker %s\n' "$*" >>"${STUB_LOG:?}"
state=${STUB_STATE:?}
case "$1" in
  info|image) exit 0 ;;
  compose)
    project=""
    prev=""
    for arg in "$@"; do
      [ "$prev" = "--project-name" ] && project=$arg
      prev=$arg
    done
    case "$*" in
      *" up "*) mkdir -p "$state/volumes" "$state/containers"; : >"$state/containers/${project}"; : >"$state/volumes/${project}_postgres-data" ;;
      *" ps -q "*) printf 'pgcontainer\n' ;;
    esac
    exit 0 ;;
  ps)
    project=""
    prev=""
    for arg in "$@"; do
      [ "$prev" = "com.docker.compose.project=" ] && project=$arg
      case "$arg" in
        label=com.docker.compose.project=*) project=${arg#label=com.docker.compose.project=} ;;
      esac
      prev=$arg
    done
    if [[ "$*" == *"-aq"* ]]; then
      if [ "${STUB_EXISTING_CONTAINER:-0}" = 1 ] || { [ -n "$project" ] && [ -f "$state/containers/$project" ]; }; then
        printf 'cid1\n'
      fi
      exit 0
    fi
    if [[ "$*" == *"{{.Ports}}"* ]]; then
      if [ "${STUB_EXISTING_CONTAINER:-0}" = 1 ] || { [ -n "$project" ] && [ -f "$state/containers/$project" ]; }; then
        printf 'fake-server 127.0.0.1:3701->3000/tcp 127.0.0.1:3801->3000/tcp\n'
      fi
      exit 0
    fi
    if [ "${STUB_TEST_CONTAINER:-0}" = 1 ]; then printf '481-pixel-pg\n'; fi
    exit 0 ;;
  volume)
    case "$2" in
      ls)
        if [[ "$*" == *"name=turno-desktop_"* ]]; then
          printf 'turno-desktop_postgres-data\nturno-desktop_agent-profiles\n'
        elif [ "${STUB_EXISTING_VOLUME:-0}" = 1 ]; then
          printf '%s\n' "${STUB_PROJECT}_postgres-data"
        elif [ -d "$state/volumes" ]; then
          ls "$state/volumes"
        fi
        exit 0 ;;
      create) mkdir -p "$state/volumes"; : >"$state/volumes/$3"; exit 0 ;;
      rm)
        [ "${STUB_VOLUME_RM_FAIL:-0}" = 1 ] && exit 1
        rm -f "$state/volumes/${@: -1}"; exit 0 ;;
    esac ;;
  network)
    case "$2" in
      ls) [ "${STUB_EXISTING_NETWORK:-0}" = 1 ] && printf '%s\n' "${STUB_PROJECT}_default"; exit 0 ;;
      rm) exit 0 ;;
    esac ;;
  rm) rm -f "$state/containers"/* 2>/dev/null; exit 0 ;;
  run|cp|exec) exit 0 ;;
esac
exit 0
STUB

  cat >"$dir/curl" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB

  cat >"$dir/lsof" <<'STUB'
#!/usr/bin/env bash
if [ "${STUB_ALL_PORTS_BUSY:-0}" = 1 ] && [[ "$*" == *"-iTCP"* ]]; then exit 0; fi
if [ -n "${STUB_BUSY_PORT:-}" ] && [[ "$*" == *"$STUB_BUSY_PORT"* ]]; then exit 0; fi
exit 1
STUB

  cat >"$dir/pgrep" <<'STUB'
#!/usr/bin/env bash
if [ "${STUB_BUSY_BUILD:-0}" = 1 ]; then printf '999 cargo build\n'; exit 0; fi
exit 1
STUB

  cat >"$dir/df" <<'STUB'
#!/usr/bin/env bash
printf 'Filesystem 1G-blocks Used Available Capacity Mounted on\n'
printf '/dev/disk3s1s1 460 13 %s 23%% /\n' "${STUB_FREE_GB:-40}"
STUB

  cat >"$dir/security" <<'STUB'
#!/usr/bin/env bash
state=${STUB_STATE:?}
if [ "$1" = "find-generic-password" ]; then
  count=0
  [ -f "$state/keychain-count" ] && count=$(cat "$state/keychain-count")
  count=$((count + 1))
  printf '%s' "$count" >"$state/keychain-count"
  if [ "$count" -eq 1 ]; then
    rc=${STUB_SECURITY_BEFORE_RC:-44}
    cdat=${STUB_SECURITY_BEFORE_CDAT:-}
  else
    rc=${STUB_SECURITY_AFTER_RC:-44}
    cdat=${STUB_SECURITY_AFTER_CDAT:-}
  fi
  [ "$rc" = 0 ] || exit "$rc"
  [ "$cdat" = now ] && cdat=$(date -u +%Y%m%d%H%M%SZ)
  printf '    "cdat"<timedate>=0x00  "%s\\000"\n' "$cdat"
  exit 0
fi
if [ "$1" = "delete-generic-password" ]; then
  printf 'security %s\n' "$*" >>"${STUB_LOG:?}"
  rm -f "$state/keychain-count"
  exit 0
fi
exit 44
STUB

  cat >"$dir/python3" <<'STUB'
#!/usr/bin/env bash
trap 'exit 0' TERM INT
while :; do sleep 0.2; done
STUB

  cat >"$dir/bun" <<'STUB'
#!/usr/bin/env bash
[ "${STUB_BUN_FAIL:-0}" = 1 ] && exit 1
out=$3
mkdir -p "$out"
: >"$out/01-inicio.png"
: >"$out/02-conversa.png"
: >"$out/03-configuracoes-ia.png"
exit 0
STUB

  chmod +x "$dir"/*
}

plist() {
  local app=$1 version=$2 identifier=${3:-app.turno.desktop.ensaio}
  mkdir -p "$app/Contents/MacOS"
  cat >"$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$identifier</string>
<key>CFBundleExecutable</key><string>Turno</string>
<key>CFBundleShortVersionString</key><string>$version</string>
</dict></plist>
PLIST
}

observe() { # a linha comum aos dois apps falsos
  cat >"$1" <<APP
#!/usr/bin/env bash
set -u
state="\${STUB_STATE:?}"
log="\$HOME/Library/Logs/app.turno.desktop.ensaio/openbot-desktop.log"
config="\$HOME/Library/Application Support/app.turno.desktop.ensaio/last-launched-root.json"
mkdir -p "\$(dirname "\$log")"
root="\${TURNO_DESKTOP_ROOT:?}"
if [ -f "\$root/.env" ]; then
  server=\$(awk -F= '\$1=="SERVER_PORT"{print \$2}' "\$root/.env")
  app=\$(awk -F= '\$1=="APP_PORT"{print \$2}' "\$root/.env")
  echo "\$server \$app" >>"\$state/ports"
fi
[ -f "\$root/.env.pre-test" ] && echo present >"\$state/envpre" || echo absent >"\$state/envpre"
[ -f "\$config" ] && cat "\$config" >"\$state/lastroot" || : >"\$state/lastroot"
touch "\$state/created"
APP
}

old_app() {
  local app=$1 ready=${2:-1}
  plist "$app" "1.1.0-beta.9"
  observe "$app/Contents/MacOS/Turno"
  cat >>"$app/Contents/MacOS/Turno" <<APP
echo "[install-postgres] preparing in \$root" >>"\$log"
[ "$ready" = 1 ] && echo "Turno is ready." >>"\$log"
trap 'exit 0' TERM INT
while :; do sleep 0.2; done
APP
  chmod +x "$app/Contents/MacOS/Turno"
}

new_app() {
  local app=$1 mode=${2:-auto}
  plist "$app" "1.1.0-beta.10"
  observe "$app/Contents/MacOS/Turno"
  cat >>"$app/Contents/MacOS/Turno" <<APP
mode="$mode"
if [ "\$mode" = auto ]; then
  case "\$root" in *[Ff]alha*) mode=stayed ;; *) mode=moved ;; esac
fi
if [ "\$mode" = stayed-but-new ] && [[ "\$root" != *[Ff]alha* ]]; then mode=moved; fi
case "\$mode" in
  moved)
    echo "[install-postgres] moved from v1.1.0-beta.9 to v1.1.0-beta.10" >>"\$log"
    printf '{"version":"v1.1.0-beta.10","layout":["docker-compose.yml"],"pinned":false}\n' >"\$root/.openbot-deployment" ;;
  stayed) echo "[install-postgres] stayed from v1.1.0-beta.9 to v1.1.0-beta.10" >>"\$log" ;;
  stayed-but-new)
    echo "[install-postgres] stayed from v1.1.0-beta.9 to v1.1.0-beta.10" >>"\$log"
    printf '{"version":"v1.1.0-beta.10","layout":["docker-compose.yml"],"pinned":false}\n' >"\$root/.openbot-deployment" ;;
  silent) : ;;
esac
echo "Turno is ready." >>"\$log"
trap 'exit 0' TERM INT
while :; do sleep 0.2; done
APP
  chmod +x "$app/Contents/MacOS/Turno"
}

release() {
  local dir=$1
  mkdir -p "$dir/releases/download/v1.1.0-beta.10" "$dir/archive/refs/tags"
  printf '{"tag_name":"v1.1.0-beta.10"}\n' >"$dir/latest"
  cat >"$dir/releases/download/v1.1.0-beta.10/container-images.json" <<'JSON'
{"version":"v1.1.0-beta.10","images":{"server":{"reference":"ghcr.io/turnoagents/turno-server:1.1.0-beta.10@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"agent-computer":{"reference":"busybox:1.37"}}}
JSON
  : >"$dir/archive/refs/tags/v1.1.0-beta.10.tar.gz"
}

source_install() {
  local home=$1
  mkdir -p "$home/Turno/.secrets" "$home/Library/Application Support/app.turno.desktop.ensaio"
  printf '{"version":"v1.1.0-beta.9","layout":["docker-compose.yml"],"pinned":false}\n' \
    >"$home/Turno/.openbot-deployment"
  printf '{"project":"turno-desktop"}\n' >"$home/Turno/.openbot-project.json"
  printf 'services:\n  server:\n    image: x\n  worker:\n    image: x\n' \
    >"$home/Turno/docker-compose.yml"
  printf '{"version":"v1.1.0-beta.9","images":{"server":{"reference":"x@sha256:aa"}}}\n' \
    >"$home/Turno/container-images.json"
  printf 'APP_PORT=3610\nSERVER_PORT=3601\nPOSTGRES_PORT=5652\nCOMPUTER_PORT=4610\nBOT_PORT=4620\nLANGGRAPH_PORT=4621\nSUPERVISOR_PORT=4650\nDATABASE_URL=postgres://openbot:openbot@127.0.0.1:5652/openbot\nOPENBOT_PUBLIC_URL=http://127.0.0.1:3610\n' \
    >"$home/Turno/.env"
  : >"$home/Turno/.secrets/KEY_ENCRYPTION_KEY.secret"
  : >"$home/Turno/.env.pre-test"
  printf '"/sentinel/root"\n' >"$home/Library/Application Support/app.turno.desktop.ensaio/last-launched-root.json"
}

new_case() {
  CASE_NUMBER=$((CASE_NUMBER + 1))
  CURRENT="$TMP/case-$CASE_NUMBER"
  mkdir -p "$CURRENT/home" "$CURRENT/stubs" "$CURRENT/stubstate"
  stubs "$CURRENT/stubs"
  source_install "$CURRENT/home"
  old_app "$CURRENT/old.app"
  new_app "$CURRENT/new.app"
  release "$CURRENT/release"
  STUB_LOG="$CURRENT/docker.log"
  : >"$STUB_LOG"
}

reset_stub_env() {
  STUB_BUSY_BUILD=0
  STUB_FREE_GB=40
  STUB_BUSY_PORT=""
  STUB_ALL_PORTS_BUSY=0
  STUB_EXISTING_CONTAINER=0
  STUB_EXISTING_VOLUME=0
  STUB_EXISTING_NETWORK=0
  STUB_TEST_CONTAINER=0
  STUB_VOLUME_RM_FAIL=0
  STUB_BUN_FAIL=0
  STUB_SECURITY_BEFORE_RC=44
  STUB_SECURITY_AFTER_RC=44
  STUB_SECURITY_BEFORE_CDAT=""
  STUB_SECURITY_AFTER_CDAT=""
}

run_case() {
  local name=$1 expected=$2 code last report
  say "$name"
  HOME="$CURRENT/home" \
    PATH="$CURRENT/stubs:$PATH" \
    TURNO_ENSAIO_ENTREGAS="$CURRENT/entregas" \
    TURNO_ENSAIO_TIMEOUT=6 TURNO_ENSAIO_POLL=1 \
    TURNO_ENSAIO_HTTP_PORT=18765 TURNO_ENSAIO_FAIL_PORT=18766 \
    TURNO_ENSAIO_SUFFIX="$SUFFIX" \
    TURNO_ENSAIO_CONFIRMO_PARADOS="${CONFIRM:-1}" \
    STUB_LOG="$STUB_LOG" STUB_STATE="$CURRENT/stubstate" STUB_PROJECT="$PROJECT" \
    STUB_BUSY_BUILD="$STUB_BUSY_BUILD" STUB_FREE_GB="$STUB_FREE_GB" \
    STUB_BUSY_PORT="$STUB_BUSY_PORT" STUB_ALL_PORTS_BUSY="$STUB_ALL_PORTS_BUSY" \
    STUB_EXISTING_CONTAINER="$STUB_EXISTING_CONTAINER" \
    STUB_EXISTING_VOLUME="$STUB_EXISTING_VOLUME" \
    STUB_EXISTING_NETWORK="$STUB_EXISTING_NETWORK" \
    STUB_TEST_CONTAINER="$STUB_TEST_CONTAINER" \
    STUB_VOLUME_RM_FAIL="$STUB_VOLUME_RM_FAIL" STUB_BUN_FAIL="$STUB_BUN_FAIL" \
    STUB_SECURITY_BEFORE_RC="$STUB_SECURITY_BEFORE_RC" \
    STUB_SECURITY_AFTER_RC="$STUB_SECURITY_AFTER_RC" \
    STUB_SECURITY_BEFORE_CDAT="$STUB_SECURITY_BEFORE_CDAT" \
    STUB_SECURITY_AFTER_CDAT="$STUB_SECURITY_AFTER_CDAT" \
    bash "$SUBJECT" "$CURRENT/old.app" "$CURRENT/new.app" "$CURRENT/release" \
    >"$CURRENT/out" 2>&1
  code=$?
  last=$(tail -1 "$CURRENT/out")
  if [[ "$last" == "$expected"* ]]; then ok "$name: $last"; else
    bad "$name: esperava '$expected', veio '$last'"
    tail -15 "$CURRENT/out" | sed 's/^/     /'
  fi
  if [ "$code" = 0 ] && [[ "$expected" == APROVADO* ]]; then ok "$name: código 0"
  elif [ "$code" != 0 ] && [[ "$expected" == REPROVADO* ]]; then ok "$name: código $code"
  else bad "$name: código $code"; fi
  report=$(find "$CURRENT/entregas" -name relatorio.md -print -quit 2>/dev/null || true)
  check "$name: relatório escrito" "[ -n \"$report\" ] && grep -Fq '$expected' \"$report\""
  if [[ "$expected" == REPROVADO* ]] && [ "${SKIP_ABSENCE:-0}" = 0 ]; then
    check "$name: pasta de sucesso não ficou" "[ ! -e \"$CURRENT/home/TurnoEnsaio10-$SUFFIX\" ]"
    check "$name: pasta de falha não ficou" "[ ! -e \"$CURRENT/home/TurnoEnsaio10-$SUFFIX-falha\" ]"
  fi
}

# ---------------------------------------------------------------- aprovado
new_case
reset_stub_env
STUB_SECURITY_AFTER_RC=0 STUB_SECURITY_AFTER_CDAT=now \
  run_case "aprovado" "APROVADO"
check "aprovado: portas novas da cópia" "[ -f \"$CURRENT/stubstate/ports\" ] && grep -Fq '3701 3710' \"$CURRENT/stubstate/ports\" && grep -Fq '3801 3810' \"$CURRENT/stubstate/ports\""
ENVPRE="$CURRENT/stubstate/envpre"
check "aprovado: .env.pre-test não foi copiado" "[ \"$(cat "$ENVPRE")\" = absent ]"
check "aprovado: last-launched-root apontou para a cópia" \
  "grep -Fq 'TurnoEnsaio10-$SUFFIX' \"$CURRENT/stubstate/lastroot\""
check "aprovado: last-launched-root restaurado" \
  "grep -Fq '/sentinel/root' \"$CURRENT/home/Library/Application Support/app.turno.desktop.ensaio/last-launched-root.json\""
check "aprovado: chaveiro criado nesta rodada apagado" \
  "grep -Fq 'security delete-generic-password' \"$STUB_LOG\""
check "aprovado: capturas escritas" \
  "[ -e \"$CURRENT/entregas/$(date +%Y-%m-%d)/1.1.0-beta.10-ensaio/01-inicio.png\" ]"
check "aprovado: report diz que nada sobrou" \
  "grep -Fq 'Cópias: removidas' \"$CURRENT/entregas/$(date +%Y-%m-%d)/1.1.0-beta.10-ensaio/relatorio.md\""

# ---------------------------------------------------------------- posse
new_case
reset_stub_env
mkdir -p "$CURRENT/home/TurnoEnsaio10" "$CURRENT/home/TurnoEnsaio10-$SUFFIX"
: >"$CURRENT/home/TurnoEnsaio10/sentinel"
: >"$CURRENT/home/TurnoEnsaio10-$SUFFIX/sentinel"
SKIP_ABSENCE=1 run_case "copia-existente" "REPROVADO: copia-existente"
check "copia-existente: pasta antiga intacta" "[ -f \"$CURRENT/home/TurnoEnsaio10/sentinel\" ]"
check "copia-existente: pasta da rodada intacta" "[ -f \"$CURRENT/home/TurnoEnsaio10-$SUFFIX/sentinel\" ]"
check "copia-existente: nada de docker rm" "! grep -Fq 'docker rm ' \"$STUB_LOG\""
check "copia-existente: nada de volume rm" "! grep -Fq 'docker volume rm' \"$STUB_LOG\""

new_case
reset_stub_env
STUB_FREE_GB=10 run_case "disco" "REPROVADO: disco"
check "disco: nada de docker rm" "! grep -Fq 'docker rm ' \"$STUB_LOG\""
check "disco: nada de volume rm" "! grep -Fq 'docker volume rm' \"$STUB_LOG\""

new_case
reset_stub_env
STUB_EXISTING_CONTAINER=1 run_case "projeto-existente" "REPROVADO: projeto-existente"
check "projeto-existente: nada de docker rm" "! grep -Fq 'docker rm ' \"$STUB_LOG\""

new_case
reset_stub_env
STUB_EXISTING_VOLUME=1 run_case "volume-existente" "REPROVADO: projeto-existente"
check "volume-existente: nada de volume rm" "! grep -Fq 'docker volume rm' \"$STUB_LOG\""

# ---------------------------------------------------------------- chaveiro
new_case
reset_stub_env
STUB_SECURITY_BEFORE_RC=1 run_case "chaveiro-erro" "REPROVADO: chaveiro"
check "chaveiro-erro: não apagou" "! grep -Fq 'security delete-generic-password' \"$STUB_LOG\""

new_case
reset_stub_env
STUB_SECURITY_BEFORE_RC=44 STUB_SECURITY_AFTER_RC=0 \
  STUB_SECURITY_AFTER_CDAT="20200101000000Z" run_case "chaveiro-antigo" "APROVADO"
check "chaveiro-antigo: preservado" "! grep -Fq 'security delete-generic-password' \"$STUB_LOG\""
check "chaveiro-antigo: report diz preservada" \
  "grep -Fq 'data de criação' \"$CURRENT/entregas/$(date +%Y-%m-%d)/1.1.0-beta.10-ensaio/relatorio.md\""

# ---------------------------------------------------------------- confirmação e ambiente
new_case
reset_stub_env
CONFIRM=none run_case "confirmacao" "REPROVADO: ambiente"
check "confirmacao: nada copiado" "[ ! -e \"$CURRENT/home/TurnoEnsaio10-$SUFFIX\" ]"

new_case
reset_stub_env
STUB_TEST_CONTAINER=1 run_case "container-de-teste" "REPROVADO: ambiente"
check "container-de-teste: nada copiado" "[ ! -e \"$CURRENT/home/TurnoEnsaio10-$SUFFIX\" ]"

new_case
reset_stub_env
STUB_BUSY_BUILD=1 run_case "colega-build" "REPROVADO: ambiente"

# ---------------------------------------------------------------- falhas no ensaio
new_case
reset_stub_env
old_app "$CURRENT/old.app" 0
run_case "app-antigo" "REPROVADO: app-antigo"
check "app-antigo: cópia removida" "[ ! -e \"$CURRENT/home/TurnoEnsaio10-$SUFFIX\" ]"
check "app-antigo: volume removido" "grep -Fq 'docker volume rm' \"$STUB_LOG\""

new_case
reset_stub_env
new_app "$CURRENT/new.app" silent
run_case "atualizacao" "REPROVADO: atualizacao"
check "atualizacao: cópia removida" "[ ! -e \"$CURRENT/home/TurnoEnsaio10-$SUFFIX\" ]"

new_case
reset_stub_env
STUB_BUN_FAIL=1 run_case "prova-ui" "REPROVADO: prova-ui"

new_case
reset_stub_env
new_app "$CURRENT/new.app" stayed-but-new
run_case "volta" "REPROVADO: volta"

new_case "aprovado com sobra"
STUB_VOLUME_RM_FAIL=1 run_case "aprovado com sobra" "REPROVADO: limpeza"
check "aprovado: a primeira cópia para antes da segunda" "grep -Fq 'docker stop' \"$STUB_LOG\""
new_case
reset_stub_env
new_app "$CURRENT/new.app" silent
STUB_VOLUME_RM_FAIL=1 run_case "limpeza-parcial" "REPROVADO: atualizacao"
check "limpeza-parcial: report diz que sobrou" \
  "grep -Fq 'SOBRARAM' \"$CURRENT/entregas/$(date +%Y-%m-%d)/1.1.0-beta.10-ensaio/relatorio.md\""

printf '\n%d ok, %d falhas\n' "$PASSED" "$FAILED"
[ "$FAILED" = 0 ]
