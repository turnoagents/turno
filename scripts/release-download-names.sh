#!/usr/bin/env bash
# Prints the fixed name a release attaches an installer under.
#
# Usage: release-download-names.sh <installer file>
#        release-download-names.sh --all    every fixed name, one per line
#
# Tauri puts the product name and the version in every installer's file name,
# `Turno_1.1.0-beta.7_x64-setup.exe`, so a link to `releases/latest/download/<that name>` breaks with
# the next release. Each installer is also attached under a name without the version, and a web page
# links to that one. These names are a public address, so they are not derived from a variable
# somewhere else: changing one breaks every page that links to it.
#
# THE FIXED NAMES ARE `Turno-…` (#444). They were `OpenBot-…`, which are the upstream project's
# addresses and were never published on `turnoagents/releases` — the links people use today are
# `downloads.copilotkit.ai/latest/OpenBot-…`, and those keep pointing at the upstream release.
#
# THE INSTALLER'S OWN PREFIX IS NOT THE SAME QUESTION. `productName` is `Turno`, so Tauri names the
# installer `Turno_1.1.0-beta.7_x64-setup.exe`; releases published before the rename carry
# `OpenBot_…`. Both are read, because both are on the repository, and either maps to the one
# `Turno-…` name. (macOS signing still names the updater archives `OpenBot-darwin-<arch>.app.tar.gz`
# — `latest.json` points at those — so the two spellings coexist on purpose.)
#
# A file that is not one of the known installers fails, so a new platform or a renamed product is
# noticed instead of being published without a stable link.
set -euo pipefail

# Every fixed name. A stable release becomes Latest only once each of these is on it, signed
# (scripts/release-make-latest.sh), so a new one here is one more installer it waits for.
if [ "${1:-}" = --all ]; then
  printf '%s\n' Turno-mac-arm64.dmg Turno-mac-x64.dmg Turno-windows-x64-setup.exe
  exit 0
fi

name="$(basename "${1:?usage: release-download-names.sh <installer file>}")"
# The product folder Tauri builds into: `Turno_<version>_…` today, `OpenBot_<version>_…` before the
# rename. One more prefix is a line here and nothing else.
product='(Turno|OpenBot)'
if [[ "$name" =~ ^${product}_[^_]+_aarch64\.dmg$ ]]; then
  echo Turno-mac-arm64.dmg
elif [[ "$name" =~ ^${product}_[^_]+_x64\.dmg$ ]]; then
  echo Turno-mac-x64.dmg
elif [[ "$name" =~ ^${product}_[^_]+_x64-setup\.exe$ ]]; then
  echo Turno-windows-x64-setup.exe
else
  echo "::error::$name is not an installer with a fixed download name. Add it to scripts/release-download-names.sh and docs/releasing.md." >&2
  exit 1
fi
