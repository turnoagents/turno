#!/bin/sh
# Ask the running Turno for a fresh one-use entry link (#425).
#
# The link scripts/start.sh prints is single use and expires in 60 seconds. This asks for another,
# reading the installation secret from its 0400/0600 file and never printing it. The token travels
# in a header from this process to the local server; neither the link nor this output carries it.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FILE="${OPENBOT_INSTALL_TOKEN_FILE:-$ROOT/.openbot/install-token}"
APP_PORT="${APP_PORT:-3010}"
SERVER_PORT="${SERVER_PORT:-3001}"

if [ ! -s "$FILE" ]; then
  echo "No installation secret at $FILE. Start Turno with scripts/start.sh first." >&2
  exit 1
fi

ANSWER="$(curl -fsS --max-time 8 -X POST \
  "http://localhost:$SERVER_PORT/api/install/entry-code" \
  -H "x-openbot-install-token: $(cat "$FILE")" 2>/dev/null || true)"
CODE="$(printf '%s' "$ANSWER" | sed -n 's/.*"code":"\([^"]*\)".*/\1/p')"

if [ -z "$CODE" ]; then
  echo "The server gave no entry code. Is Turno running on port $SERVER_PORT, and is the app up to date?" >&2
  exit 1
fi

printf 'http://localhost:%s/api/install/enter?code=%s&to=/\n' "$APP_PORT" "$CODE"
