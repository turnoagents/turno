#!/usr/bin/env bash
# The .env the VPS installer writes, on stdout.
#
# A SEPARATE FILE BECAUSE THE TEST MUST SEE THE REAL THING. The installer sources this with the same
# variables it already resolved; a test runs it directly with the same variables and reads the file
# that would be written. Keeping the list in one place is what makes "the installer writes
# TRUSTED_ORIGINS" a fact a test can check on any machine, instead of a string copied into a test.
#
# Inputs (all required unless a default is shown):
#   PUBLIC_URL, MODE, DOMAIN, ALT_DOMAIN, EMAIL, IMAGE, HTTP_PORT, HTTPS_PORT, BETTER_AUTH_SECRET,
#   KEY_ENCRYPTION_KEY, WORKER_SHARED_SECRET, HERMES_API_KEY, MANAGED_AGENT_TOKEN,
#   HERMES_MCP_TOKEN (default: MANAGED_AGENT_TOKEN),
#   HERMES_IMAGE (turno-hermes:local), HERMES_ENV (empty), TURNO_MEMORY_LIMIT (3584m)
set -euo pipefail

: "${PUBLIC_URL:?vps-env.sh: PUBLIC_URL is required}"
: "${MODE:?vps-env.sh: MODE is required}"
: "${EMAIL:?vps-env.sh: EMAIL is required}"
: "${IMAGE:?vps-env.sh: IMAGE is required}"

ALT_URL=""
if [ "$MODE" = "domain" ] && [ -n "${ALT_DOMAIN:-}" ]; then
  ALT_URL="https://$ALT_DOMAIN"
fi

cat <<EOF
TURNO_MODE=$MODE
TURNO_IMAGE=$IMAGE
TURNO_PULL_POLICY=missing
TURNO_DOMAIN=${DOMAIN:-}
TURNO_ALT_DOMAIN=${ALT_DOMAIN:-}
TURNO_ACME_EMAIL=${EMAIL:-}
HTTP_PORT=${HTTP_PORT:-80}
HTTPS_PORT=${HTTPS_PORT:-443}
TURNO_MEMORY_LIMIT=${TURNO_MEMORY_LIMIT:-3584m}
PUBLIC_URL=$PUBLIC_URL
BETTER_AUTH_URL=$PUBLIC_URL
OPENBOT_PUBLIC_URL=$PUBLIC_URL
OPENBOT_APP_URL=$PUBLIC_URL
# THE LOGIN COMES FROM THIS ORIGIN, AND THE SERVER MUST BE TOLD SO. The auth layer refuses a request
# whose origin is not in this list, and its default is three loopback addresses for a laptop — so
# behind Caddy on https://DOMAIN every sign-in failed with "Invalid origin" although the app itself
# loaded. The public URL is exactly the origin a browser sends, plus the alternative name while
# it exists, so the old address can still sign in during the change.
TRUSTED_ORIGINS=$PUBLIC_URL${ALT_URL:+,$ALT_URL}
OPENBOT_PASSWORD_AUTH=true
OPENBOT_PERSISTENCE=postgres
OPENBOT_EDITION=team
# ONE COMPUTER FOR EVERYBODY IN THE COMPANY, AND THE INSTALLER SAYS SO (#406 S-01).
#
# The single container has no supervisor and no per-person computer: every Bot of every person runs
# on the same one, so one person's agent can read what another person's agent wrote. That is today's
# documented shape, and the server will refuse to boot the team edition without this flag once #405
# lands. It belongs in the file rather than in a comment because the flag is the acknowledgement, and
# the installer prints, in both languages, that a second person needs a computer per person first.
ALLOW_SHARED_COMPUTER=1
TENANT_PACKAGE_DIR=/app/examples/empresa
INITIAL_ADMIN_EMAILS=$EMAIL
# THE COMPUTER AND THE API SHARE THIS CONTAINER. The image's gh wrapper asks this endpoint for the
# person's TurnoGit token during a run; on the VPS the loopback is the direct path, and the server's
# fallback (publicUrl + /internal/...) would leave through Caddy. The value never leaves the container.
TURNO_GH_TOKEN_URL=${TURNO_GH_TOKEN_URL:-http://127.0.0.1:3001/internal/computer/github-token}
BETTER_AUTH_SECRET=${BETTER_AUTH_SECRET:-}
KEY_ENCRYPTION_KEY=${KEY_ENCRYPTION_KEY:-}
WORKER_SHARED_SECRET=${WORKER_SHARED_SECRET:-}
HERMES_API_KEY=${HERMES_API_KEY:-}
MANAGED_AGENT_TOKEN=${MANAGED_AGENT_TOKEN:-}
# THE CLAUDE AND GROK PLAN ROUTES ARE MOUNTED ONLY WHEN THIS HOME EXISTS. /opt/data is a root-owned
# volume; the API is apiuser, so the profiles live in their own 0700 directory, never at the root.
# The image and its boot helper create both /opt/data/profiles and /opt/data/model-accounts.
#
# HERMES_MCP_TOKEN is the header the profile's MCP bridge presents. The kit already mints
# MANAGED_AGENT_TOKEN and the server falls back to it, but naming it here keeps the two explicit.
# HERMES_BASE_URL, HERMES_BRIDGE_HOST and HERMES_INSTALLATION stay unset on purpose: this is the
# single container, with no separate hermes gateway to reach or disconnect.
HERMES_PROFILES_HOME=/opt/data/profiles
# The staged import bundle belongs on the persistent data volume, never in the container's /tmp.
# The API and the import script both read this path; the folder is 0700 for the API user.
TURNO_IMPORT_STAGING_DIR=/opt/data/imports
HERMES_MCP_TOKEN=${HERMES_MCP_TOKEN:-$MANAGED_AGENT_TOKEN}
HERMES_IMAGE=${HERMES_IMAGE:-turno-hermes:local}
${HERMES_ENV:-}
EOF
