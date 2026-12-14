#!/usr/bin/env bash
#
# Build, sign and publish one private macOS beta of Turno.
#
# The feed lives on the CAX11 behind Caddy, at BETA_URL. Nothing here touches the public
# `turnoagents/releases` repository, the official signing config, or `/opt/turno` of the app.
#
#   desktop/scripts/beta-release.sh 1.0.2-beta.2
#
# It is idempotent: the same version may be built and published again; the archive keeps its name
# and `latest.json` is replaced atomically after the archive and signature are in place, so the feed
# never points at a file that is not there.
set -euo pipefail

VERSION="${1:-}"
if [ -z "$VERSION" ]; then
  echo "uso: beta-release.sh <versão>   (ex.: 1.0.2-beta.2)" >&2
  exit 2
fi
if ! printf '%s' "$VERSION" | grep -Eq '^(0\.[0-9]+\.[0-9]+|[0-9]+\.[0-9]+\.[0-9]+-beta\.[0-9]+)$'; then
  echo "versão inválida: $VERSION (esperado 0.Y.Z ou X.Y.Z-beta.N)" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DESKTOP="$ROOT/desktop"

# THE APP'S VERSION IS ALSO THE SERVER IT ASKS FOR (#395). The app moves its installation to the
# release `v<CARGO_PKG_VERSION>` of turnoagents/releases (upgrade.rs `app_release`), while this
# script stamps the bundle with $VERSION. Every beta up to 1.0.3-beta.6 kept Cargo.toml at 1.0.1, so
# each new app still asked for the v1.0.1 server and the Mac never moved. Refuse that mismatch.
CARGO_VERSION="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$DESKTOP/src-tauri/Cargo.toml" | head -1)"
if [ "$CARGO_VERSION" != "$VERSION" ]; then
  echo "desktop/src-tauri/Cargo.toml diz $CARGO_VERSION e a beta é $VERSION: o app pediria o servidor v$CARGO_VERSION. Acerte o Cargo.toml e publique a release v$VERSION em turnoagents/releases antes." >&2
  exit 2
fi
BETA_URL="${BETA_URL:-https://app.turnoagents.com/desktop-beta}"
BETA_HOST="${BETA_HOST:-root@203.0.113.10}"
BETA_DIR="${BETA_DIR:-/var/lib/docker/volumes/turno_caddy-data/_data/turno-beta}"
BETA_SSH_KEY="${BETA_SSH_KEY:-$HOME/.ssh/turno_beta_ed25519}"
SIGNING_KEY_PATH="${TAURI_SIGNING_PRIVATE_KEY_PATH:-$HOME/.tauri/turno-updater.key}"

if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  if [ ! -r "$SIGNING_KEY_PATH" ]; then
    echo "chave de assinatura ausente: $SIGNING_KEY_PATH" >&2
    exit 2
  fi
  # Read into the environment only; never printed, never written to a file under the repo.
  export TAURI_SIGNING_PRIVATE_KEY
  TAURI_SIGNING_PRIVATE_KEY="$(cat "$SIGNING_KEY_PATH")"
fi
# The key was generated with `tauri signer generate --ci`, so it has no password. Defined but empty
# keeps the CLI from opening a password prompt, which fails in a build with no terminal.
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD-}"

# The Mac app is signed with one stable identity, so the Keychain keeps trusting it from one beta to
# the next. An ad-hoc signature changes with every build, and then macOS asks for the login password
# again. The identity "Turno Beta Signing" lives in the login Keychain, and codesign may use its key
# (the owner allowed it with "Always Allow"). Stop early if it is missing, rather than silently falling
# back to an ad-hoc signature.
export APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:-Turno Beta Signing}"
if ! security find-identity -v -p codesigning | grep -q "\"$APPLE_SIGNING_IDENTITY\""; then
  echo "identidade de assinatura não encontrada no chaveiro: $APPLE_SIGNING_IDENTITY" >&2
  exit 2
fi

cd "$DESKTOP"
echo "montando Turno $VERSION"
# A beta follows its own release (deployment_release::resolve_version), never `latest`: GitHub
# excludes pre-releases from `latest`, and the beta.10 app was sent to beta.7 by it. A pin left in
# the environment from another build would override that, so it is removed here and checked after.
unset OPENBOT_PINNED_DEPLOYMENT
# FROM BETA 20 THE APP RUNS THE TURNO MACHINE (#491): without vm-runtime it only knows Docker and
# the migration disk (#654) is never read. TURNO_RUNTIME=docker still forces the containers.
./node_modules/.bin/tauri build \
  --features vm-runtime \
  --config src-tauri/tauri.macos-beta.conf.json \
  --config "{\"version\":\"$VERSION\"}" \
  --bundles app

