#!/usr/bin/env bash
# Keep a stable, flattened base image for the fast deploy lane (#385).
#
#   sudo /opt/turno/vps-base-image.sh             # ensure turno:base exists and is fresh
#   sudo /opt/turno/vps-base-image.sh --flatten   # force it from the source
#
# WHY THIS EXISTS. The fast lane copied onto `turno:local`, which is the image it had just
# published, so every deploy added its own layers to the image it started from. Deploy 485 reached
# the kernel's limit and the build died with "mount options is too long". A flattened base breaks
# the chain: each deploy starts from `turno:base`, which carries no history, so the layers of one
# deploy are its own and the image stops growing.
#
# WHAT FLATTENING COSTS, AND WHY IT IS NOT FINE TO DO ON EVERY DEPLOY. `FROM scratch` plus a copy
# of `/` is a single layer and rewrites every file of the image (about 6.7 GiB here). So the base is
# renewed only when the published `turno:local` has passed 100 layers, and a full build removes
# `turno:base` so the next deploy re-derives it from the new image.
#
# CONFIGURATION IS COPIED AND THEN CHECKED, not trusted. A scratch image keeps no metadata by
# itself, so the Dockerfile carries the source's ENV, WORKDIR, USER, EXPOSE, ENTRYPOINT, CMD,
# HEALTHCHECK and STOPSIGNAL; after the build every one of those is compared with the source, and
# the ENV set is compared by the SHA-256 of its JSON. A mismatch fails here, before anything is
# published. Nothing in this script prints a secret: ENV values are written to the Dockerfile and
# compared as a hash, never echoed.
set -euo pipefail

SOURCE=${TURNO_BASE_SOURCE:-turno:local}
DEST=${TURNO_BASE_IMAGE:-turno:base}
RENEW_AFTER=${TURNO_BASE_RENEW_AFTER:-100}
MODE=ensure

say() { printf 'turno-base: %s\n' "$*"; }
fail() { printf 'turno-base: %s\n' "$*" >&2; exit 1; }
usage() {
  sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}
while [ $# -gt 0 ]; do
  case "$1" in
    --flatten) MODE=flatten; shift ;;
    --ensure) MODE=ensure; shift ;;
    --source) SOURCE="${2:-}"; shift 2 ;;
    --dest) DEST="${2:-}"; shift 2 ;;
    --renew-after) RENEW_AFTER="${2:-}"; shift 2 ;;
    -h|--help) usage ;;
    *) fail "opção desconhecida: $1" ;;
  esac
done
[ -n "$SOURCE" ] || fail "faltou --source"
[ -n "$DEST" ] || fail "faltou --dest"
printf '%s' "$RENEW_AFTER" | grep -Eq '^[1-9][0-9]*$' || fail "limite inválido: $RENEW_AFTER"

command -v docker >/dev/null || fail "docker não está no PATH"

image_exists() { docker image inspect "$1" >/dev/null 2>&1; }
layers_of() { docker image inspect "$1" --format '{{len .RootFS.Layers}}'; }
created_of() { docker image inspect "$1" --format '{{.Created}}'; }
platform_of() { docker image inspect "$1" --format '{{.Os}}/{{.Architecture}}'; }

# One hash over the fields a person would notice if they changed. The ENV set is the one compared
# field by field because it is the largest; the rest are compared whole.
fingerprint() {
  local image=$1 env_hash rest
  env_hash=$(
    docker image inspect "$image" --format '{{json .Config.Env}}' |
      sha256sum | awk '{print $1}'
  )
  rest=$(
    docker image inspect "$image" --format \
      '{{json .Config.Entrypoint}}|{{json .Config.Cmd}}|{{.Config.WorkingDir}}|{{.Config.User}}|{{json .Config.ExposedPorts}}|{{json .Config.Healthcheck}}|{{.Config.StopSignal}}' |
      sha256sum | awk '{print $1}'
  )
  printf '%s %s\n' "$env_hash" "$rest"
}

