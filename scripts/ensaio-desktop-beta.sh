#!/usr/bin/env bash
# The beta desktop rehearsal, in one script (#483, v2).
#
#   TURNO_ENSAIO_CONFIRMO_PARADOS=1 \
#   scripts/ensaio-desktop-beta.sh <app-antigo> <app-novo> <release-dir>
#
# `app-antigo` and `app-novo` are the .app bundles of the two rehearsal builds (identifier
# `app.turno.desktop.ensaio`). `release-dir` is the local release tree of the NEW version: `latest`,
# `releases/download/<tag>/container-images.json` and `archive/refs/tags/<tag>.tar.gz`.
#
# WHAT IT PROVES, in order:
#   1. a copy of the real installation starts on the old version (`Turno is ready`), on its own
#      ports, with a coherent copy of the database;
#   2. the new app moves that copy to the new version (`moved from vX to vY`), with the local
#      server healthy and the app page answering;
#   3. `/api/me`, Início, a new conversation and Settings › AI accounts open in a browser
#      (Playwright), with screenshots and a failure on the app's error screen or page errors;
#   4. a second copy, with a release whose server digest does not exist, stays on the old version
#      (`stayed from vX to vY`), comes back healthy and opens the same screens as step 3;
#   5. everything the run created — app processes, containers, networks, volumes, the keychain
#      entry, the last-launched-root pointer and both copies — is removed, even when a step fails.
#
# OWNERSHIP. The copy folder and the Compose project get a per-run suffix, and every path, volume,
# network and container is recorded only after the run created it. A pre-existing
# `~/TurnoEnsaio10`, `turno-ensaio10_*` or any other project is refused before anything is created
# and never enters the cleanup.
#
# PORTS. The real `.env` is not reused: the seven host ports are rewritten to free ones in a block
# per copy (success and failure), and the run proves the server port is published by a container
# labelled with the copy's project.
#
# DATABASE. The Postgres volume is not copied live. A `pg_dump` of the running source database is
# taken into a custom-format file, the copy's Postgres service is raised, and the dump is restored
# there. The source database is only read; it is never stopped or changed.
#
# The Mac's screen may be locked from the update onward: the new app starts the whole first run
# from its native `.setup` with `TURNO_ENSAIO_AUTOSTART=1` (a compile-time feature, #483). An old
# app built before #483 has no such trigger, so it must be launched once with the screen unlocked;
# the script says so in the verdict instead of waiting forever.
#
# It never presses "Sair": the keychain entry is shared with the real app (PLAYBOOK 22/11), so the
# app processes are stopped, never signed out.
#
# Exit: 0 with APROVADO, 1 with REPROVADO: <passo>. Nothing else is printed as the last line.
#
# Env: TURNO_ENSAIO_CONFIRMO_PARADOS=1 (required), TURNO_ENSAIO_SOURCE (default ~/Turno),
# TURNO_ENSAIO_ENTREGAS, TURNO_ENSAIO_TIMEOUT (1800 s), TURNO_ENSAIO_POLL (2 s),
# TURNO_ENSAIO_HTTP_PORT, TURNO_ENSAIO_FAIL_PORT, TURNO_ENSAIO_SUFFIX (tests only).
set -euo pipefail

