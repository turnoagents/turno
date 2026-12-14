#!/usr/bin/env bash
#
# Install the official `grok` CLI, inside an image, pinned by version AND by SHA-256 per architecture.
#
# WHY IT IS INSTALLED HERE AND NOT BY THE PERSON. The server runs in a container, and the person
# connecting a plan has no shell there: "install the Grok CLI from the xAI site and come back" is a
# dead end on the product (CEO 15/11, the same conclusion as the Claude Plan). So the image carries it
# and connecting a plan is only authorizing it.
#
# WHY THE BINARY IS VERIFIED RATHER THAN TAKEN AS PUBLISHED. xAI does not publish a checksum beside
# the CLI download: `https://x.ai/cli/<version>` names the version, the artifact is
# `https://x.ai/cli/grok-<version>-linux-<arch>`, and there is no `manifest.json`, no `.sha256` and no
# `.sig` next to it (checked 15/11; both hosts, `x.ai` and the GCS fallback, answer 404 for all four).
# The npm package DOES carry integrity, and npm's own integrity is a SHA-512 of the tarball, which is
# not the SHA-256 of the binary a test can assert. So this script downloads the per-platform tarball
# from npm, checks the tarball against the pinned SHA-256 below, decompresses the exact `grok` binary
# and checks THAT against the pinned binary SHA-256 — two different checks, and neither is skipped.
#
# THE TWO HASHES WERE MEASURED FROM THE PUBLISHED PACKAGES, on 15/11:
#   @xai-official/grok-linux-x64     1.0.77  tarball 09025f57…  binary b702950a…  (201,655,392 bytes)
#   @xai-official/grok-linux-arm64   1.0.77  tarball 48efe9fa…  binary b30eee14…  (171,935,112 bytes)
# A version bump means re-measuring both, on both architectures; a stale hash fails the build, which
# is the point.
#
# WHAT IT LEAVES, in the same shape as `claude-code-install.sh` so one image can carry both:
#   <prefix>/bin/grok            the official binary, executable
#   <prefix>/grok.sha256         the hash of the installed binary, for the server to read
#   <prefix>/grok.env            the variables a shell or the server reads
#
# Usage: grok-install.sh <prefix> <version> <tarball sha256> <binary sha256> <arch: amd64|arm64>
#   e.g. grok-install.sh /opt/turno/grok 1.0.77 09025f57… b702950a… amd64
set -euo pipefail

PREFIX="${1:?prefix, such as /opt/turno/grok}"
VERSION="${2:?grok version, such as 1.0.77}"
TARBALL_SHA256="${3:?sha256 of the per-platform npm tarball}"
BINARY_SHA256="${4:?sha256 of the decompressed grok binary}"
TARGETARCH="${5:?architecture: amd64 or arm64}"

case "${TARGETARCH}" in
  amd64) PLATFORM=linux-x64 ;;
  arm64) PLATFORM=linux-arm64 ;;
  *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;;
esac

# The per-platform package, from the registry this image's own npm uses.
PKG="@xai-official/grok-${PLATFORM}"
TARBALL="https://registry.npmjs.org/${PKG}/-/${PKG#@xai-official/}-${VERSION}.tgz"

install -d -m 0755 "${PREFIX}/bin"
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT

# 1. The tarball, retried, then checked. A download that dies halfway leaves a file whose hash does
#    not match, and the check refuses it rather than unpacking a truncated binary.
echo "grok: downloading ${PKG}@${VERSION}"
curl -fsSL --retry 5 --retry-all-errors --max-time 900 -o "${WORK}/grok.tgz" "${TARBALL}"
echo "${TARBALL_SHA256}  ${WORK}/grok.tgz" | sha256sum -c -

# 2. The binary inside it. The package ships it brotli-compressed (`bin/grok.br`), which is why the
#    versioned binary cannot be hashed straight from the tarball entry.
tar xzf "${WORK}/grok.tgz" -C "${WORK}"
test -f "${WORK}/package/bin/grok.br" || {
  echo "grok: ${PKG}@${VERSION} has no package/bin/grok.br" >&2
  exit 1
}
# Bun is in every image that runs this (it is the server's own runtime), and its `zlib` decompresses
# brotli. The alternative was adding the `brotli` package to the image for one file.
bun -e '
  const zlib = require("node:zlib"), fs = require("node:fs");
  const [source, target] = process.argv.slice(1);
  fs.writeFileSync(target, zlib.brotliDecompressSync(fs.readFileSync(source)));
' "${WORK}/package/bin/grok.br" "${WORK}/grok"

# 3. The binary's own hash, before it is installed: the tarball check proves the package, this proves
#    the executable that will actually run.
echo "${BINARY_SHA256}  ${WORK}/grok" | sha256sum -c -
install -m 0755 "${WORK}/grok" "${PREFIX}/bin/grok"

# 4. A sanity check that does not depend on the checksum logic being right: the binary answers.
#    A build only ever installs its own architecture, so a refusal here is a real failure; the one
#    case that is not is running this script on a machine of another architecture (a developer
#    exercising the download on a Mac), which is reported and not treated as a broken artifact.
if ! "${PREFIX}/bin/grok" --version >/dev/null 2>&1; then
  if [ "$(uname -m)" = "x86_64" ] && [ "${TARGETARCH}" != "amd64" ] || [ "$(uname -m)" = "arm64" ] && [ "${TARGETARCH}" != "arm64" ]; then
    echo "grok: installed for ${TARGETARCH}; it cannot run on this $(uname -m) host (expected in a foreign-arch check)"
  else
    echo "grok: the installed binary does not answer --version" >&2
    exit 1
  fi
fi

# Written last, so an image that fails halfway ships no environment pointing at a binary that is not
# there. The hash in a file of its own because it depends on the architecture, and a Dockerfile `ENV`
# has no way to express one value per `TARGETARCH`; the server reads it when the variable is unset.
printf '%s\n' "${BINARY_SHA256}" >"${PREFIX}/grok.sha256"
chmod 0644 "${PREFIX}/grok.sha256"

cat >"${PREFIX}/grok.env" <<EOF
HERMES_GROK_EXECUTABLE=${PREFIX}/bin/grok
HERMES_GROK_SHA256=${BINARY_SHA256}
EOF
chmod 0644 "${PREFIX}/grok.env"

echo "grok: ${PREFIX}/bin/grok ($(wc -c <"${PREFIX}/bin/grok" | tr -d ' ') bytes, sha256 verified)"
