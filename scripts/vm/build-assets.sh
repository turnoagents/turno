#!/usr/bin/env bash
# #491 M1 — reproducible VM assets for one server version (kernel, initrd, rootfs, vfkit).
#
# Usage:
#   scripts/vm/build-assets.sh <versao> <digest-da-imagem> [arch] [--out DIR] [--check] [--stage LIST] [--twice]
#
#   versao            e.g. 1.1.0-beta.16
#   digest-da-imagem  sha256:... of ghcr.io/turnoagents/turno-server (or the local aceite image)
#   arch              arm64 (default; amd64 is for W1)
#   --out DIR         output directory (default dist/vm/<versao>/<arch>)
#   --check           light: verify tools, pins and inputs; download/build nothing
#   --stage LIST      comma list: kernel,initrd,rootfs,vfkit,manifest (default all)
#   --twice           run the selected stages twice and compare the reproducible SHAs
#
# HEAVY. The real build (downloads, mkinitfs container, rootfs, vfkit build, VM) must run through
# Shared/team/bin/pesado.sh, outside 9h–14h, one job at a time, with 15 GB free afterwards. Never
# publish/upload the output. The rootfs stage also needs the M2 guest in desktop/vm-guest/**; until
# the M2 delivers it, this stage is refused (pass --stage kernel,initrd,vfkit,manifest).
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
VERSION=${1:?versao}
IMAGE_DIGEST=${2:?digest da imagem do servidor}
ARCH=${3:-arm64}
OUT=""
CHECK=0
TWICE=0
STAGES="kernel,initrd,rootfs,vfkit,manifest"
shift $(( $# >= 3 ? 3 : $# ))
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT=${2:?}; shift 2 ;;
    --check) CHECK=1; shift ;;
    --twice) TWICE=1; shift ;;
    --stage) STAGES=${2:?}; shift 2 ;;
    *) echo "argumento desconhecido: $1" >&2; exit 2 ;;
  esac
done
[ "$ARCH" = "arm64" ] || { echo "M1 so gera arm64; amd64 fica para a W1" >&2; exit 2; }
OUT=${OUT:-$ROOT/dist/vm/$VERSION/$ARCH}
WORK=${TURNO_VM_WORK:-/private/tmp/turno-vm-build-$VERSION}
SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-1764547200} # 2025-12-01T00:00:00Z, fixed for the build
export SOURCE_DATE_EPOCH
# Homebrew's e2fsprogs is keg-only; the plain `mke2fs` is not on PATH on macOS.
MKE2FS=${MKE2FS:-/opt/homebrew/opt/e2fsprogs/sbin/mke2fs}

# ---- pins (Alpine v3.22 aarch64 / vfkit 0.6.4 / pgvector 0.8.7 / s6 3.2.1.0) ----------------
ALPINE_VERSION=3.22
ALPINE_CDN=https://dl-cdn.alpinelinux.org/alpine/v$ALPINE_VERSION/main/aarch64
KERNEL_PKG=linux-virt-6.12.121-r0
KERNEL_VERSION=6.12.121-0-virt
KERNEL_APK_SHA256=cd799ff7b534181a8eb50385a0b4707e4f52fea0dd6fd7eddccdd3600b473b25
MKINITFS_IMAGE=alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
VFkit_TAG=0.6.4
VFkit_SHA256=f7a33bce7adb1189907922464db3f0285a979071eaced2dd2e579b5d000e824b
VFkit_BINARY=${TURNO_VFkit_BINARY:-$ROOT/../../turno/entregas/2026-12-01/491-plano-nexus/fase1/evidencias/target14/vfkit-arm64}
S6_OVERLAY_VERSION=3.2.1.0
PG_MAJOR=17
PG_VERSION=17.11-1.pgdg24.04+2
PGVECTOR_VERSION=0.8.7
MIN_MACOS=14.0
URL_BASE=${TURNO_VM_URL_BASE:-https://github.com/turnoagents/releases/releases/download/v$VERSION}
VFKIT_ENTITLEMENTS="$HERE/virtualization.plist"
APPLE_SIGNING_IDENTITY=${APPLE_SIGNING_IDENTITY:-Turno Beta Signing}
TURNO_VFKIT_SKIP_SIGN=${TURNO_VFKIT_SKIP_SIGN:-0}

say() { printf '\n== %s\n' "$*"; }
sha256() { shasum -a 256 "$1" | awk '{print $1}'; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "falta $1" >&2; return 1; }; }