usage() {
  sed -n '2,43p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}
[ $# -eq 3 ] || usage
APP_OLD=$(cd "$1" && pwd) || { echo "REPROVADO: apps (app-antigo não existe)" >&2; exit 1; }
APP_NEW=$(cd "$2" && pwd) || { echo "REPROVADO: apps (app-novo não existe)" >&2; exit 1; }
RELEASE=$(cd "$3" && pwd) || { echo "REPROVADO: release (pasta não existe)" >&2; exit 1; }

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
HOME_DIR=${HOME:?}
SOURCE=${TURNO_ENSAIO_SOURCE:-$HOME_DIR/Turno}
TIMEOUT=${TURNO_ENSAIO_TIMEOUT:-1800}
POLL=${TURNO_ENSAIO_POLL:-2}
DATE=$(date +%Y-%m-%d)
IDENTIFIER=app.turno.desktop.ensaio
LOG="$HOME_DIR/Library/Logs/$IDENTIFIER/openbot-desktop.log"
CONFIG_DIR="$HOME_DIR/Library/Application Support/$IDENTIFIER"
LAST_ROOT_FILE="$CONFIG_DIR/last-launched-root.json"
RUN_SUFFIX=${TURNO_ENSAIO_SUFFIX:-$(date +%Y%m%d-%H%M%S)-$$}
RUN_START_UTC=$(date -u +%Y%m%d%H%M%S)
case "$RUN_SUFFIX" in
  *[!a-z0-9-]*|'') echo "REPROVADO: ambiente (TURNO_ENSAIO_SUFFIX só aceita a-z, 0-9 e -)" >&2; exit 1 ;;
esac

say() { printf '\n== %s\n' "$*"; }
fail() { VERDICT="REPROVADO: $1"; exit 1; }

# Every failure that is not the script saying so itself still ends in a verdict.
trap 'fail "erro em: $BASH_COMMAND"' ERR

# The report goes beside the team's other rehearsals. A worktree has its own root, so the main
# checkout is found through the common .git directory, never by a hard-coded user path.
entregas_default() {
  local common main
  common=$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  if [ -n "$common" ]; then
    main=$(cd "$(dirname "$common")" && pwd)
    if [ -d "$main/../turno/entregas" ]; then
      (cd "$main/../turno/entregas" && pwd)
      return
    fi
  fi
  printf '%s\n' "$ROOT/entregas"
}
ENTREGAS=${TURNO_ENSAIO_ENTREGAS:-$(entregas_default)}

WORK=""
REPORT_DIR=""
VERDICT=""
APP_PID=""
HTTP_PIDS=()
LAST_LOG_FROM=0
OLD_VER=""
NEW_VER=""
SRC_PROJECT=""
SOURCE_PG_PORT=""
OLD_COPY=""
FAIL_COPY=""
OLD_PROJECT=""
FAIL_PROJECT=""
OWNED_COPIES=()
OWNED_PROJECTS=()
LEFTOVER_COPIES=()
LEFTOVER_VOLUMES=()
LAST_ROOT_EXISTED=0
LAST_ROOT_BEFORE=""
LAST_ROOT_TOUCHED=0
KEYCHAIN_STATE=unknown
KEYCHAIN_NOTE="nenhuma entrada nova"
CLEANED_CONTAINERS=0
CLEANED_VOLUMES=0
CLEANED_NETWORKS=0
UPDATE_SECONDS=""
FAILURE_SECONDS=""
UI_NOTE="não rodou"
APP_PORT=""

plist() {
  /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null | tr -d '\r'
}
app_exec() { plist "$1" CFBundleExecutable; }
installed_version() {
  sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"v\{0,1\}\([^"]*\)".*/\1/p' \
    "$1/.openbot-deployment" 2>/dev/null | head -1
}
env_value() {
  awk -F= -v key="$2" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' "$1" 2>/dev/null
}
log_bytes() {
  if [ -f "$1" ]; then wc -c <"$1" | tr -d ' '; else echo 0; fi
}
wait_log() {
  local file=$1 literal=$2 from=$3 seconds=$4 pid=$5
  local deadline=$((SECONDS + seconds))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if [ -f "$file" ] && tail -c "+$((from + 1))" "$file" 2>/dev/null | grep -Fq "$literal"; then
      return 0
    fi
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
      return 1
    fi
    sleep "$POLL"
  done
  return 1
}
wait_url() {
  local url=$1 seconds=$2
  local deadline=$((SECONDS + seconds))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then return 0; fi
    sleep "$POLL"
  done
  return 1
}
port_free() {
  local port=$1
  ! lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | grep -q .
}
pick_port() {
  local port=$1
  local limit=$((port + 40))
  while [ "$port" -lt "$limit" ]; do
    if port_free "$port"; then echo "$port"; return 0; fi
    port=$((port + 1))
  done
  return 1
}
volume_is_ours() {
  case "$1" in "$2"_*) return 0 ;; *) return 1 ;; esac
}
project_volumes() {
  local project=$1 volume
  docker volume ls -q 2>/dev/null | while read -r volume; do
    volume_is_ours "$volume" "$project" && printf '%s\n' "$volume"
  done
}
project_containers() {
  docker ps -aq --filter "label=com.docker.compose.project=$1" 2>/dev/null
}
project_networks() {
  docker network ls -q --filter "label=com.docker.compose.project=$1" 2>/dev/null
}
assert_copy_free() {
  [ ! -e "$1" ] || fail "copia-existente ($1 já existe; não é desta rodada)"
}
assert_project_free() {
  local project=$1
  [ -z "$(project_containers "$project")" ] ||
    fail "projeto-existente ($project já tem containers)"
  [ -z "$(project_volumes "$project")" ] ||
    fail "projeto-existente ($project já tem volumes)"
  [ -z "$(project_networks "$project")" ] ||
    fail "projeto-existente ($project já tem redes)"
  if docker network ls --format '{{.Name}}' 2>/dev/null | grep -Fxq "${project}_default"; then
    fail "projeto-existente (${project}_default já existe)"
  fi
}
stop_app() {
  local pid=${APP_PID:-}
  [ -n "$pid" ] || return 0
  kill -TERM "$pid" 2>/dev/null || true
  local i=0
  while [ "$i" -lt 20 ] && kill -0 "$pid" 2>/dev/null; do
    sleep 0.2
    i=$((i + 1))
  done
  kill -KILL "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  APP_PID=""
}

launch_app() {
  local app=$1 root=$2 release_url=$3 label=$4
  local exe out
  exe="$app/Contents/MacOS/$(app_exec "$app")"
  [ -x "$exe" ] || fail "app-executavel ($label)"
  out="$WORK/$label.out"
  LAST_LOG_FROM=$(log_bytes "$LOG")
  (
    export TURNO_DESKTOP_ROOT="$root"
    export TURNO_RELEASE_SOURCE="$release_url"
    export TURNO_ENSAIO_AUTOSTART=1
    exec "$exe"
  ) >>"$out" 2>&1 &
  APP_PID=$!
}

start_http() {
  local dir=$1 port=$2 name=$3
  (
    cd "$dir"
    exec python3 -m http.server "$port" --bind 127.0.0.1
  ) >"$WORK/$name.http.log" 2>&1 &
  HTTP_PIDS+=("$!")
  wait_url "http://127.0.0.1:$port/latest" 30 || fail "release-servidor ($name)"
}

