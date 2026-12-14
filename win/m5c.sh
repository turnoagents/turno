#!/usr/bin/env bash
#
# The M5c side of WIN-1, inside WSL2.
#
#   win/m5c.sh setup    create the dedicated HOME/CLAUDE_CONFIG_DIR and the login wrappers
#   win/m5c.sh login    sign in to Claude Code; writes .credentials.json with mode 0600
#   win/m5c.sh status   print `claude auth status --json`
#   win/m5c.sh fake     the offline M5c proof (fake ACP; no account, no quota)
#   win/m5c.sh real     the real-account proof; refuses unless M5C_REAL_APPROVED=1
#   win/m5c.sh stack    run the local OpenBot stack (server, agent-computer, ...)
#   win/m5c.sh stop     stop that stack, using its own Compose project
#
# The real proof needs the CEO's/Atlas's explicit approval. The guard is deliberate:
# accidentally running it spends the account's quota. The fake proof is the default.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M5C_HOME="${OPENBOT_M5C_HOME:-$HOME/.openbot/m5c}"
AUTH_DIR="$M5C_HOME/claude-code-auth"
CLEAN_HOME="$M5C_HOME/claude-code-home"
HERMES_SOURCE="${M5C_HERMES_SOURCE:-$HOME/.hermes/hermes-agent}"

die() {
  printf 'win/m5c.sh: %s\n' "$*" >&2
  exit 1
}

find_claude() {
  if [ -n "${M5C_CLAUDE_BIN:-}" ] && [ -x "$M5C_CLAUDE_BIN" ]; then
    printf '%s' "$M5C_CLAUDE_BIN"
    return
  fi
  local found
  found="$(command -v claude || true)"
  if [ -n "$found" ]; then
    printf '%s' "$found"
    return
  fi
  if [ -x "$HOME/.local/bin/claude" ]; then
    printf '%s' "$HOME/.local/bin/claude"
    return
  fi
  return 1
}

find_hermes_python() {
  if [ -n "${M5C_HERMES_PYTHON:-}" ] && [ -x "$M5C_HERMES_PYTHON" ]; then
    printf '%s' "$M5C_HERMES_PYTHON"
    return
  fi
  local found
  found="$(find "$HOME/.hermes/installs" -type f -path '*/venv/bin/python' 2>/dev/null | head -n 1 || true)"
  if [ -n "$found" ] && [ -x "$found" ]; then
    printf '%s' "$found"
    return
  fi
  return 1
}

write_wrapper() {
  local path="$1"
  shift
  printf '%s\n' '#!/bin/sh' "$@" > "$path"
  chmod 700 "$path"
}

setup() {
  local claude
  claude="$(find_claude)" || die "claude not found on PATH; run win/bootstrap-wsl.sh or set M5C_CLAUDE_BIN"
  umask 077
  mkdir -p "$M5C_HOME" "$AUTH_DIR" "$CLEAN_HOME" "$M5C_HOME/bin"
  chmod 700 "$M5C_HOME" "$AUTH_DIR" "$CLEAN_HOME" "$M5C_HOME/bin"

  write_wrapper "$M5C_HOME/bin/claude" \
    "export HOME=\"$CLEAN_HOME\"" \
    "export CLAUDE_CONFIG_DIR=\"$AUTH_DIR\"" \
    "exec \"$claude\" \"\$@\""
  write_wrapper "$M5C_HOME/bin/login" \
    "export HOME=\"$CLEAN_HOME\"" \
    "export CLAUDE_CONFIG_DIR=\"$AUTH_DIR\"" \
    "exec \"$M5C_HOME/bin/claude\" auth login \"\$@\""
  write_wrapper "$M5C_HOME/bin/status" \
    "export HOME=\"$CLEAN_HOME\"" \
    "export CLAUDE_CONFIG_DIR=\"$AUTH_DIR\"" \
    "exec \"$M5C_HOME/bin/claude\" auth status \"\$@\""

  printf 'M5c home: %s\n' "$M5C_HOME"
  printf 'CLAUDE_CONFIG_DIR: %s (0700)\n' "$AUTH_DIR"
  printf 'HOME for Claude: %s (0700)\n' "$CLEAN_HOME"
  printf 'Claude binary: %s\n' "$claude"
}

login() {
  setup
  "$M5C_HOME/bin/login" "$@"
  if [ -f "$AUTH_DIR/.credentials.json" ]; then
    chmod 600 "$AUTH_DIR/.credentials.json"
  fi
  "$M5C_HOME/bin/status" --json || true
}

status() {
  setup >/dev/null
  "$M5C_HOME/bin/status" "$@"
}

fake() {
  setup >/dev/null
  command -v bun >/dev/null 2>&1 || die "bun not found; run win/bootstrap-wsl.sh"
  local python claude
  python="$(find_hermes_python)" || die "Hermes Python not found; run win/bootstrap-wsl.sh or set M5C_HERMES_PYTHON"
  claude="$(find_claude)" || die "claude not found; run win/bootstrap-wsl.sh or set M5C_CLAUDE_BIN"
  [ -d "$HERMES_SOURCE" ] || die "Hermes source not found at $HERMES_SOURCE; run win/bootstrap-wsl.sh"
  local evidence="${M5C_EVIDENCE:-$M5C_HOME/proof-fake.json}"
  M5C_HOME="$M5C_HOME" \
  M5C_HERMES_SOURCE="$HERMES_SOURCE" \
  M5C_HERMES_PYTHON="$python" \
  M5C_CLAUDE_EXECUTABLE="$claude" \
  M5C_EVIDENCE="$evidence" \
    bun "$ROOT/server/scripts/hermes-m5c-proof.ts"
}

