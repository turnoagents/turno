#!/usr/bin/env bash
#
# Install the official Claude Code CLI and the ACP adapter that runs it, inside an image.
#
# WHY THE BINARY IS DOWNLOADED FROM ANTHROPIC AND NOT TAKEN FROM NPM. The npm package
# `@anthropic-ai/claude-agent-sdk-linux-x64` also contains a `claude` binary, and it is NOT the
# published Claude Code: at SDK 0.3.322 it is 326 MB with SHA-256 bfb3703a…, while the official
# 2.1.325 build for the same architecture is 365,842,960 bytes with SHA-256 0dc4f4a9… (measured,
# 14/11). Running the npm one would be running a binary nobody pinned against Anthropic's manifest.
# So this script takes the binary from the release manifest and refuses anything whose checksum does
# not match it, which is also what the server does at boot (`HERMES_CLAUDE_CODE_SHA256`).
#
# The adapter itself comes from `server/claude-agent-acp`'s lockfile, because that one is the
# reviewed package: Apache-2.0, pinned, with its own integrity check by npm.
#
# NOTHING HERE IS SPECIFIC TO ONE IMAGE. The server and the Hermes gateway both need the pair, and
# two copies of this logic would drift: the Dockerfiles call it with their own prefixes.
#
# Usage: install.sh <prefix> <claude version> <sha256 for this architecture> <arch: amd64|arm64>
#   e.g. install.sh /opt/turno/claude 2.1.325 0dc4f4a9... amd64
#
# Leaves:
#   <prefix>/bin/claude                      the official binary, executable
#   <prefix>/claude-agent-acp/               the adapter, `npm ci` from the lockfile
#   <prefix>/claude-code.env                 EXECUTABLE, SHA256 and ACP_COMMAND for a shell to read
set -euo pipefail

PREFIX="${1:?prefix, such as /opt/turno/claude}"
VERSION="${2:?claude code version, such as 2.1.325}"
SHA256="${3:?sha256 of the binary for this architecture}"
TARGETARCH="${4:?architecture: amd64 or arm64}"
SOURCE_DIR="${SOURCE_DIR:-/tmp/scripts}" # where the Dockerfile copied server/claude-agent-acp

case "${TARGETARCH}" in
  amd64) PLATFORM=linux-x64 ;;
  arm64) PLATFORM=linux-arm64 ;;
  *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;;
esac

BASE="https://downloads.claude.ai/claude-code-releases/${VERSION}/${PLATFORM}/claude"

install -d -m 0755 "${PREFIX}/bin" "${PREFIX}/claude-agent-acp"

# The binary: retried, then verified, then made executable. A download that dies halfway leaves a
# file whose checksum does not match, so the next line refuses it rather than shipping it.
echo "claude: downloading ${VERSION} (${PLATFORM})"
curl -fsSL --retry 5 --retry-all-errors --max-time 600 -o "${PREFIX}/bin/claude" "${BASE}"
echo "${SHA256}  ${PREFIX}/bin/claude" | sha256sum -c -
chmod 0755 "${PREFIX}/bin/claude"
# The binary is huge and statically linked; stripping it is what the official installer does not do,
# so it is not done here either: a byte changed is a binary that no longer matches its checksum.

# The adapter, from this repository's reviewed lockfile.
cp "${SOURCE_DIR}/claude-agent-acp/package.json" \
  "${SOURCE_DIR}/claude-agent-acp/package-lock.json" \
  "${PREFIX}/claude-agent-acp/"
(
  cd "${PREFIX}/claude-agent-acp"
  npm ci --omit=dev --no-audit --no-fund
  # The SDK ships its own `claude` per platform as an optional dependency, and the adapter falls
  # back to it when CLAUDE_CODE_EXECUTABLE is unset. It is the npm build, not the published one
  # (see the header), so it is removed: with it gone the fallback fails loudly instead of quietly
  # running a different binary. The env var below is what points the adapter at the pinned one.
  rm -rf node_modules/@anthropic-ai/claude-agent-sdk-linux-* \
         node_modules/@anthropic-ai/claude-agent-sdk-darwin-* \
         node_modules/@anthropic-ai/claude-agent-sdk-win32-*
)

# The three variables the server reads, in one file every image can source. Written last, so an
# image that fails halfway ships no environment pointing at a binary that is not there.
#
# CLAUDE_CODE_EXECUTABLE is the adapter's own variable (`dist/claude-cli.js`), not ours: it is what
# makes the ACP spawn the binary this script verified. The HERMES_* three are what the server reads
# to provision a Claude Plan profile at all.
#
# THE HASH IN A FILE OF ITS OWN, because it depends on the architecture and a Dockerfile `ENV` has no
# way to express one value per `TARGETARCH`. The server reads this when HERMES_CLAUDE_CODE_SHA256 is
# not set, so an image is provisionable with no manual configuration and the value it uses is the one
# this script checked, not a copy somebody typed.
printf '%s\n' "${SHA256}" >"${PREFIX}/claude-code.sha256"
chmod 0644 "${PREFIX}/claude-code.sha256"

cat >"${PREFIX}/claude-code.env" <<EOF
CLAUDE_CODE_EXECUTABLE=${PREFIX}/bin/claude
HERMES_CLAUDE_CODE_EXECUTABLE=${PREFIX}/bin/claude
HERMES_CLAUDE_CODE_SHA256=${SHA256}
HERMES_CLAUDE_CODE_ACP_COMMAND=${PREFIX}/claude-agent-acp/node_modules/.bin/claude-agent-acp
EOF
chmod 0644 "${PREFIX}/claude-code.env"

echo "claude: ${PREFIX}/bin/claude ($(stat -c %s "${PREFIX}/bin/claude") bytes, sha256 verified)"