check_tools() {
  local ok=0
  for tool in curl tar python3 shasum zstd docker git; do
    if ! need "$tool"; then ok=1; fi
  done
  if [ ! -x "$MKE2FS" ]; then echo "falta mke2fs ($MKE2FS; brew install e2fsprogs)" >&2; ok=1; fi
  if [ ! -x "$VFkit_BINARY" ]; then echo "vfkit de bancada ausente: $VFkit_BINARY" >&2; ok=1; fi
  if [ ! -f "$HERE/Dockerfile.vm" ]; then echo "falta $HERE/Dockerfile.vm" >&2; ok=1; fi
  if [ ! -f "$HERE/extract-vmlinux" ]; then echo "falta $HERE/extract-vmlinux" >&2; ok=1; fi
  if [ ! -f "$VFKIT_ENTITLEMENTS" ]; then echo "falta $VFKIT_ENTITLEMENTS" >&2; ok=1; fi
  if [ "$TURNO_VFKIT_SKIP_SIGN" != "1" ]; then
    if ! need codesign; then ok=1; fi
    if ! need security; then ok=1; fi
    if command -v security >/dev/null 2>&1 && ! security find-identity -v -p codesigning | grep -q "\"$APPLE_SIGNING_IDENTITY\""; then
      echo "identidade de assinatura nao encontrada no chaveiro: $APPLE_SIGNING_IDENTITY" >&2
      ok=1
    fi
  fi
  [ -d "$ROOT/desktop/vm-guest" ] && [ -n "$(ls -A "$ROOT/desktop/vm-guest" 2>/dev/null)" ] || \
    echo "aviso: desktop/vm-guest vazio; a M2 entrega o convidado e o stage rootfs vai recusar" >&2
  [ "$ok" = 0 ] || { echo "check falhou" >&2; return 1; }
}

fetch_kernel_apk() {
  local apk="$WORK/$KERNEL_PKG.apk"
  if [ -f "$apk" ] && [ "$(sha256 "$apk")" = "$KERNEL_APK_SHA256" ]; then
    return 0
  fi
  curl -fsSL -o "$apk" "$ALPINE_CDN/$KERNEL_PKG.apk"
  [ "$(sha256 "$apk")" = "$KERNEL_APK_SHA256" ] || { echo "SHA-256 do APK nao confere" >&2; exit 1; }
}

stage_kernel() {
  say "kernel $KERNEL_PKG"
  fetch_kernel_apk
  mkdir -p "$WORK/kernel"
  tar -xzf "$WORK/$KERNEL_PKG.apk" -C "$WORK/kernel" boot/vmlinuz-virt "boot/config-$KERNEL_VERSION" "boot/System.map-$KERNEL_VERSION"
  # The Alpine arm64 kernel is boot/vmlinuz-virt, a PE32+ EFI image with the raw Image in an
  # embedded gzip member. vfkit refuses the PE ("kernel must be uncompressed"), so the raw Image is
  # extracted deterministically; extract-vmlinux (kept for the x86/ELF W1) rejects the PE.
  python3 - "$WORK/kernel/boot/vmlinuz-virt" "$OUT/kernel" <<'PY'
import sys
import zlib

data = open(sys.argv[1], "rb").read()
offset = data.find(b"\x1f\x8b\x08")
if offset < 0:
    raise SystemExit("no gzip member in the arm64 vmlinuz")
member = zlib.decompressobj(16 + zlib.MAX_WBITS)
image = member.decompress(data[offset:])
if image[0x38:0x3C] != b"ARM\x64":
    raise SystemExit("the extracted payload is not an arm64 Image")
open(sys.argv[2], "wb").write(image)
PY
  cp "$OUT/kernel" "$OUT/kernel.raw"
  cp "$WORK/kernel/boot/config-$KERNEL_VERSION" "$OUT/kernel-config"
  cp "$WORK/kernel/boot/System.map-$KERNEL_VERSION" "$OUT/kernel-System.map"
}