set_env_key() {
  local file=$1 key=$2 value=$3
  awk -v key="$key" -v value="$value" '
    BEGIN { done = 0 }
    index($0, key "=") == 1 { print key "=" value; done = 1; next }
    { print }
    END { if (!done) print key "=" value }
  ' "$file" >"$file.tmp" && mv "$file.tmp" "$file"
}

set_copy_ports() {
  local copy=$1 app=$2 server=$3 postgres=$4 computer=$5 bot=$6 langgraph=$7 supervisor=$8
  local file="$copy/.env" url new
  set_env_key "$file" APP_PORT "$app"
  set_env_key "$file" SERVER_PORT "$server"
  set_env_key "$file" POSTGRES_PORT "$postgres"
  set_env_key "$file" COMPUTER_PORT "$computer"
  set_env_key "$file" BOT_PORT "$bot"
  set_env_key "$file" LANGGRAPH_PORT "$langgraph"
  set_env_key "$file" SUPERVISOR_PORT "$supervisor"
  set_env_key "$file" OPENBOT_PUBLIC_URL "http://127.0.0.1:$app"
  url=$(env_value "$file" DATABASE_URL)
  if [ -n "$url" ]; then
    new=$(printf '%s' "$url" | sed -E "s#(://[^@]*@[^:/]+:)[0-9]+#\\1$postgres#")
    set_env_key "$file" DATABASE_URL "$new"
  fi
}

find_port_base() {
  local base=$1 offset candidate port ok
  for offset in 0 100 200 300 400 500; do
    candidate=$((base + offset))
    ok=1
    for port in "$candidate" $((candidate - 9)) $((candidate + 2042)) \
      $((candidate + 1000)) $((candidate + 1010)) $((candidate + 1011)) $((candidate + 1040)); do
      port_free "$port" || { ok=0; break; }
    done
    if [ "$ok" = 1 ]; then echo "$candidate"; return 0; fi
  done
  return 1
}

verify_owned_port() {
  local project=$1 port=$2 mapping
  mapping=$(docker ps --filter "label=com.docker.compose.project=$project" \
    --format '{{.Names}} {{.Ports}}' 2>/dev/null || true)
  case "$mapping" in
    *":$port->"*) return 0 ;;
    *) fail "portas (a porta $port não é publicada pela cópia $project)" ;;
  esac
}

seed_copy_database() {
  local copy=$1 project=$2 container i
  [ -n "$SOURCE_PG_PORT" ] || fail "origem (sem POSTGRES_PORT)"
  docker run --rm -e PGPASSWORD=openbot \
    pgvector/pgvector:pg17 \
    pg_isready -h host.docker.internal -p "$SOURCE_PG_PORT" -U openbot -d openbot \
    >/dev/null 2>&1 ||
    fail "origem (o banco real não responde na porta $SOURCE_PG_PORT; a cópia coerente precisa dele ligado)"
  docker run --rm -e PGPASSWORD=openbot -v "$WORK":/dump \
    pgvector/pgvector:pg17 \
    pg_dump -h host.docker.internal -p "$SOURCE_PG_PORT" -U openbot -d openbot \
    --format=custom --no-owner --no-privileges -f /dump/turno.dump >/dev/null 2>&1 ||
    fail "origem (pg_dump do banco real)"
  docker compose --project-name "$project" --env-file "$copy/.env" \
    --file "$copy/docker-compose.yml" up -d postgres >/dev/null 2>&1 ||
    fail "postgres-copia (subir o Postgres)"
  container=$(docker compose --project-name "$project" --env-file "$copy/.env" \
    --file "$copy/docker-compose.yml" ps -q postgres 2>/dev/null)
  [ -n "$container" ] || fail "postgres-copia (sem container)"
  i=0
  while [ "$i" -lt 60 ]; do
    if docker exec "$container" pg_isready -U openbot -d openbot >/dev/null 2>&1; then break; fi
    sleep 1
    i=$((i + 1))
  done
  [ "$i" -lt 60 ] || fail "postgres-copia (não respondeu)"
  docker cp "$WORK/turno.dump" "$container":/tmp/turno.dump >/dev/null 2>&1 ||
    fail "postgres-copia (copiar o dump)"
  docker exec "$container" pg_restore -U openbot -d openbot \
    --no-owner --no-privileges /tmp/turno.dump >/dev/null 2>&1 ||
    fail "postgres-copia (pg_restore)"
  docker exec "$container" rm -f /tmp/turno.dump >/dev/null 2>&1 || true
}

copy_volumes() {
  local source_project=$1 project=$2
  local volumes volume key destination
  volumes=$(docker volume ls -q --filter "name=${source_project}_" 2>/dev/null || true)
  for volume in $volumes; do
    case "$volume" in
      "${source_project}_"*) key=${volume#"${source_project}_"} ;;
      *) continue ;;
    esac
    # The database is seeded by the coherent dump above, never by a live file copy.
    case "$key" in postgres-data|*socket*) continue ;; esac
    destination="${project}_${key}"
    docker volume create "$destination" >/dev/null || fail "volumes (create $destination)"
    docker run --rm -v "$volume":/from:ro -v "$destination":/to busybox:1.37 \
      sh -c 'cp -a /from/. /to/' >/dev/null || fail "volumes (copy $volume)"
  done
}

