#!/usr/bin/env bash
# The single image, built ON the server that will run it.
#
# WHY THIS EXISTS. The image carries Chromium, the Hermes runtime and the built app, and this
# repository publishes no image of its own — so `docs/vps.md` used to assume a bigger machine built
# it and the tar travelled by scp. The beta server has 8 GB and 80 GB of disk, which is enough to
# build it in place: this checks that before it starts, builds with a bound on the build's memory,
# and leaves `turno:local` in the local engine for `install-vps.sh --image turno:local`.
#
# WHAT IT DOES NOT DO. It does not push, tag or publish anything: no registry login, no `docker
# push`. The image stays on this machine, which is the whole point of building here.
#
# Usage: sudo bash scripts/vps-build-image.sh [--tag turno:local] [--dir /root/turno-source]
set -euo pipefail

TAG="turno:local"
SOURCE_DIR=""
# What the build needs, and what this refuses to start without. The app build measured 3.1 GiB of
# peak tree RSS and the rest of the image adds little on top of that; 6 GiB is the floor at which a
# build by `bun` itself was once killed, so it is the number below which this asks for swap first.
MIN_MEMORY_KIB=$((6 * 1024 * 1024))
MIN_DISK_KIB=$((18 * 1024 * 1024))
REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG=${2:?--tag needs a value}; shift 2 ;;
    --dir) SOURCE_DIR=${2:?--dir needs a value}; shift 2 ;;
    -h|--help)
      sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

say() { printf 'turno-build: %s\n' "$*"; }
fail() { printf 'turno-build: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || {
  command -v sudo >/dev/null 2>&1 || fail "run this as root: sudo bash $0"
  exec sudo -E bash "$0" "$@"
}

command -v docker >/dev/null 2>&1 || fail "docker is not installed; run install-vps.sh first, or install it"
docker info >/dev/null 2>&1 || fail "docker is installed but not answering; start it and try again"

SOURCE_DIR=${SOURCE_DIR:-$(mktemp -d /root/turno-source.XXXXXX)}
if [ ! -f "$SOURCE_DIR/Dockerfile" ]; then
  if [ -f "$REPO_ROOT/Dockerfile" ]; then
    say "using the tree at $REPO_ROOT"
    SOURCE_DIR=$REPO_ROOT
  else
    fail "no Dockerfile in $SOURCE_DIR; pass --dir <the repository checkout>"
  fi
fi

# THE MEMORY CHECK IS ABOUT THE BUILD, NOT THE RUNTIME.
#
# The step that builds the app holds the whole module graph — about twenty thousand modules — in one
# process. It runs under Node with a 3 GB heap ceiling, which measured 3.1 GiB of peak tree RSS and
# still built under a 3.5 GB container limit; the image around it is a few hundred megabytes more.
# Below 6 GB the build is the thing that decides, and swap turns a hard kill into a slow build.
memory_kib=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
swap_kib=$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo)
say "memory: $((memory_kib / 1024)) MiB RAM, $((swap_kib / 1024)) MiB swap"
if [ "$memory_kib" -lt "$MIN_MEMORY_KIB" ] && [ "$swap_kib" -eq 0 ]; then
  fail "this build needs about 6 GiB of RAM and there is $((memory_kib / 1024)) MiB with no swap.
  Add 4 GiB of swap and run this again:
    fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  Or build the image on another machine and load it with install-vps.sh --image-tar."
fi

disk_kib=$(df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 {print $4}' || true)
[ -n "${disk_kib:-}" ] || disk_kib=$(df -Pk / | awk 'NR==2 {print $4}')
say "disk for the engine: $((disk_kib / 1024)) MiB free"

# THE PREVIOUS IMAGE IS THE FIRST THING TO GIVE UP, NOT THE DATA. A build needs the image in use,
# the new image and the layer cache at the same time; on a small server the prior `turno:previous`
# is the copy that makes the difference. Removing it keeps the running `turno:local` (and the build
# tags that running image as the next rollback) and leaves volumes and backups alone. The rollback
# for an older commit is the database backup plus a rebuild, as docs/vps.md says.
if [ "$disk_kib" -lt "$MIN_DISK_KIB" ] && docker image inspect turno:previous >/dev/null 2>&1; then
  say "disk is below the build minimum; removing the previous image turno:previous"
  say "the rollback is now the database backup plus a rebuild of the previous commit"
  docker rmi turno:previous >/dev/null 2>&1 \
    || fail "could not remove turno:previous; free space without deleting the data volumes or backups, then run the build again"
  disk_kib=$(df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 {print $4}' || true)
  [ -n "${disk_kib:-}" ] || disk_kib=$(df -Pk / | awk 'NR==2 {print $4}')
  say "disk after removing the previous image: $((disk_kib / 1024)) MiB free"
fi

[ "$disk_kib" -ge "$MIN_DISK_KIB" ] \
  || fail "the engine needs about 18 GiB free (layers, cache and the image); there are $((disk_kib / 1024)) MiB. Free the builder cache with 'docker builder prune -af' and unused images with 'docker image prune -f'; never remove the data volumes or backups."

# Keep the image the running container uses under a rollback tag before this build replaces $TAG.
# A build retags the image and can leave the old one dangling; vps-update.sh then cannot tag it for
# a rollback. The container name is the kit's stable one (`turno-turno-1`).
if docker inspect turno-turno-1 >/dev/null 2>&1; then
  old_image=$(docker inspect -f '{{.Image}}' turno-turno-1 2>/dev/null || true)
  if [ -n "$old_image" ] && docker tag "$old_image" turno:previous 2>/dev/null; then
    say "imagem atual guardada como turno:previous"
  fi
fi

say "building $TAG from $SOURCE_DIR (this takes 10 to 25 minutes on 4 vCPU)"
cd "$SOURCE_DIR"

# NO --memory ON THE BUILD ITSELF. BuildKit runs each step in its own container and the ceiling that
# matters is the one in the Dockerfile: the app build runs under Node with `--max-old-space-size=3072`
# (see the Dockerfile's app-build stage). Bounding the whole build here would kill the Hermes stage,
# which is a 2.4 GB download and unpack rather than a memory peak.
#
# `--progress` is a BuildKit flag. The Docker package Ubuntu ships uses the legacy builder unless the
# buildx plugin is installed, and passing the flag then fails before the first layer. Use it when the
# plugin is there, and build without it otherwise, so a fresh Ubuntu works either way.
BUILD_ARGS=(-t "$TAG")
if docker buildx version >/dev/null 2>&1; then
  BUILD_ARGS=(--progress=plain "${BUILD_ARGS[@]}")
else
  say "docker buildx is not installed; using the legacy builder"
fi
docker build "${BUILD_ARGS[@]}" .

say "built; checking the image answers for itself"
docker image inspect "$TAG" >/dev/null 2>&1 || fail "$TAG is missing after the build"
docker run --rm --entrypoint /bin/sh "$TAG" -lc 'test -f /app/app/dist/index.html && test -x /opt/turno/hermes-runtime/python3' \
  || fail "the image built but its app or Hermes runtime is missing; do not deploy it"

say "ok: $TAG is ready. Install with:"
say "  sudo bash scripts/install-vps.sh --domain SEU_DOMINIO --email SEU_EMAIL --image $TAG"