BUNDLE="$DESKTOP/src-tauri/target/release/bundle/macos"
APP="$BUNDLE/Turno.app"
TARBALL="$(find "$BUNDLE" -maxdepth 2 -type f \( -name 'Turno.app.tar.gz' -o -name "Turno_${VERSION}_aarch64.app.tar.gz" \) | head -1)"
SIG=""
if [ -n "$TARBALL" ] && [ -f "$TARBALL.sig" ]; then
  SIG="$TARBALL.sig"
else
  SIG="$(find "$BUNDLE" -maxdepth 2 -type f -name '*.sig' | head -1)"
fi
[ -d "$APP" ] || { echo "não encontrei $APP" >&2; exit 1; }
# THE PIN INSIDE THE APP IS PART OF THE RELEASE. A build from a sibling worktree that still had
# OPENBOT_PINNED_DEPLOYMENT set would carry another version's image manifest, and an installation
# would follow that version forever. Refuse it here, naming both versions.
# The app also compiles in release-policy.json (deployment_release.rs, include_bytes!), whose
# "version" follows its "$schema" line: that is the policy's own release, not a pin, so it is skipped.
PIN="$(strings "$APP/Contents/MacOS/Turno" \
  | awk '/release-policy\.schema\.json/ { skip = 1; next } /"version"[[:space:]]*:[[:space:]]*"v/ { if (!skip) { print; exit } } { skip = 0 }' \
  | grep -oE '"version"[[:space:]]*:[[:space:]]*"v[^"]*"' | head -1 | sed -E 's/.*"v/v/; s/"$//' || true)"
if [ -n "$PIN" ] && [ "$PIN" != "v$VERSION" ]; then
  echo "o app saiu pinado em $PIN, mas esta beta é v$VERSION: refaça com OPENBOT_PINNED_DEPLOYMENT apontando para v$VERSION ou sem pin" >&2
  exit 1
fi
[ -n "$TARBALL" ] || { echo "não encontrei o .app.tar.gz do updater" >&2; exit 1; }
[ -n "$SIG" ] || { echo "não encontrei a assinatura .sig do updater" >&2; exit 1; }
if codesign -dv "$APP" 2>&1 | grep -q '^Signature=adhoc'; then
  echo "o app saiu com assinatura ad-hoc: o macOS pediria a senha do chaveiro de novo" >&2
  exit 1
fi
# THE DESIGNATED REQUIREMENT MUST NOT PIN THE CDHASH (#604). The Keychain ACL trusts this
# requirement, not a single build: identifier + certificate root is stable across betas, while a
# cdhash changes with every binary and makes macOS ask for the login password after an update.
DESIGNATED="$(codesign -d -r- "$APP" 2>&1 || true)"
if printf '%s\n' "$DESIGNATED" | grep -qi 'cdhash'; then
  echo "o designated requirement prende o cdhash: a ACL do chaveiro não sobreviveria à atualização" >&2
  echo "$DESIGNATED" >&2
  exit 1
fi
if ! printf '%s\n' "$DESIGNATED" | grep -q 'certificate root'; then
  echo "o designated requirement não nomeia a raiz do certificado; confira a assinatura antes de publicar" >&2
  echo "$DESIGNATED" >&2
  exit 1
fi

# Sign the VM hypervisor binary (vfkit) with the same identity, hardened runtime and virtualization
# entitlement (#491 M7) whenever VM assets are staged for this beta.
VM_ASSETS_DIR="${VM_ASSETS_DIR:-$ROOT/dist/vm/$VERSION/arm64}"
VFKIT_ENTITLEMENTS="$ROOT/scripts/vm/virtualization.plist"
if [ -f "$VM_ASSETS_DIR/vfkit" ]; then
  [ -f "$VFKIT_ENTITLEMENTS" ] || { echo "falta $VFKIT_ENTITLEMENTS" >&2; exit 1; }
  VFKIT_TS_FLAG="--timestamp=none"
  case "$APPLE_SIGNING_IDENTITY" in
    "Developer ID"*) VFKIT_TS_FLAG="--timestamp" ;;
  esac
  codesign --force --options runtime "$VFKIT_TS_FLAG" \
    --entitlements "$VFKIT_ENTITLEMENTS" \
    --sign "$APPLE_SIGNING_IDENTITY" \
    "$VM_ASSETS_DIR/vfkit"
  codesign --verify --strict "$VM_ASSETS_DIR/vfkit"
  VFKIT_INFO="$(codesign -dv --entitlements - "$VM_ASSETS_DIR/vfkit" 2>&1)"
  if printf '%s\n' "$VFKIT_INFO" | grep -q '^Signature=adhoc'; then
    echo "vfkit saiu com assinatura ad-hoc" >&2
    exit 1
  fi
  if ! printf '%s\n' "$VFKIT_INFO" | grep -q 'flags=.*runtime'; then
    echo "vfkit saiu sem hardened runtime" >&2
    exit 1
  fi
  if ! printf '%s\n' "$VFKIT_INFO" | grep -q 'com.apple.security.virtualization'; then
    echo "vfkit saiu sem o entitlement com.apple.security.virtualization" >&2
    exit 1
  fi