write_last_root() {
  local copy=$1
  mkdir -p "$CONFIG_DIR" || fail "config (não consegui criar $CONFIG_DIR)"
  printf '"%s"\n' "$copy" >"$LAST_ROOT_FILE" || fail "config (last-launched-root.json)"
  LAST_ROOT_TOUCHED=1
}

prepare_copy() {
  local copy=$1 project=$2 app=$3 server=$4 postgres=$5 computer=$6 bot=$7 langgraph=$8 supervisor=$9
  assert_copy_free "$copy"
  assert_project_free "$project"
  say "Copiando $SOURCE para $copy (projeto $project)"
  mkdir -p "$copy" || fail "copia (não consegui criar $copy)"
  OWNED_COPIES+=("$copy")
  rsync -a --exclude 'backup-*' --exclude 'backups-*' --exclude '.openbot-previous' \
    --exclude '.env.pre-*' --exclude '.env.bak*' "$SOURCE"/ "$copy"/ || fail "copia ($copy)"
  set_copy_ports "$copy" "$app" "$server" "$postgres" "$computer" "$bot" "$langgraph" "$supervisor" ||
    fail "copia (portas)"
  printf '{"project":"%s"}\n' "$project" >"$copy/.openbot-project.json" ||
    fail "copia (project)"
  OWNED_PROJECTS+=("$project")
  seed_copy_database "$copy" "$project"
  copy_volumes "$SRC_PROJECT" "$project"
  write_last_root "$copy"
}

run_old_until_ready() {
  local copy=$1 release_url=$2 label=$3 project=$4 early=$TIMEOUT
  say "App antigo ($OLD_VER) em $label: esperando Turno is ready"
  launch_app "$APP_OLD" "$copy" "$release_url" "$label-antigo"
  [ "$early" -gt 90 ] && early=90
  wait_log "$LOG" "[install-postgres]" "$LAST_LOG_FROM" "$early" "$APP_PID" ||
    fail "app-antigo ($label: sem [install-postgres]; tela bloqueada exige um build com #483 ou uma preparação desbloqueada)"
  wait_log "$LOG" "Turno is ready." "$LAST_LOG_FROM" "$TIMEOUT" "$APP_PID" ||
    fail "app-antigo ($label)"
  local server_port
  server_port=$(env_value "$copy/.env" SERVER_PORT)
  [ -n "$server_port" ] || fail "app-antigo (sem SERVER_PORT em $copy/.env)"
  verify_owned_port "$project" "$server_port"
  wait_url "http://127.0.0.1:$server_port/health" 180 || fail "saude-antigo ($label)"
  stop_app
}

run_new_expecting() {
  local copy=$1 release_url=$2 expectation=$3 label=$4 started=$SECONDS
  local project=$5
  say "App novo ($NEW_VER) em $label: esperando $expectation de v$OLD_VER para v$NEW_VER"
  launch_app "$APP_NEW" "$copy" "$release_url" "$label-novo"
  wait_log "$LOG" "[install-postgres] $expectation from v$OLD_VER to v$NEW_VER" \
    "$LAST_LOG_FROM" "$TIMEOUT" "$APP_PID" || fail "atualizacao ($label)"
  local server_port installed
  server_port=$(env_value "$copy/.env" SERVER_PORT)
  APP_PORT=$(env_value "$copy/.env" APP_PORT)
  [ -n "$server_port" ] || fail "atualizacao (sem SERVER_PORT em $copy/.env)"
  verify_owned_port "$project" "$server_port"
  wait_url "http://127.0.0.1:$server_port/health" 240 || fail "saude-novo ($label)"
  if [ -n "$APP_PORT" ]; then
    wait_url "http://127.0.0.1:$APP_PORT/" 180 || fail "app-novo ($label)"
  fi
  installed=$(installed_version "$copy")
  if [ "$expectation" = moved ] && [ "$installed" != "$NEW_VER" ]; then
    fail "versao-nova ($label: $installed)"
  fi
  if [ "$expectation" = stayed ] && [ "$installed" != "$OLD_VER" ]; then
    fail "volta ($label: $installed)"
  fi
  if [ "$expectation" = moved ]; then
    UPDATE_SECONDS=$((SECONDS - started))
  else
    FAILURE_SECONDS=$((SECONDS - started))
  fi
}

prove_screens() {
  local app_port=$1 project=${2:-} token=""
  say "Provando Início, conversa e Configurações › IA em http://127.0.0.1:$app_port"
  # The copy's install token (#425), read from its own server container; never printed.
  if [ -n "$project" ]; then
    token=$(docker exec "$(docker ps -q --filter "label=com.docker.compose.project=$project" \
      --filter "label=com.docker.compose.service=server" | head -1)" \
      sh -c 'if [ -n "$OPENBOT_INSTALL_TOKEN_FILE" ]; then cat "$OPENBOT_INSTALL_TOKEN_FILE"; else printf %s "$OPENBOT_INSTALL_TOKEN"; fi' 2>/dev/null || true)
  fi
  if [ -n "$app_port" ] &&
    TURNO_INSTALL_TOKEN="$token" bun "$ROOT/scripts/ensaio-desktop-prova.ts" "http://127.0.0.1:$app_port" "$REPORT_DIR"; then
    UI_NOTE="Início, conversa e Configurações › IA abriram"
  else
    fail "prova-ui"
  fi
}

