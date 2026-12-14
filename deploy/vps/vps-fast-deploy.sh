#!/usr/bin/env bash
# Build and optionally publish an incremental ARM image on the VPS itself.
#
#   sudo /opt/turno/vps-fast-deploy.sh --bundle /root/deploy-a882.tar.gz --tag a88220cc2
#   sudo /opt/turno/vps-fast-deploy.sh --bundle /root/deploy-a882.tar.gz --tag a88220cc2 --publish
#
# WHY THIS EXISTS. The full `server/Dockerfile` spends most of its time in `bun install`, the
# Hermes runtime and `vite build`; under the Docker Desktop VM those layers took 30+ minutes and
# twice the builder died mid-build. The image is assembled here instead, from the image that is
# already running, and only the paths that changed since it are copied. The web app's `dist` is
# built on the workstation, where it takes about 30 seconds, and travels in the bundle.
#
# WHAT IT IS NOT. It is not a clean build from `server/Dockerfile`. A change to a dependency, the
# Dockerfile, the base OS or the Hermes runtime must go through the slow lane (`vps-build-image.sh`
# or a CI ARM runner), not here. The caller puts any new node_modules packages in `overlay/`; the
# script refuses to publish when `overlay/` is not empty and `--allow-deps` is absent.
#
# The bundle is a tar.gz with:
#   app/dist/                          the built web app
#   server/src/  server/scripts/       the server, including hermes-profile-proxy.py
#   server/drizzle/                    migrations
#   server/package.json                for the record
#   agent-computer/src/                the Bot's computer
#   docker/s6/s6-rc.d/computer/run     the computer service's env allowlist
#   scripts/install-server.sh          the one-command install the account's screen points at
#   LICENSE NOTICE THIRD_PARTY_NOTICES.md LICENSE-MIT-COPILOTKIT COMMERCIAL-LICENSE.md
#                                      the notices the image must carry (#417)
#   overlay/                           optional new node_modules packages, copied to
#                                      /app/server/node_modules
set -euo pipefail

DIR=${TURNO_DIR:-/opt/turno}
BUNDLE=""
TAG=""
COMMIT=""
# THE STABLE BASE, NOT THE PUBLISHED IMAGE (#385). `turno:local` is what the last deploy published,
# so starting from it stacked one deploy's layers on the previous one's until the kernel refused the
# mount with "mount options is too long" at 485 layers. `turno:base` is the same image flattened:
# one layer, its own configuration copied and checked, renewed only when `turno:local` passes 100
# layers. `--base turno:local` is still there for reproducing an old deploy.
BASE=${BASE_IMAGE:-turno:base}
PUBLISH=false
ALLOW_DEPS=false
KEEP=false
# The most layers a published image may have. Past this the base is stale or something is copying
# the whole image instead of the delta, and the deploy would grow the chain again (#385).
MAX_LAYERS=${TURNO_MAX_LAYERS:-120}

say() { printf 'turno-fast: %s\n' "$*"; }
fail() { printf 'turno-fast: %s\n' "$*" >&2; exit 1; }
usage() {
  sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}
while [ $# -gt 0 ]; do
  case "$1" in
    --bundle) BUNDLE="${2:-}"; shift 2 ;;
    --tag) TAG="${2:-}"; shift 2 ;;
    --commit) COMMIT="${2:-}"; shift 2 ;;
    --base) BASE="${2:-}"; shift 2 ;;
    --publish) PUBLISH=true; shift ;;
    --allow-deps) ALLOW_DEPS=true; shift ;;
    --keep) KEEP=true; shift ;;
    -h|--help) usage ;;
    *) fail "opção desconhecida: $1" ;;
  esac
done
[ -n "$BUNDLE" ] || fail "faltou --bundle"
[ -n "$TAG" ] || fail "faltou --tag"
# A etiqueta vira caminho de pasta apagada com rm -rf e nome de imagem: só letras, números, . _ -
printf '%s' "$TAG" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' || fail "etiqueta inválida: $TAG"
COMMIT=${COMMIT:-$TAG}
[ "$TAG" != "local" ] && [ "$TAG" != "previous" ] ||
  fail "a tag não pode ser 'local' nem 'previous'"
[ -f "$BUNDLE" ] || fail "não encontrei $BUNDLE"

command -v docker >/dev/null || fail "docker não está no PATH"
# The base is derived here when it is missing or older than the limit, so a full build that removed
# it never leaves the next fast deploy without one (#385).
BASE_HELPER="$DIR/vps-base-image.sh"
[ -x "$BASE_HELPER" ] || BASE_HELPER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/vps-base-image.sh"
if [ "$BASE" = "turno:base" ]; then
  "$BASE_HELPER" --ensure || fail "não consegui preparar a base $BASE"
fi
docker image inspect "$BASE" >/dev/null 2>&1 || fail "a imagem base $BASE não existe"
base_arch=$(docker image inspect "$BASE" --format '{{.Architecture}}')
[ "$base_arch" = "arm64" ] || fail "a base $BASE é $base_arch, não arm64"
base_id=$(docker image inspect "$BASE" --format '{{.Id}}')
base_layers=$(docker image inspect "$BASE" --format '{{len .RootFS.Layers}}')

disk=$(df -Pk / | awk 'NR==2 {print $4}')
[ "$disk" -gt $((5 * 1024 * 1024)) ] ||
  fail "disco insuficiente: $((disk / 1024)) MiB livres; o mínimo é 5 GiB"

