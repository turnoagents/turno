#!/usr/bin/env bash
# Exercises the real support script with fake system commands and an isolated HOME.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/turno-bootstrap-test.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/bin" "$scratch/home" "$scratch/project/win"
cp "$root/win/bootstrap-wsl.sh" "$scratch/project/win/bootstrap-wsl.sh"
printf '#!/bin/sh\nexit 0\n' > "$scratch/project/win/m5c.sh"
cat > "$scratch/bin/id" <<'MOCK'
#!/bin/sh
case "${1:-}" in -u) echo 1000;; -un) echo testuser;; *) exit 1;; esac
MOCK
cat > "$scratch/bin/timeout" <<'MOCK'
#!/bin/sh
[ "${TEST_NETWORK:-ok}" = ok ]
MOCK
cat > "$scratch/bin/sudo" <<'MOCK'
#!/bin/sh
if [ "${1:-}" = usermod ]; then printf '%s\n' "$*" >> "$TEST_LOG"; fi
exit 0
MOCK
printf '#!/bin/sh\nexit 1\n' > "$scratch/bin/docker"
for tool in bun claude hermes; do printf '#!/bin/sh\necho test\n' > "$scratch/bin/$tool"; done
chmod +x "$scratch/bin/"* "$scratch/project/win/m5c.sh"
export PATH="$scratch/bin:/usr/bin:/bin" HOME="$scratch/home" WSL_DISTRO_NAME=Ubuntu TEST_LOG="$scratch/usermod.log"
unset USER
TEST_NETWORK=ok bash "$scratch/project/win/bootstrap-wsl.sh" > "$scratch/success.log" 2>&1
grep -qx 'usermod -aG docker testuser' "$TEST_LOG"
if TEST_NETWORK=down bash "$scratch/project/win/bootstrap-wsl.sh" > "$scratch/offline.log" 2>&1; then
  echo 'expected an offline failure' >&2; exit 1
fi
grep -q 'Sem conexão com a internet' "$scratch/offline.log"
echo 'bootstrap: missing USER and offline cases passed'