stop_project() {
  local ids
  ids=$(project_containers "$1")
  # Word splitting is the point: `docker stop` takes the ids as arguments.
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker stop $ids >/dev/null 2>&1 || fail "parar a primeira cópia"
}

remove_owned_copy() {
  local copy=$1
  case "$copy" in "$HOME_DIR"/TurnoEnsaio*) rm -rf "$copy" ;; esac
  [ ! -e "$copy" ] || LEFTOVER_COPIES+=("$copy")
}

remove_owned_project() {
  local project=$1 ids volume network
  ids=$(project_containers "$project")
  if [ -n "$ids" ]; then
    # shellcheck disable=SC2086
    docker rm -f $ids >/dev/null 2>&1
    CLEANED_CONTAINERS=$((CLEANED_CONTAINERS + $(printf '%s\n' "$ids" | wc -l | tr -d ' ')))
  fi
  for volume in $(project_volumes "$project"); do
    docker volume rm -f "$volume" >/dev/null 2>&1
    CLEANED_VOLUMES=$((CLEANED_VOLUMES + 1))
  done
  for volume in $(project_volumes "$project"); do
    LEFTOVER_VOLUMES+=("$volume")
  done
  for network in $(project_networks "$project"); do
    docker network rm "$network" >/dev/null 2>&1
    CLEANED_NETWORKS=$((CLEANED_NETWORKS + 1))
  done
  if docker network ls --format '{{.Name}}' 2>/dev/null | grep -Fxq "${project}_default"; then
    docker network rm "${project}_default" >/dev/null 2>&1
  fi
}

cleanup() {
  set +e
  trap - ERR EXIT
  stop_app
  local pid copy project
  for pid in "${HTTP_PIDS[@]:-}"; do
    [ -n "$pid" ] || continue
    kill -TERM "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
  done
  HTTP_PIDS=()
  for copy in "${OWNED_COPIES[@]:-}"; do
    [ -n "$copy" ] && remove_owned_copy "$copy"
  done
  for project in "${OWNED_PROJECTS[@]:-}"; do
    [ -n "$project" ] && remove_owned_project "$project"
  done
  # The keychain is shared with the real app (PLAYBOOK 22/11). An error reading it is not
  # "not found": only rc 44 is absence, another rc refuses the run before it starts. An entry is
  # deleted only when it was absent at the start and its creation date is inside this run.
  if [ "$KEYCHAIN_STATE" = present ]; then
    KEYCHAIN_NOTE="a entrada já existia; preservada"
  elif [ "$KEYCHAIN_STATE" = unknown ]; then
    KEYCHAIN_NOTE="não lida nesta rodada; nada foi tocado"
  else
    local out rc cdat now
    out=$(security find-generic-password -s app.turno.desktop -a account:official 2>/dev/null)
    rc=$?
    if [ "$rc" = 0 ]; then
      cdat=$(printf '%s\n' "$out" | grep 'cdat' | grep -o '[0-9]\{14\}Z' | head -1)
      now=$(date -u +%Y%m%d%H%M%S)
      if [ -n "$cdat" ] && [ "${cdat%Z}" -ge "$RUN_START_UTC" ] && [ "${cdat%Z}" -le "$now" ]; then
        if security delete-generic-password -s app.turno.desktop -a account:official >/dev/null 2>&1; then
          KEYCHAIN_NOTE="entrada criada nesta rodada removida"
        else
          KEYCHAIN_NOTE="entrada criada nesta rodada NÃO foi removida"
        fi
      else
        KEYCHAIN_NOTE="entrada apareceu, mas a data de criação ($cdat) não é desta rodada; preservada"
      fi
    elif [ "$rc" = 44 ]; then
      KEYCHAIN_NOTE="nenhuma entrada nova"
    else
      KEYCHAIN_NOTE="não consegui reler o chaveiro (rc $rc); preservado"
    fi
  fi
  if [ "$LAST_ROOT_TOUCHED" = 1 ]; then
    if [ "$LAST_ROOT_EXISTED" = 1 ]; then
      printf '%s' "$LAST_ROOT_BEFORE" >"$LAST_ROOT_FILE" 2>/dev/null
    else
      rm -f "$LAST_ROOT_FILE" 2>/dev/null
    fi
  fi
  [ -n "$WORK" ] && rm -rf "${WORK:?}"
  if [ -n "$REPORT_DIR" ] && [ -f "$LOG" ]; then cp "$LOG" "$REPORT_DIR/app.log" 2>/dev/null; fi
}