stage_initrd() {
  say "initrd (mkinitfs em $MKINITFS_IMAGE)"
  # The bench turno-init from the phase 1 is used until the M2 delivers desktop/vm-guest/init.
  local init=${TURNO_INIT:-$ROOT/desktop/vm-guest/init/turno-init}
  [ -f "$init" ] || { echo "turno-init ausente: $init (M2 entrega; use TURNO_INIT=... de bancada)" >&2; exit 1; }
  fetch_kernel_apk
  mkdir -p "$WORK/initrd-out"
  # Build the initrd from the Alpine container's own rootfs: mkinitfs resolves the feature file
  # lists and busybox against the basedir, so an empty basedir ships a kernel without /bin/sh.
  docker run --rm --platform linux/arm64 \
    -e "SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH" \
    -e "KERNEL_VERSION=$KERNEL_VERSION" \
    -v "$WORK/$KERNEL_PKG.apk:/tmp/kernel.apk:ro" \
    -v "$init:/tmp/turno-init:ro" \
    -v "$WORK/initrd-out:/out" \
    --entrypoint /bin/sh "$MKINITFS_IMAGE" -ec '
      set -eux
      apk add --no-cache mkinitfs
      tar -xzf /tmp/kernel.apk -C / "lib/modules/$KERNEL_VERSION"
      mkdir -p /sbin
      cp /tmp/turno-init /init
      cp /tmp/turno-init /sbin/turno-init
      chmod 0755 /init /sbin/turno-init
      printf "%s\n" \
        'kernel/drivers/block/virtio_blk.ko*' \
        'kernel/drivers/net/virtio_net.ko*' \
        'kernel/drivers/net/veth.ko*' \
        'kernel/net/packet/af_packet.ko*' \
        'kernel/net/vmw_vsock/vsock.ko*' \
        'kernel/net/vmw_vsock/vmw_vsock_virtio_transport_common.ko*' \
        'kernel/net/vmw_vsock/vmw_vsock_virtio_transport.ko*' \
        > /etc/mkinitfs/features.d/turno.modules
      printf "%s\n" "features=\"base ext4 turno\"" > /etc/mkinitfs/mkinitfs.conf
      printf "%s\n" "custom_files=\"init sbin/turno-init\"" >> /etc/mkinitfs/mkinitfs.conf
      mkinitfs -o /out/initrd -k "$KERNEL_VERSION"
    '
  cp "$WORK/initrd-out/initrd" "$OUT/initrd"
  cp "$WORK/initrd-out/initrd" "$OUT/initrd-vsock.img"
}

sign_vfkit() {
  local target="$1"
  local ts_flag="--timestamp=none"
  case "$APPLE_SIGNING_IDENTITY" in
    "Developer ID"*) ts_flag="--timestamp" ;;
  esac
  codesign --force --options runtime "$ts_flag" \
    --entitlements "$VFKIT_ENTITLEMENTS" \
    --sign "$APPLE_SIGNING_IDENTITY" \
    "$target"
  codesign --verify --strict "$target"
  local info
  info="$(codesign -dv --entitlements - "$target" 2>&1)"
  if printf '%s\n' "$info" | grep -q '^Signature=adhoc'; then
    echo "vfkit saiu com assinatura ad-hoc" >&2; exit 1
  fi
  if ! printf '%s\n' "$info" | grep -q 'flags=.*runtime'; then
    echo "vfkit saiu sem hardened runtime" >&2; exit 1
  fi
  if ! printf '%s\n' "$info" | grep -q 'com.apple.security.virtualization'; then
    echo "vfkit saiu sem o entitlement com.apple.security.virtualization" >&2; exit 1
  fi
}

