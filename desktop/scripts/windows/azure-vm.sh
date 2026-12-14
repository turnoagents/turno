#!/usr/bin/env bash
# Ciclo da VM Windows de teste: up | run | down | status.
#
# Sem RDP e sem Windows App: tudo por `az vm run-command` e pela sessão autologon da `turnotest`.
# `run` desaloca a VM num trap, mesmo quando um passo falha, e confere o PowerState no fim.
set -euo pipefail

AZ_RG="${AZ_RG:-TURNO-BETA}"
AZ_VM="${AZ_VM:-turno-win11}"
AZ_STORAGE="${AZ_STORAGE:-turnobetabuild26111}"
AZ_CONTAINER="${AZ_CONTAINER:-build}"
BETA_VERSION="${BETA_VERSION:-}"
INSTALLER="${INSTALLER:-}"
EVIDENCE_DIR="${EVIDENCE_DIR:-$PWD/bateria-evidencias}"
REMOTE_ROOT="C:\\turno-build"
BLOB_PREFIX="${BLOB_PREFIX:-windows/${BETA_VERSION:-dev}}"

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"

die() { printf 'erro: %s\n' "$*" >&2; exit 1; }
say() { printf '==> %s\n' "$*"; }

need_az() { command -v az >/dev/null || die "az não está no PATH"; az account show >/dev/null 2>&1 || die "az não está autenticado"; }

power_state() {
  az vm get-instance-view -g "$AZ_RG" -n "$AZ_VM" \
    --query 'instanceView.statuses[?starts_with(code,`PowerState/`)] | [0].displayStatus' -o tsv 2>/dev/null || true
}

wait_power() {
  local want="$1" limit="${2:-60}" i
  for i in $(seq 1 "$limit"); do
    [[ "$(power_state)" == *"$want"* ]] && return 0
    sleep 5
  done
  return 1
}

ensure_shutdown() {
  local status time
  status="$(az resource show -g "$AZ_RG" --resource-type Microsoft.DevTestLab/schedules \
    --name "shutdown-computevm-$AZ_VM" --query 'properties.status' -o tsv 2>/dev/null || true)"
  time="$(az resource show -g "$AZ_RG" --resource-type Microsoft.DevTestLab/schedules \
    --name "shutdown-computevm-$AZ_VM" --query 'properties.dailyRecurrence.time' -o tsv 2>/dev/null || true)"
  [[ -n "$status" ]] || die "auto-shutdown do ARM não encontrado para $AZ_VM"
  [[ "$status" == "Enabled" ]] || die "auto-shutdown do ARM está '$status', não Enabled"
  say "auto-shutdown ARM: Enabled, $time UTC"
}

deallocate() {
  say "desalocando $AZ_VM"
  az vm deallocate -g "$AZ_RG" -n "$AZ_VM" -o none 2>/dev/null || true
  if wait_power deallocated 60; then
    say "VM deallocated (conferido)"
  else
    printf 'AVISO: a VM não confirmou deallocated; estado=%s\n' "$(power_state)" >&2
    return 1
  fi
}

run_ps() { # run_ps <arquivo.ps1>
  az vm run-command invoke -g "$AZ_RG" -n "$AZ_VM" \
    --command-id RunPowerShellScript --scripts @"$1" \
    --query 'value[].message' -o tsv
}

ps_quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; }

# Prepara um script temporário com as variáveis de ambiente que o prep-vm.ps1 lê.
prep_script() { # prep_script <mode> <saida>
  local mode="$1" out="$2"
  {
    printf '$env:PREP_MODE = %s\n' "$(ps_quote "$mode")"
    printf '$env:PREP_EMAIL = %s\n' "$(ps_quote "${TURNO_BETA_TEST_EMAIL:-}")"
    printf '$env:PREP_PASSWORD = %s\n' "$(ps_quote "${TURNO_BETA_TEST_PASSWORD:-}")"
    printf '$env:PREP_INSTALLER_URL = %s\n' "$(ps_quote "${INSTALLER_URL:-}")"
    printf '$env:PREP_VERSION = %s\n' "$(ps_quote "${BETA_VERSION:-}")"
    printf '$env:PREP_BLOB_BASE = %s\n' "$(ps_quote "${BLOB_BASE:-}")"
    cat "$HERE/prep-vm.ps1"
  } >"$out"
}

upload_blob() { # upload_blob <arquivo> <nome>
  local file="$1" name="$2" key
  if az storage blob upload --account-name "$AZ_STORAGE" --container-name "$AZ_CONTAINER" \
      --name "$name" --file "$file" --auth-mode login --overwrite -o none 2>/dev/null; then
    return 0
  fi
  key="$(az storage account keys list -n "$AZ_STORAGE" -g "$AZ_RG" --query '[0].value' -o tsv)"
  az storage blob upload --account-name "$AZ_STORAGE" --account-key "$key" \
    --container-name "$AZ_CONTAINER" --name "$name" --file "$file" --overwrite -o none
}