write_report() {
  [ -n "$REPORT_DIR" ] || return 0
  local copies_status volumes_status
  if [ "${#LEFTOVER_COPIES[@]}" -eq 0 ]; then
    copies_status="removidas"
  else
    copies_status="SOBRARAM: ${LEFTOVER_COPIES[*]}"
  fi
  if [ "${#LEFTOVER_VOLUMES[@]}" -eq 0 ]; then
    volumes_status="nenhum"
  else
    volumes_status="SOBRARAM: ${LEFTOVER_VOLUMES[*]}"
  fi
  {
    printf '# Ensaio %s — %s\n\n' "$NEW_VER" "$DATE"
    printf '**Veredito:** %s\n\n' "${VERDICT:-REPROVADO: inesperado}"
    printf -- '- Rodada: `%s`\n' "$RUN_SUFFIX"
    printf -- '- App antigo: `%s` (%s)\n' "$APP_OLD" "${OLD_VER:-?}"
    printf -- '- App novo: `%s` (%s)\n' "$APP_NEW" "${NEW_VER:-?}"
    printf -- '- Release local: `%s`\n' "$RELEASE"
    printf -- '- Origem copiada: `%s`\n' "$SOURCE"
    if [ -n "$UPDATE_SECONDS" ]; then
      printf -- '- Atualização: moved em %ss\n' "$UPDATE_SECONDS"
    else
      printf -- '- Atualização: não medida\n'
    fi
    if [ -n "$FAILURE_SECONDS" ]; then
      printf -- '- Volta forçada: stayed em %ss\n' "$FAILURE_SECONDS"
    else
      printf -- '- Volta forçada: não medida\n'
    fi
    printf -- '- Telas: %s\n' "$UI_NOTE"
    printf -- '- Limpeza: %s containers, %s volumes, %s redes\n' \
      "$CLEANED_CONTAINERS" "$CLEANED_VOLUMES" "$CLEANED_NETWORKS"
    printf -- '- Cópias: %s\n' "$copies_status"
    printf -- '- Volumes da rodada: %s\n' "$volumes_status"
    printf -- '- Chaveiro: %s\n' "$KEYCHAIN_NOTE"
    printf -- '- last-launched-root.json: %s\n' \
      "$( [ "$LAST_ROOT_TOUCHED" = 1 ] && echo 'apontado para a cópia e restaurado' || echo 'não tocado' )"
    printf '\n## TURNO_DESKTOP_ROOT basta?\n\n'
    printf 'Para o install e o autostart, sim: `stack::default_root` lê `TURNO_DESKTOP_ROOT`\n'
    printf '(`desktop/src-tauri/src/stack.rs:4284`). Para o Stop/Quit e o cleanup do app, não: o\n'
    printf 'setup lembra o root de `last-launched-root.json` (`main.rs:11593`) e `cleanup_root` usa\n'
    printf 'o `Shell.selected_root` (`main.rs:1127`). O roteiro grava o arquivo\n'
    printf 'da cópia e restaura o valor anterior no fim.\n'
    printf '\n## O que o ensaio prova\n\n'
    printf 'O app antigo sobe na cópia, o app novo a atualiza e o servidor responde; a falha forçada\n'
    printf 'volta à versão anterior com o banco dela; as telas abrem num navegador limpo.\n\n'
    printf '## O que só o ensaio real pode provar\n\n'
    printf -- '- O disparo no `.setup` com a tela do macOS realmente bloqueada.\n'
    printf -- '- O update de verdade (pull, backup/restore, compose) e o app de desktop desenhando.\n'
    printf -- '- O chaveiro e a ACL reais; a prova de telas usa a edição pessoal local, sem login.\n'
    printf -- '- O bundle `.app` compilado e as duas imagens (não montadas nesta tarefa).\n'
  } >"$REPORT_DIR/relatorio.md" 2>/dev/null || true
}

on_exit() {
  local code=$?
  set +e
  trap - ERR EXIT
  cleanup
  # An approved run that leaves something behind is not approved: "nothing left" is part of it.
  if [ "${VERDICT:-}" = "APROVADO" ]; then
    case "$KEYCHAIN_NOTE" in *"NÃO foi removida"*) VERDICT="REPROVADO: limpeza (chaveiro)" ;; esac
    if [ "${#LEFTOVER_COPIES[@]}" -gt 0 ] || [ "${#LEFTOVER_VOLUMES[@]}" -gt 0 ]; then
      VERDICT="REPROVADO: limpeza (sobrou algo; ver o relatório)"
    fi
  fi
  write_report
  printf '\n%s\n' "${VERDICT:-REPROVADO: inesperado (código $code)}"
  if [ "${VERDICT:-}" = "APROVADO" ]; then exit 0; fi
  exit 1
}
trap on_exit EXIT

# ---------------------------------------------------------------- preconditions

say "Conferindo o ambiente"
[ -d "$APP_OLD/Contents" ] || fail "apps (app-antigo não é um .app)"
[ -d "$APP_NEW/Contents" ] || fail "apps (app-novo não é um .app)"
OLD_VER=$(plist "$APP_OLD" CFBundleShortVersionString)
NEW_VER=$(plist "$APP_NEW" CFBundleShortVersionString)
[ -n "$OLD_VER" ] && [ -n "$NEW_VER" ] || fail "apps (versão ausente no Info.plist)"
[ "$OLD_VER" != "$NEW_VER" ] || fail "apps (as duas versões são $OLD_VER)"

