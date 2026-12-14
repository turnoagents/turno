#!/usr/bin/env bash
# Platform-owned Hermes runtime: the pinned upstream source plus its own hash-verified dependency
# environment, all under one root. The operator's ~/.hermes and shell profile are never written.
#
# How the isolation works:
#   HOME, HERMES_HOME and HERMES_RUNTIME_DIR point inside the runtime root, so every path the
#   upstream installer derives from them stays there. The installer runs with --runtime-only,
#   which stops right after the PM dependency install: no .env, no launchers, no shell edits,
#   no skills sync.
#
# Source: GitHub's archive of exactly PIN, checked against ARCHIVE_SHA256 before anything is
# extracted. A git fetch by SHA stalled on this network, so the archive is used instead. It matches
# the commit file for file except CRLF line endings in 39 Windows .ps1 scripts, which do not matter
# on macOS or Linux. Every patch in server/scripts/hermes-patches is then applied in name order; the
# installer stops if one does not apply, and re-patches a reused runtime that lacks one.
#
# Usage:
#   server/scripts/hermes-runtime-install.sh
#   OPENBOT_HERMES_RUNTIME=/some/dir server/scripts/hermes-runtime-install.sh
#
# Output: the two server variables, also written to <root>/runtime.env (no secrets in it):
#   HERMES_MODEL_ACCOUNTS_SOURCE=<root>/src
#   HERMES_MODEL_ACCOUNTS_PYTHON=<root>/hermes/installs/.../venv/bin/python3
#
# Idempotent: the same pin reuses the source, and PM re-verifies the environment by hash.
# Upstream: NousResearch/hermes-agent, MIT licence (kept in <root>/src/LICENSE).

set -euo pipefail

PIN="3b421578588243f920886e6fe79a6faa87ea026e"
ARCHIVE_URL="https://codeload.github.com/NousResearch/hermes-agent/tar.gz/$PIN"
ARCHIVE_SHA256="2525046f165880c22f177f2214c8da3e26c58cb0aeab5bd09aad940556538897"
RUNTIME="${OPENBOT_HERMES_RUNTIME:-$HOME/.openbot/hermes-runtime}"

fail() {
  printf 'hermes-runtime-install: %s\n' "$*" >&2
  exit 1
}

# Linux ships sha256sum; macOS ships shasum. Both take the file and print the digest first.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

mkdir -p "$RUNTIME"
chmod 700 "$RUNTIME"
RUNTIME="$(cd "$RUNTIME" && pwd)"
PATCH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/hermes-patches"
PATCHES=()
while IFS= read -r file; do
  PATCHES+=("$file")
done < <(find "$PATCH_DIR" -maxdepth 1 -type f -name '*.patch' | LC_ALL=C sort)
[ "${#PATCHES[@]}" -gt 0 ] || fail "no Hermes patches found in $PATCH_DIR"
SRC="$RUNTIME/src"
PIN_FILE="$RUNTIME/source.pin"

# A runtime records each patch it carries, by the patch file's own sha256, under .openbot-patches.
# A reused runtime gets only the patches it does not record yet.
apply_patches() {
  root="$1"
  state="$2"
  mkdir -p "$state"
  for file in "${PATCHES[@]}"; do
    sum="$(sha256_of "$file")"
    [ -f "$state/$sum" ] && continue
    ( cd "$root" && patch -p1 --batch --forward < "$file" ) \
      || fail "patch $(basename "$file") does not apply to the pinned source"
    printf '%s\n' "$(basename "$file")" > "$state/$sum"
  done
}

# 1. Pinned source. Reused when it already holds PIN; otherwise downloaded and verified.
if [ ! -f "$PIN_FILE" ] || [ "$(cat "$PIN_FILE")" != "$PIN" ] || [ ! -f "$SRC/LICENSE" ]; then
  work="$RUNTIME/src.download"
  rm -rf "$work"
  mkdir -p "$work"
  curl -fsSL --retry 3 --max-time 300 -o "$work/archive.tar.gz" "$ARCHIVE_URL" \
    || fail "could not download $ARCHIVE_URL"
  got="$(sha256_of "$work/archive.tar.gz")"
  [ "$got" = "$ARCHIVE_SHA256" ] || fail "archive sha256 is $got, expected $ARCHIVE_SHA256; refusing it"
  tar -xzf "$work/archive.tar.gz" -C "$work" --strip-components=1
  rm -f "$work/archive.tar.gz"
  apply_patches "$work" "$work/.openbot-patches"
  rm -rf "$SRC"
  mv "$work" "$SRC"
  printf '%s\n' "$PIN" > "$PIN_FILE"
fi
[ -f "$SRC/LICENSE" ] || fail "upstream LICENSE missing; refusing to run"
grep -q "MIT" "$SRC/LICENSE" || fail "upstream LICENSE is not MIT; review before use"
[ -f "$SRC/setup-hermes.sh" ] || fail "upstream setup-hermes.sh missing"

# 1b. Runtime reused from an earlier install: apply the patches it does not carry yet. A patch that
# no longer applies means the source is too different to patch, so the operator reinstalls cleanly.
apply_patches "$SRC" "$SRC/.openbot-patches"
grep -q "openbot_fallback_reasoning" "$SRC/agent/route_binding.py" \
  || fail "route patch is missing from the runtime source"

# 2. Upstream installer, confined to the runtime root.
export HOME="$RUNTIME/home"
export HERMES_HOME="$RUNTIME/hermes"
export HERMES_RUNTIME_DIR="$RUNTIME/store"
mkdir -p "$HOME" "$HERMES_HOME" "$HERMES_RUNTIME_DIR"
( cd "$SRC" && bash ./setup-hermes.sh --runtime-only ) || fail "upstream runtime install failed"

# 3. Locate the dependency environment this install committed.
PY="$(find "$HERMES_HOME/installs" -path '*/environments/*/venv/bin/python3' \( -type f -o -type l \) 2>/dev/null | sort | head -n 1)"
[ -n "$PY" ] || fail "no dependency environment under $HERMES_HOME/installs"

# 4. Smoke check: the environment imports the pinned source.
"$PY" -I -c "
import sys
sys.path.insert(0, '$SRC')
import hermes_bootstrap  # noqa: F401
import agent.credential_pool  # noqa: F401
" || fail "the environment cannot import the pinned source"

{
  printf 'HERMES_MODEL_ACCOUNTS_SOURCE=%s\n' "$SRC"
  printf 'HERMES_MODEL_ACCOUNTS_PYTHON=%s\n' "$PY"
} > "$RUNTIME/runtime.env"
chmod 600 "$RUNTIME/runtime.env"

cat "$RUNTIME/runtime.env"
echo "hermes-runtime-install: ok (pin $PIN)"