stage_vfkit() {
  say "vfkit $VFkit_TAG target14"
  # The phase 1 built this exact tag with MACOSX_DEPLOYMENT_TARGET=14.0. The binary is copied and
  # its SHA checked; a from-source rebuild is optional and heavy (documented in STATUS.md).
  [ -x "$VFkit_BINARY" ] || { echo "vfkit ausente" >&2; exit 1; }
  [ "$(sha256 "$VFkit_BINARY")" = "$VFkit_SHA256" ] || { echo "SHA-256 do vfkit nao confere" >&2; exit 1; }
  cp "$VFkit_BINARY" "$OUT/vfkit"
  chmod 0755 "$OUT/vfkit"
  if [ "$TURNO_VFKIT_SKIP_SIGN" != "1" ]; then
    sign_vfkit "$OUT/vfkit"
  fi
  curl -fsSL -o "$OUT/vfkit-LICENSE" "https://raw.githubusercontent.com/crc-org/vfkit/v$VFkit_TAG/LICENSE"
}

stage_rootfs() {
  say "rootfs ext4 a partir de $IMAGE_DIGEST"
  if [ ! -f "$ROOT/desktop/vm-guest/init/turno-init" ]; then
    echo "rootfs precisa do convidado da M2 em desktop/vm-guest/init/turno-init; recusando" >&2; exit 1
  fi
  local tag="turno-vm-rootfs:$VERSION-$ARCH"
  local image_ref=${TURNO_SERVER_IMAGE:-ghcr.io/turnoagents/turno-server@$IMAGE_DIGEST}
  # The Alpine kernel ships its modules gzipped. The image needs them uncompressed and with a
  # modules.dep for the running kernel, so the guest's late modprobe (nftables) works.
  fetch_kernel_apk
  mkdir -p "$ROOT/.vm-build"
  cp "$WORK/$KERNEL_PKG.apk" "$ROOT/.vm-build/linux-virt.apk"
  docker build --platform linux/arm64 \
    --build-arg "TURNO_SERVER_IMAGE=$image_ref" \
    --build-arg "SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH" \
    --build-arg "PG_VERSION=$PG_VERSION" --build-arg "PGVECTOR_VERSION=$PGVECTOR_VERSION" \
    --build-arg "KERNEL_VERSION=$KERNEL_VERSION" \
    -f "$HERE/Dockerfile.vm" -t "$tag" "$ROOT"
  rm -rf "$ROOT/.vm-build"
  local cid
  cid=$(docker create --platform linux/arm64 "$tag")
  mkdir -p "$WORK/rootfs"
  docker export "$cid" | tar -x -C "$WORK/rootfs"
  docker rm "$cid" >/dev/null
  docker rmi "$tag" >/dev/null 2>&1 || true
  # A sparse ext4; the data disk is separate and survives A/B.
  chmod 1777 "$WORK/rootfs/tmp" 2>/dev/null || true
  rm -f "$OUT/rootfs.img"
  # 8 GB, sparse: the content is 5.3 GB, and 6 left the running machine with 200 MB of slack.
  "$MKE2FS" -q -t ext4 -d "$WORK/rootfs" -E root_owner=0:0 -F "$OUT/rootfs.img" 8G
  rm -rf "$WORK/rootfs"
  zstd -19 -T0 -f "$OUT/rootfs.img" -o "$OUT/rootfs.zst"
  # App layer: a small overlay for the app version (the M6 mounts it over the base). The manifest
  # records the SHA of the uncompressed tar and of the zst that is downloaded.
  mkdir -p "$WORK/app"
  printf '%s\n' "$VERSION" > "$WORK/app/VERSION"
  tar -C "$WORK/app" -cf "$OUT/app.tar" .
  zstd -19 -T0 -f "$OUT/app.tar" -o "$OUT/app.zst"
}