REHEARSAL_N=${NEW_VER##*.}
OLD_COPY="$HOME_DIR/TurnoEnsaio$REHEARSAL_N-$RUN_SUFFIX"
FAIL_COPY="${OLD_COPY}-falha"
OLD_PROJECT="turno-ensaio$REHEARSAL_N-$RUN_SUFFIX"
FAIL_PROJECT="$OLD_PROJECT-falha"
REPORT_DIR="$ENTREGAS/$DATE/${NEW_VER}-ensaio"
mkdir -p "$REPORT_DIR" || fail "relatorio (não consegui criar $REPORT_DIR)"
if [ -f "$LAST_ROOT_FILE" ]; then
  LAST_ROOT_EXISTED=1
  LAST_ROOT_BEFORE=$(cat "$LAST_ROOT_FILE")
fi

[ "$(plist "$APP_OLD" CFBundleIdentifier)" = "$IDENTIFIER" ] ||
  fail "apps (app-antigo não é o build de ensaio $IDENTIFIER)"
[ "$(plist "$APP_NEW" CFBundleIdentifier)" = "$IDENTIFIER" ] ||
  fail "apps (app-novo não é o build de ensaio $IDENTIFIER)"
[ -d "$SOURCE" ] || fail "origem (não existe $SOURCE)"
[ -f "$SOURCE/.openbot-deployment" ] || fail "origem (sem .openbot-deployment)"
[ -f "$SOURCE/docker-compose.yml" ] || fail "origem (sem docker-compose.yml)"
[ -f "$SOURCE/container-images.json" ] || fail "origem (sem container-images.json)"
[ -d "$SOURCE/.secrets" ] || fail "origem (sem .secrets)"
[ ! -d "$SOURCE/.openbot-previous" ] || fail "origem (atualização interrompida em .openbot-previous)"
SRC_PROJECT=$(sed -n 's/.*"project"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
  "$SOURCE/.openbot-project.json" 2>/dev/null | head -1)
[ -n "$SRC_PROJECT" ] || fail "origem (sem projeto em .openbot-project.json)"
SOURCE_PG_PORT=$(env_value "$SOURCE/.env" POSTGRES_PORT)
[ -n "$SOURCE_PG_PORT" ] || fail "origem (sem POSTGRES_PORT no .env)"
[ "$(installed_version "$SOURCE")" = "$OLD_VER" ] ||
  fail "origem (instalação em $(installed_version "$SOURCE"), app antigo em $OLD_VER)"

TAG="v$NEW_VER"
[ -f "$RELEASE/latest" ] || fail "release (sem latest)"
grep -Fq "\"$TAG\"" "$RELEASE/latest" || fail "release (latest não é $TAG)"
[ -f "$RELEASE/releases/download/$TAG/container-images.json" ] ||
  fail "release (sem container-images.json de $TAG)"
[ -f "$RELEASE/archive/refs/tags/$TAG.tar.gz" ] ||
  fail "release (sem o .tar.gz de $TAG)"
grep -Fq "@sha256:" "$RELEASE/releases/download/$TAG/container-images.json" ||
  fail "release (as imagens não estão presas por digest)"

FREE_GB=$(df -g / | awk 'NR==2 { print $4 }')
case "$FREE_GB" in ''|*[!0-9]*) fail "disco (não consegui ler o espaço livre)" ;; esac
[ "$FREE_GB" -ge 15 ] || fail "disco (${FREE_GB} GB livres; mínimo 15)"

[ "${TURNO_ENSAIO_CONFIRMO_PARADOS:-}" = "1" ] ||
  fail "ambiente (defina TURNO_ENSAIO_CONFIRMO_PARADOS=1 depois de parar colegas e testes)"
BUSY=$(pgrep -fl 'cargo (build|test)|tauri build|docker buildx build|bun run build|bun test|bun run e2e|playwright|vitest|vite build' 2>/dev/null || true)
[ -z "$BUSY" ] || fail "ambiente (build/teste de colega rodando: $BUSY)"
TEST_CONTAINERS=$(docker ps --format '{{.Names}}' 2>/dev/null |
  grep -E '^(openbot-e2e|playwright)|-pg$|-pg-' || true)
[ -z "$TEST_CONTAINERS" ] || fail "ambiente (containers de teste: $TEST_CONTAINERS)"

if lsof -nP "$LOG" 2>/dev/null | grep -q .; then
  fail "ambiente (outro app de ensaio está escrevendo $LOG)"
fi
docker info >/dev/null 2>&1 || fail "docker (o motor não responde)"
docker image inspect busybox:1.37 >/dev/null 2>&1 || fail "docker (falta busybox:1.37)"
docker image inspect pgvector/pgvector:pg17 >/dev/null 2>&1 || fail "docker (falta pgvector/pgvector:pg17)"
docker run --rm -e PGPASSWORD=openbot pgvector/pgvector:pg17 \
  pg_isready -h host.docker.internal -p "$SOURCE_PG_PORT" -U openbot -d openbot >/dev/null 2>&1 ||
  fail "origem (o banco real não responde na porta $SOURCE_PG_PORT; a cópia coerente precisa dele ligado)"

PORT_NEW=$(pick_port "${TURNO_ENSAIO_HTTP_PORT:-8765}") || fail "portas (nenhuma livre para a release)"
PORT_FAIL=$(pick_port "${TURNO_ENSAIO_FAIL_PORT:-$((PORT_NEW + 1))}") ||
  fail "portas (nenhuma livre para a falha)"
while [ "$PORT_FAIL" = "$PORT_NEW" ]; do
  PORT_FAIL=$(pick_port $((PORT_FAIL + 1))) || fail "portas (nenhuma livre para a falha)"