real() {
  [ "${M5C_REAL_APPROVED:-}" = "1" ] || die "real proof is blocked: get Atlas's OK and run M5C_REAL_APPROVED=1 win/m5c.sh real"
  setup >/dev/null
  command -v bun >/dev/null 2>&1 || die "bun not found; run win/bootstrap-wsl.sh"
  local python claude
  python="$(find_hermes_python)" || die "Hermes Python not found; run win/bootstrap-wsl.sh or set M5C_HERMES_PYTHON"
  [ -d "$HERMES_SOURCE" ] || die "Hermes source not found at $HERMES_SOURCE"
  [ -n "${M5C_DATABASE_URL:-}" ] || die "set M5C_DATABASE_URL to the nexus_m5c_real database"
  case "$M5C_DATABASE_URL" in
    postgres://*@127.0.0.1:55433/nexus_m5c_real) ;;
    *) die "M5C_DATABASE_URL must be exactly nexus_m5c_real on 127.0.0.1:55433" ;;
  esac
  [ -n "${M5C_PACKAGE:-}" ] || die "set M5C_PACKAGE to the M5c proof package directory"
  [ -d "$M5C_PACKAGE" ] || die "M5C_PACKAGE is not a directory: $M5C_PACKAGE"
  local package_real vertical_id bot_id
  package_real="$(cd "$M5C_PACKAGE" && pwd -P)" || die "cannot resolve M5C_PACKAGE: $M5C_PACKAGE"
  case "$package_real" in
    "$ROOT"/examples/*)
      die "M5C_PACKAGE points at the repository demo ($package_real); use the proof package"
      ;;
  esac
  [ -f "$package_real/agents.yaml" ] || die "M5C_PACKAGE has no agents.yaml: $package_real"
  [ -f "$package_real/vertical.yaml" ] || die "M5C_PACKAGE has no vertical.yaml: $package_real"
  vertical_id="$(sed -n 's/^[[:space:]]*id:[[:space:]]*//p' "$package_real/vertical.yaml" | head -1)"
  bot_id="$(sed -n 's/^[[:space:]]*bot_id:[[:space:]]*//p' "$package_real/vertical.yaml" | head -1)"
  [ "$vertical_id" = "revenda" ] || die "M5C_PACKAGE vertical.yaml must say id: revenda (got '$vertical_id')"
  [ "$bot_id" = "hermes" ] || die "M5C_PACKAGE vertical.yaml must say bot_id: hermes (got '$bot_id'); the demo package points at revenda-followup"
  grep -Eq '^[[:space:]]*-[[:space:]]*id:[[:space:]]*hermes[[:space:]]*$' "$package_real/agents.yaml" ||
    die "M5C_PACKAGE agents.yaml has no 'id: hermes' agent"
  command -v jq >/dev/null 2>&1 || die "jq not found; run win/bootstrap-wsl.sh"
  jq -e 'type == "array" and length > 0' "$package_real/leads.json" >/dev/null 2>&1 ||
    die "M5C_PACKAGE needs a non-empty leads.json array: $package_real/leads.json"
  claude="$(find_claude)" || die "claude not found; run win/bootstrap-wsl.sh or set M5C_CLAUDE_BIN"
  printf 'Approved real proof: database=nexus_m5c_real package=%s vertical=%s bot=%s leads=%s\n' \
    "$package_real" "$vertical_id" "$bot_id" "$(jq 'length' "$package_real/leads.json")"
  mkdir -p "$M5C_HOME/logs"
  M5C_HOME="$M5C_HOME" \
  M5C_HERMES_SOURCE="$HERMES_SOURCE" \
  M5C_HERMES_PYTHON="$python" \
  M5C_CLAUDE_EXECUTABLE="$claude" \
  M5C_DATABASE_URL="$M5C_DATABASE_URL" \
  M5C_PACKAGE="$M5C_PACKAGE" \
  M5C_LOGS="$M5C_HOME/logs" \
  M5C_EVIDENCE="$M5C_HOME/proof-real.json" \
    bun "$ROOT/server/scripts/hermes-m5c-real.ts"
}

# One Compose project for WIN-1, so a tester's `stop` cannot take down the demo's
# compose services. `scripts/stop.sh` also stops the host app/server it finds.
COMPOSE_PROJECT="${OPENBOT_WIN1_COMPOSE_PROJECT:-openbot-win1}"

stack() {
  export COMPOSE_PROJECT_NAME="$COMPOSE_PROJECT"
  exec bash "$ROOT/scripts/start.sh" "$@"
}

stop() {
  export COMPOSE_PROJECT_NAME="$COMPOSE_PROJECT"
  exec bash "$ROOT/scripts/stop.sh" "$@"
}

case "${1:-}" in
  setup) setup ;;
  login) shift; login "$@" ;;
  status) shift; status "$@" ;;
  fake) shift; fake "$@" ;;
  real) shift; real "$@" ;;
  stack) shift; stack "$@" ;;
  stop) shift; stop "$@" ;;
  ""|-h|--help)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  *) die "unknown command '$1'; use setup, login, status, fake, real, stack or stop" ;;
esac
