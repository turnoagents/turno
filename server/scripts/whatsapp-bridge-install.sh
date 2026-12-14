#!/usr/bin/env bash
# Install the pinned Node dependencies of the vendored WhatsApp bridge. Run once per checkout;
# it writes server/vendor/whatsapp-bridge/node_modules, which is ignored by git.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root/server/vendor/whatsapp-bridge"

if ! command -v npm >/dev/null 2>&1; then
  echo "npm is required to install the WhatsApp bridge dependencies." >&2
  exit 1
fi

npm ci --no-audit --no-fund
echo "WhatsApp bridge dependencies installed."