work="$DIR/build/$TAG"
rm -rf "$work"
mkdir -p "$work"
tar xzf "$BUNDLE" -C "$work"
[ -f "$work/app/dist/index.html" ] || fail "o bundle não tem app/dist/index.html"
[ -f "$work/server/src/index.ts" ] || fail "o bundle não tem server/src/index.ts"
# The fast lane must not be the one image that redistributes the copyleft components without their
# notices (#417). Checked here, before the build, so a bundle made by an older recipe is refused with
# a sentence instead of publishing an image that is missing them.
for notice in LICENSE NOTICE LICENSE-MIT-COPILOTKIT THIRD_PARTY_NOTICES.md; do
  [ -f "$work/$notice" ] ||
    fail "o bundle não tem $notice. A imagem precisa dos avisos de licença (#417); refaça o bundle com o script que monta o pacote desta versão."
done

if [ -d "$work/overlay" ] && [ -n "$(find "$work/overlay" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
  [ "$ALLOW_DEPS" = true ] ||
    fail "o bundle traz node_modules em overlay/; use --allow-deps ou o build completo"
fi

cat > "$work/Dockerfile" <<EOF
FROM $BASE
RUN rm -rf /app/app/dist
COPY app/dist /app/app/dist
COPY server/src /app/server/src
COPY server/scripts /app/server/scripts
COPY server/drizzle /app/server/drizzle
COPY server/package.json /app/server/package.json
COPY shared /app/shared
COPY toolkit /app/toolkit
COPY agent-computer/src /app/agent-computer/src
COPY docker/s6/s6-rc.d/computer/run /etc/s6-overlay/s6-rc.d/computer/run
# THE ONE-COMMAND INSTALL IS SERVED BY THE SERVER (#392). `GET /install-server.sh` reads it from
# `/app/scripts/install-server.sh`, and without this line the route answered 503 in production.
COPY scripts/install-server.sh /app/scripts/install-server.sh
# THE LICENSES AND NOTICES, IN THE FAST LANE TOO (#417). The slow lane's Dockerfile copies them to
# `/app`, and a fast deploy must not be the one image that ships copyleft components without them.
COPY LICENSE NOTICE LICENSE-MIT-COPILOTKIT THIRD_PARTY_NOTICES.md COMMERCIAL-LICENSE.md /app/
EOF
if [ -d "$work/overlay" ] && [ -n "$(find "$work/overlay" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
  cat >> "$work/Dockerfile" <<'EOF'
COPY overlay /app/server/node_modules
EOF
fi
cat >> "$work/Dockerfile" <<EOF
ENV OPENBOT_BUILD_VERSION=$TAG \\
    OPENBOT_BUILD_COMMIT=$COMMIT \\
    OPENBOT_BUILD_CHANNEL=dev
EOF

say "base $BASE ($base_id)"
say "construindo turno:$TAG em $work"
start=$(date +%s)
docker build --platform linux/arm64 -t "turno:$TAG" "$work"
build_secs=$(( $(date +%s) - start ))
say "build: ${build_secs}s"

say "smoke"
docker run --rm --entrypoint sh "turno:$TAG" -c '
  test -f /app/app/dist/index.html
  test -f /app/server/src/index.ts
  test -f /app/server/scripts/hermes-profile-proxy.py
  test -f /app/server/drizzle/0128_web_push_subscriptions.sql
  test -f /app/scripts/install-server.sh
  test -f /app/THIRD_PARTY_NOTICES.md
  test -f /app/LICENSE
  test -f /app/NOTICE
  test -f /app/LICENSE-MIT-COPILOTKIT
  test -f /etc/s6-overlay/s6-rc.d/computer/run
  cd /app/server
  /usr/local/bin/bun -e "await import(\"web-push\")" >/dev/null 2>&1 || true
' || fail "o smoke da imagem falhou"

# EVERY DEPLOY ADDS ITS OWN LAYERS, AND THE KERNEL COUNTS THEM (#385). At 485 the build died with
# "mount options is too long". A base that is stale, or a Dockerfile that copies the whole image
# instead of the delta, is the only way back to that; fail here, before publishing, so it is a
# message rather than an unbootable server.
layers=$(docker image inspect "turno:$TAG" --format '{{len .RootFS.Layers}}')
say "turno:$TAG: $layers camadas (base $BASE: $base_layers; limite $MAX_LAYERS)"
[ "$layers" -le "$MAX_LAYERS" ] ||
  fail "a imagem ficou com $layers camadas, acima do limite de $MAX_LAYERS. A base está velha (rode $BASE_HELPER --flatten) ou algo copiou a imagem inteira. Nada foi publicado."

if [ "$PUBLISH" = false ]; then
  say "imagem turno:$TAG pronta; nada publicado"
  [ "$KEEP" = false ] && say "bundle em $work (apague quando não precisar)"
  exit 0
fi

say "publicando turno:$TAG como turno:local"
docker tag "turno:$TAG" turno:local
publish_start=$(date +%s)
"$DIR/vps-update.sh" --local
publish_secs=$(( $(date +%s) - publish_start ))
say "publicação: ${publish_secs}s; build + publicação: $((build_secs + publish_secs))s"
[ "$KEEP" = false ] && rm -rf "$work"