download_blob() { # download_blob <nome> <arquivo>
  local name="$1" file="$2" key
  if az storage blob download --account-name "$AZ_STORAGE" --container-name "$AZ_CONTAINER" \
      --name "$name" --file "$file" --auth-mode login --overwrite -o none 2>/dev/null; then
    return 0
  fi
  key="$(az storage account keys list -n "$AZ_STORAGE" -g "$AZ_RG" --query '[0].value' -o tsv)"
  az storage blob download --account-name "$AZ_STORAGE" --account-key "$key" \
    --container-name "$AZ_CONTAINER" --name "$name" --file "$file" --overwrite -o none
}

cmd_up() {
  need_az
  ensure_shutdown
  local ok=0
  trap '[[ $ok == 1 ]] || deallocate || true' EXIT
  say "subindo $AZ_VM"
  az vm start -g "$AZ_RG" -n "$AZ_VM" -o none
  wait_power running 120 || die "a VM não chegou a running"
  say "VM running; armando autologon e Edge/CDP"
  local tmp; tmp="$(mktemp)"
  prep_script prepare "$tmp"
  run_ps "$tmp" || true   # o prepare reinicia a VM e derruba o run-command
  rm -f "$tmp"
  wait_power running 120 || true
  local i
  for i in $(seq 1 60); do
    if az vm run-command invoke -g "$AZ_RG" -n "$AZ_VM" --command-id RunPowerShellScript \
        --scripts 'query user 2>&1' --query 'value[0].message' -o tsv 2>/dev/null | grep -q turnotest; then
      say "sessão turnotest ativa"
      ok=1; trap - EXIT
      return 0
    fi
    sleep 5
  done
  die "a sessão turnotest não apareceu; veja o log do autologon"
}

cmd_run() {
  need_az
  [[ -n "$BETA_VERSION" ]] || die "exporte BETA_VERSION (ex.: 1.1.0-beta.15)"
  [[ -f "$INSTALLER" ]] || die "exporte INSTALLER com o caminho do Turno_*_x64-setup.exe"
  [[ "$(power_state)" == *running* ]] || die "rode 'azure-vm.sh up' antes"
  mkdir -p "$EVIDENCE_DIR"
  trap 'deallocate || true' EXIT

  # A conta de teste é opcional quando o app já está logado; o prep-vm.ps1 decide.
  INSTALLER_URL="https://${AZ_STORAGE}.blob.core.windows.net/${AZ_CONTAINER}/${BLOB_PREFIX}/$(basename "$INSTALLER")"
  BLOB_BASE="https://${AZ_STORAGE}.blob.core.windows.net/${AZ_CONTAINER}/${BLOB_PREFIX}"
  INSTALLER_URL="${BLOB_BASE}/$(basename "$INSTALLER")"
  say "enviando instalador para $INSTALLER_URL"
  upload_blob "$INSTALLER" "${BLOB_PREFIX}/$(basename "$INSTALLER")"
  say "enviando scripts de apoio"
  for f in "$HERE"/support/*; do
    if [[ -f "$f" ]]; then upload_blob "$f" "${BLOB_PREFIX}/support/$(basename "$f")"; fi
  done
  upload_blob "$HERE/bateria.mjs" "${BLOB_PREFIX}/bateria.mjs"

  local tmp
  tmp="$(mktemp)"; prep_script install "$tmp"; run_ps "$tmp"; rm -f "$tmp"

  if [[ -n "${TURNO_BETA_TEST_EMAIL:-}" && -n "${TURNO_BETA_TEST_PASSWORD:-}" ]]; then
    tmp="$(mktemp)"; prep_script login "$tmp"; run_ps "$tmp"; rm -f "$tmp"
  else
    say "sem TURNO_BETA_TEST_EMAIL/PASSWORD: pulando o login (o app precisa já estar logado)"
  fi

  say "rodando bateria.mjs na VM"
  tmp="$(mktemp)"
  {
    printf '$env:PREP_MODE = %s\n' "$(ps_quote battery)"
    printf '$env:PREP_VERSION = %s\n' "$(ps_quote "$BETA_VERSION")"
    printf '$env:PREP_BLOB_BASE = %s\n' "$(ps_quote "$BLOB_BASE")"
    cat "$HERE/prep-vm.ps1"
  } >"$tmp"
  run_ps "$tmp" | tee "$EVIDENCE_DIR/bateria-saida.txt"
  rm -f "$tmp"

  say "baixando evidências"
  local zip="$EVIDENCE_DIR/bateria-${BETA_VERSION}.zip"
  download_blob "${BLOB_PREFIX}/bateria-${BETA_VERSION}.zip" "$zip"
  (cd "$EVIDENCE_DIR" && unzip -o "$(basename "$zip")" >/dev/null)
  say "evidências em $EVIDENCE_DIR"

  deallocate
  trap - EXIT
}

cmd_down() { need_az; deallocate; }

cmd_status() {
  need_az
  printf 'vm=%s\npower=%s\n' "$AZ_VM" "$(power_state)"
  az resource show -g "$AZ_RG" --resource-type Microsoft.DevTestLab/schedules \
    --name "shutdown-computevm-$AZ_VM" \
    --query '[properties.status, properties.dailyRecurrence.time]' -o tsv 2>/dev/null || true
}

case "${1:-}" in
  up) cmd_up ;;
  run) cmd_run ;;
  down) cmd_down ;;
  status) cmd_status ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
