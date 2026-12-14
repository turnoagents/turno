#!/usr/bin/env bash
# Builds a macOS .dmg with the approved background and "drag to Applications" layout (#748).
#
#   scripts/build-mac-dmg.sh <path/to/Turno.app> <output.dmg> [volname]
#
# Window: 660x400, icons at 128 px, app at (165, 200), Applications at (495, 200).
# Combines 1x and @2x PNGs into a multi-resolution TIFF so Finder renders sharply on Retina.
set -euo pipefail

[ $# -ge 2 ] || { echo "usage: $0 <path/to/App.app> <output.dmg> [volname]" >&2; exit 2; }
APP_PATH=$1
OUT_DMG=$2
VOLNAME=${3:-Turno}
APP_NAME=$(basename "$APP_PATH")

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BG_1X="$ROOT/desktop/src-tauri/icons/dmg-background.png"
BG_2X="$ROOT/desktop/src-tauri/icons/dmg-background@2x.png"

[ -d "$APP_PATH" ] || { echo "missing app bundle: $APP_PATH" >&2; exit 1; }
[ -f "$BG_1X" ] || { echo "missing 1x background: $BG_1X" >&2; exit 1; }

WORK=$(mktemp -d)
MOUNT_DIR=""
cleanup() {
  if [ -n "$MOUNT_DIR" ] && [ -d "$MOUNT_DIR" ]; then
    hdiutil detach -quiet "$MOUNT_DIR" || hdiutil detach -force -quiet "$MOUNT_DIR" || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

STAGE="$WORK/stage"
mkdir -p "$STAGE/.background"
ditto "$APP_PATH" "$STAGE/$APP_NAME"
ln -s /Applications "$STAGE/Applications"

if [ -f "$BG_2X" ] && command -v tiffutil >/dev/null 2>&1; then
  BG_FILE="background.tiff"
  tiffutil -cathidpicheck "$BG_1X" "$BG_2X" -out "$STAGE/.background/$BG_FILE"
else
  BG_FILE="background.png"
  cp "$BG_1X" "$STAGE/.background/$BG_FILE"
fi

RW_DMG="$WORK/rw.dmg"
hdiutil create -quiet -volname "$VOLNAME" -srcfolder "$STAGE" -fs HFS+ -format UDRW "$RW_DMG"

ATTACH_OUT=$(hdiutil attach -readwrite -noverify -noautoopen "$RW_DMG")
MOUNT_DIR=$(printf '%s\n' "$ATTACH_OUT" | awk -F'\t' '/\/Volumes\// {print $NF; exit}')
[ -n "$MOUNT_DIR" ] || { echo "failed to mount $RW_DMG" >&2; exit 1; }

# Hide .background folder in Finder
SetFile -a V "$MOUNT_DIR/.background" 2>/dev/null || chflags hidden "$MOUNT_DIR/.background" || true

# Configure Finder window layout via AppleScript
osascript <<APPLESCRIPT
tell application "Finder"
  tell disk "$VOLNAME"
    open
    set current view of container window to icon view
    set toolbar visible of container window to false
    set statusbar visible of container window to false
    set the bounds of container window to {160, 140, 820, 540}
    set viewOptions to the icon view options of container window
    set arrangement of viewOptions to not arranged
    set icon size of viewOptions to 128
    set background picture of viewOptions to file ".background:$BG_FILE"
    set position of item "$APP_NAME" of container window to {165, 200}
    set position of item "Applications" of container window to {495, 200}
    update without registering applications
    delay 1
    close
    open
    delay 1
    close
  end tell
end tell
APPLESCRIPT

sync
hdiutil detach -quiet "$MOUNT_DIR"
MOUNT_DIR=""

rm -f "$OUT_DMG"
hdiutil convert -quiet "$RW_DMG" -format UDZO -imagekey zlib-level=9 -o "$OUT_DMG"
hdiutil verify -quiet "$OUT_DMG"