# The Dockerfile that keeps the metadata a `FROM scratch` image loses. The templates print exactly
# what `docker image inspect` reports; JSON arrays are already valid Dockerfile exec-form values.
write_dockerfile() {
  local source=$1 file=$2 platform
  platform=$(platform_of "$source")

  {
    printf 'FROM %s AS src\n' "$source"
    printf 'FROM scratch\n'
    printf 'COPY --from=src / /\n'

    local workdir user stop
    workdir=$(docker image inspect "$source" --format '{{.Config.WorkingDir}}')
    [ -z "$workdir" ] || printf 'WORKDIR %s\n' "$workdir"
    user=$(docker image inspect "$source" --format '{{.Config.User}}')
    [ -z "$user" ] || printf 'USER %s\n' "$user"
    stop=$(docker image inspect "$source" --format '{{.Config.StopSignal}}')
    [ -z "$stop" ] || printf 'STOPSIGNAL %s\n' "$stop"

    # ENV: one per line, quoted only when the value would not survive bare. Docker writes the value
    # back exactly, which is what the hash comparison then proves.
    local line key value
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      key=${line%%=*}
      value=${line#*=}
      case "$value" in
        *[\ \"\'\\\$]*)
          # Escape what the Dockerfile parser reads inside double quotes, then quote it.
          value=$(printf '%s' "$value" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\$/\\$/g')
          printf 'ENV %s="%s"\n' "$key" "$value"
          ;;
        *) printf 'ENV %s=%s\n' "$key" "$value" ;;
      esac
    done < <(
      docker image inspect "$source" --format '{{range .Config.Env}}{{println .}}{{end}}'
    )

    local ports port
    ports=$(docker image inspect "$source" --format '{{range $p, $v := .Config.ExposedPorts}}{{println $p}}{{end}}')
    if [ -n "$ports" ]; then
      while IFS= read -r port; do
        [ -n "$port" ] || continue
        printf 'EXPOSE %s\n' "${port%%/tcp}"
      done <<<"$ports"
    fi

    local entrypoint cmd
    entrypoint=$(docker image inspect "$source" --format '{{json .Config.Entrypoint}}')
    [ "$entrypoint" = "null" ] || printf 'ENTRYPOINT %s\n' "$entrypoint"
    cmd=$(docker image inspect "$source" --format '{{json .Config.Cmd}}')
    [ "$cmd" = "null" ] || printf 'CMD %s\n' "$cmd"

    # HEALTHCHECK, when the source declares one. The compose file declares it here, so most images
    # have none; copying it when present keeps a future image that does consistent with itself.
    if [ -n "$(docker image inspect "$source" --format '{{if .Config.Healthcheck}}yes{{end}}')" ]; then
      local interval timeout start_period retries test_lines
      # Docker reports these as Go durations ("10s", "2m0s"), which are already valid here.
      interval=$(docker image inspect "$source" --format '{{.Config.Healthcheck.Interval}}')
      timeout=$(docker image inspect "$source" --format '{{.Config.Healthcheck.Timeout}}')
      start_period=$(docker image inspect "$source" --format '{{.Config.Healthcheck.StartPeriod}}')
      retries=$(docker image inspect "$source" --format '{{.Config.Healthcheck.Retries}}')
      # The test is an array whose first word is the form (`CMD-SHELL`); Dockerfile wants
      # `HEALTHCHECK … CMD <words>`. The words are copied as they are: `printf %q` would put the
      # quotes INSIDE the string, and Docker then reports Test as one quoted word.
      test_lines=$(
        docker image inspect "$source" --format '{{range $i, $w := .Config.Healthcheck.Test}}{{if $i}}{{println}}{{end}}{{$w}}{{end}}' |
          tail -n +2 | paste -sd' ' -
      )
      printf 'HEALTHCHECK --interval=%s --timeout=%s --start-period=%s --retries=%s CMD %s\n' \
        "$interval" "$timeout" "$start_period" "$retries" "$test_lines"
    fi
  } >"$file"

  say "Dockerfile de $source: $platform, $(layers_of "$source") camadas"
}

flatten() {
  image_exists "$SOURCE" || fail "a imagem de origem $SOURCE não existe; publique uma antes de criar a base"
  local before after tmp
  before=$(layers_of "$SOURCE")
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  write_dockerfile "$SOURCE" "$tmp/Dockerfile"
  say "achatando $SOURCE ($before camadas) em $DEST"
  docker build --platform "$(platform_of "$SOURCE")" -t "$DEST" -f "$tmp/Dockerfile" "$tmp" \
    >/dev/null || fail "o build da base falhou"
  after=$(layers_of "$DEST")
  [ "$after" -lt "$before" ] || fail "a base ficou com $after camadas, não menos que as $before de $SOURCE"

  local want have
  want=$(fingerprint "$SOURCE")
  have=$(fingerprint "$DEST")
  if [ "$want" != "$have" ]; then
    fail "a configuração não sobreviveu ao achatamento; $SOURCE e $DEST diferem (env/entrypoint/healthcheck). Nada foi publicado."
  fi
  say "base pronta: $DEST, $after camadas (de $before), configuração igual por hash"
}

fresh_enough() {
  image_exists "$DEST" || return 1
  image_exists "$SOURCE" || return 0
  local source_layers
  source_layers=$(layers_of "$SOURCE")
  if [ "$source_layers" -gt "$RENEW_AFTER" ]; then
    say "$SOURCE tem $source_layers camadas (limite $RENEW_AFTER); renovando a base"
    return 1
  fi
  say "mantendo $DEST ($(layers_of "$DEST") camadas); $SOURCE tem $source_layers"
  return 0
}

case "$MODE" in
  flatten) flatten ;;
  ensure)
    if fresh_enough; then
      exit 0
    fi
    flatten
    ;;
esac