fi

# BUILD_ONLY=<pasta> stops here: the signed app and updater archive are copied there, and nothing is
# uploaded. It is for test builds that must not reach the feed.
if [ -n "${BUILD_ONLY:-}" ]; then
  mkdir -p "$BUILD_ONLY"
  rm -rf "$BUILD_ONLY/Turno.app"
  cp -R "$APP" "$BUILD_ONLY/Turno.app"
  cp "$TARBALL" "$BUILD_ONLY/Turno-$VERSION.app.tar.gz"
  cp "$SIG" "$BUILD_ONLY/Turno-$VERSION.app.tar.gz.sig"
  echo "build de teste (sem publicar): $BUILD_ONLY/Turno.app"
  exit 0
fi

# Stable, URL-safe names. The feed is the only thing that changes between builds.
ARCHIVE="Turno-$VERSION.app.tar.gz"
SIGNATURE="Turno-$VERSION.app.tar.gz.sig"
cp "$TARBALL" "/tmp/$ARCHIVE"
cp "$SIG" "/tmp/$SIGNATURE"
chmod 644 "/tmp/$ARCHIVE" "/tmp/$SIGNATURE"

# `NOTES_FILE=caminho.json` is what the update card shows as what is new: a JSON object with the
# lines in each language, {"pt":[...],"en":[...]}. Its text becomes `notes`, untouched. Without it,
# `notes` stays the plain line below, which the card does not list.
NOTES="Turno $VERSION — beta privada"
if [ -n "${NOTES_FILE:-}" ]; then
  [ -f "$NOTES_FILE" ] || { echo "não encontrei NOTES_FILE: $NOTES_FILE" >&2; exit 1; }
  jq -e 'type == "object"' "$NOTES_FILE" >/dev/null || { echo "NOTES_FILE precisa ser um JSON {pt:[...],en:[...]}" >&2; exit 1; }
  NOTES="$(jq -c . "$NOTES_FILE")"
fi

LATEST="$(mktemp /tmp/turno-beta-latest.XXXXXX.json)"
jq -n \
  --arg version "$VERSION" \
  --arg notes "$NOTES" \
  --arg pub_date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg url "$BETA_URL/$ARCHIVE" \
  --arg signature "$(cat "$SIG")" \
  '{version:$version,notes:$notes,pub_date:$pub_date,platforms:{"darwin-aarch64":{url:$url,signature:$signature}}}' \
  > "$LATEST"

SSH=(ssh -i "$BETA_SSH_KEY" -o BatchMode=yes "$BETA_HOST")
SCP=(scp -i "$BETA_SSH_KEY" -o BatchMode=yes)
"${SSH[@]}" "mkdir -p '$BETA_DIR' && chmod 755 '$BETA_DIR'"

# Archive and signature first; the feed is replaced last.
"${SCP[@]}" "/tmp/$ARCHIVE" "$BETA_HOST:$BETA_DIR/.$ARCHIVE.tmp"
"${SCP[@]}" "/tmp/$SIGNATURE" "$BETA_HOST:$BETA_DIR/.$SIGNATURE.tmp"
"${SCP[@]}" "$LATEST" "$BETA_HOST:$BETA_DIR/.latest.json.tmp"
"${SSH[@]}" "cd '$BETA_DIR' && mv -f '.$ARCHIVE.tmp' '$ARCHIVE' && mv -f '.$SIGNATURE.tmp' '$SIGNATURE' && mv -f '.latest.json.tmp' 'latest.json' && chmod 644 '$ARCHIVE' '$SIGNATURE' 'latest.json'"

# The feed is the contract: a 200 that names this version, and the two files it links are served.
PUBLISHED="$(curl -fsS "$BETA_URL/latest.json")"
printf '%s' "$PUBLISHED" | jq -e --arg version "$VERSION" '.version == $version' >/dev/null
printf '%s' "$PUBLISHED" | jq -r '.platforms["darwin-aarch64"].url' | grep -qx "$BETA_URL/$ARCHIVE"
curl -fsSI "$BETA_URL/$ARCHIVE" >/dev/null
curl -fsSI "$BETA_URL/$SIGNATURE" >/dev/null

rm -f "/tmp/$ARCHIVE" "/tmp/$SIGNATURE" "$LATEST"
echo "feed: $BETA_URL/latest.json"
echo "versão: $VERSION"
echo "assinatura: ${SIG#$BUNDLE/}"