stage_manifest() {
  say "manifest.json + checksums.rs.txt"
  python3 - "$OUT" "$VERSION" "$ARCH" "$MIN_MACOS" "$URL_BASE" "$IMAGE_DIGEST" <<'PY'
import hashlib, json, os, sys
out, version, arch, min_macos, url_base, image_digest = sys.argv[1:7]

def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def asset_url(filename):
    return f"{url_base}/turno-vm-{arch}-{filename}"

def entry(name, path, compressed_path=None):
    compressed_path = compressed_path or path
    item = {
        "name": name,
        "version": version,
        "size": os.path.getsize(compressed_path),
        "sha256": sha(compressed_path),
        "uncompressedSha256": sha(path),
        "url": asset_url(os.path.basename(compressed_path)),
    }
    return item

files = [
    entry("vfkit", os.path.join(out, "vfkit")),
    entry("kernel", os.path.join(out, "kernel")),
    entry("initrd", os.path.join(out, "initrd")),
]
rootfs_img = os.path.join(out, "rootfs.img")
rootfs_zst = os.path.join(out, "rootfs.zst")
base = {
    "version": version,
    "size": os.path.getsize(rootfs_zst),
    "sha256": sha(rootfs_zst),
    "uncompressedSha256": sha(rootfs_img),
    "url": asset_url("rootfs.zst"),
}
app_zst = os.path.join(out, "app.zst")
app = {
    "version": version,
    "size": os.path.getsize(app_zst),
    "sha256": sha(app_zst),
    "uncompressedSha256": sha(os.path.join(out, "app.tar")),
    "url": asset_url("app.zst"),
}
manifest = {
    "schema": 1,
    "status": "ready",
    "vmVersion": version,
    "arch": arch,
    "minMacOS": min_macos,
    "files": files,
    "base": base,
    "app": app,
}
with open(os.path.join(out, "manifest.json"), "w") as fh:
    json.dump(manifest, fh, indent=2, sort_keys=False)
    fh.write("\n")
lines = [f"{item['name']} {item['sha256']} {item['uncompressedSha256']}" for item in files]
lines += [f"base {base['sha256']} {base['uncompressedSha256']}",
          f"app {app['sha256']} {app['uncompressedSha256']}",
          f"server-image {image_digest}"]
with open(os.path.join(out, "checksums.rs.txt"), "w") as fh:
    fh.write("\n".join(lines) + "\n")
print(f"manifest: {len(files)} files, base {base['size']} B, app {app['size']} B")
PY
}

run_stage() {
  case "$1" in
    kernel) stage_kernel ;;
    initrd) stage_initrd ;;
    vfkit) stage_vfkit ;;
    rootfs) stage_rootfs ;;
    manifest) stage_manifest ;;
    *) echo "stage desconhecido: $1" >&2; exit 2 ;;
  esac
}

main() {
  check_tools
  if [ "$CHECK" = 1 ]; then
    say "check ok: $VERSION $ARCH; saida $OUT"
    echo "stages: $STAGES"
    exit 0
  fi
  mkdir -p "$OUT"
  mkdir -p "$WORK"
  trap 'rm -rf "$WORK"' EXIT
  IFS=',' read -r -a selected <<< "$STAGES"
  for stage in "${selected[@]}"; do run_stage "$stage"; done
  if [ "$TWICE" = 1 ]; then
    local check_files=(kernel initrd)
    if [ "$TURNO_VFKIT_SKIP_SIGN" = "1" ]; then
      check_files+=(vfkit manifest.json)
    fi
    local first
    first=$(cd "$OUT" && shasum -a 256 "${check_files[@]}" | awk '{print $1}' | tr '\n' ' ')
    for stage in "${selected[@]}"; do run_stage "$stage"; done
    local second
    second=$(cd "$OUT" && shasum -a 256 "${check_files[@]}" | awk '{print $1}' | tr '\n' ' ')
    [ "$first" = "$second" ] || { echo "reprodutibilidade: ${check_files[*]} divergiram" >&2; exit 1; }
    echo "reprodutibilidade: ${check_files[*]} iguais nas duas execucoes"
  fi
  say "pronto: $OUT"
  ls -lh "$OUT"
}

main "$@"