done
PORT_OLD=$(pick_port $((PORT_FAIL + 1))) || fail "portas (nenhuma livre para a versão antiga)"
while [ "$PORT_OLD" = "$PORT_NEW" ] || [ "$PORT_OLD" = "$PORT_FAIL" ]; do
  PORT_OLD=$(pick_port $((PORT_OLD + 1))) || fail "portas (nenhuma livre para a versão antiga)"
done

OLD_BASE=$(find_port_base 3710) || fail "portas (nenhuma faixa livre para a cópia de sucesso)"
FAIL_BASE=$(find_port_base 3810) || fail "portas (nenhuma faixa livre para a cópia de falha)"
while [ "$FAIL_BASE" = "$OLD_BASE" ]; do
  FAIL_BASE=$(find_port_base $((FAIL_BASE + 100))) || fail "portas (nenhuma faixa livre para a falha)"
done

assert_copy_free "$OLD_COPY"
assert_copy_free "$FAIL_COPY"
assert_project_free "$OLD_PROJECT"
assert_project_free "$FAIL_PROJECT"

# 44 is errSecItemNotFound, the only answer that means "there was no entry". Any other error would
# make the cleanup mistake a real login for a rehearsal one.
KEYCHAIN_RC=0
security find-generic-password -s app.turno.desktop -a account:official >/dev/null 2>&1 ||
  KEYCHAIN_RC=$?
if [ "$KEYCHAIN_RC" = 0 ]; then
  KEYCHAIN_STATE=present
elif [ "$KEYCHAIN_RC" = 44 ]; then
  KEYCHAIN_STATE=absent
else
  fail "chaveiro (não consegui ler a entrada (rc $KEYCHAIN_RC)); nada foi tocado"
fi

WORK=$(mktemp -d "${TMPDIR:-/tmp}/turno-ensaio.XXXXXX")
say "Disco: ${FREE_GB} GB livres; cópia de sucesso em $OLD_BASE, de falha em $FAIL_BASE; HTTP $PORT_NEW/$PORT_FAIL/$PORT_OLD"

# ---------------------------------------------------------------- a atualização

prepare_copy "$OLD_COPY" "$OLD_PROJECT" \
  "$OLD_BASE" "$((OLD_BASE - 9))" "$((OLD_BASE + 2042))" \
  "$((OLD_BASE + 1000))" "$((OLD_BASE + 1010))" "$((OLD_BASE + 1011))" "$((OLD_BASE + 1040))"
OLD_RELEASE="$WORK/release-antigo"
mkdir -p "$OLD_RELEASE"
printf '{"tag_name":"v%s"}\n' "$OLD_VER" >"$OLD_RELEASE/latest"
start_http "$OLD_RELEASE" "$PORT_OLD" "antigo"
run_old_until_ready "$OLD_COPY" "http://127.0.0.1:$PORT_OLD" "sucesso" "$OLD_PROJECT"

start_http "$RELEASE" "$PORT_NEW" "nova"
run_new_expecting "$OLD_COPY" "http://127.0.0.1:$PORT_NEW" moved "sucesso" "$OLD_PROJECT"
prove_screens "$APP_PORT" "$OLD_PROJECT"
stop_app
# The first copy has answered everything it had to. Its containers go before the second copy is
# raised: the real Turno plus two copies do not fit in Docker's memory on a 16 GB Mac.
stop_project "$OLD_PROJECT"

# ---------------------------------------------------------------- a volta forçada

prepare_copy "$FAIL_COPY" "$FAIL_PROJECT" \
  "$FAIL_BASE" "$((FAIL_BASE - 9))" "$((FAIL_BASE + 2042))" \
  "$((FAIL_BASE + 1000))" "$((FAIL_BASE + 1010))" "$((FAIL_BASE + 1011))" "$((FAIL_BASE + 1040))"
run_old_until_ready "$FAIL_COPY" "http://127.0.0.1:$PORT_OLD" "falha" "$FAIL_PROJECT"

FAIL_RELEASE="$WORK/release-falha"
rsync -a "$RELEASE"/ "$FAIL_RELEASE"/
sed -E 's/@sha256:[0-9a-f]{64}/@sha256:0000000000000000000000000000000000000000000000000000000000000000/g' \
  "$FAIL_RELEASE/releases/download/$TAG/container-images.json" \
  >"$FAIL_RELEASE/releases/download/$TAG/container-images.json.tmp" ||
  fail "release-falha (sed)"
mv "$FAIL_RELEASE/releases/download/$TAG/container-images.json.tmp" \
  "$FAIL_RELEASE/releases/download/$TAG/container-images.json"
grep -Fq "@sha256:0000000000000000000000000000000000000000000000000000000000000000" \
  "$FAIL_RELEASE/releases/download/$TAG/container-images.json" ||
  fail "release-falha (digest inexistente não foi escrito)"

start_http "$FAIL_RELEASE" "$PORT_FAIL" "falha"
run_new_expecting "$FAIL_COPY" "http://127.0.0.1:$PORT_FAIL" stayed "falha" "$FAIL_PROJECT"
# `/health` answers even when the API cannot read its install token, and then the window is refused
# with 403 (#613). Opening the screens is the only proof that the rollback left it readable.
mkdir -p "$REPORT_DIR/apos-volta"
REPORT_DIR="$REPORT_DIR/apos-volta" prove_screens "$APP_PORT" "$FAIL_PROJECT"
stop_app

VERDICT="APROVADO"
exit 0
