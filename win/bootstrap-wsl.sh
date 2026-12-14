#!/usr/bin/env bash
#
# WIN-1, inside Ubuntu on WSL2: the tools the OpenBot stack and M5c need.
#
# Run from an Ubuntu terminal, as the person (not root), after the OpenBot Desktop
# installer has enabled WSL2 and prepared its Podman machine:
#
#   bash win/bootstrap-wsl.sh
#
# It installs Bun, Docker Engine (Ubuntu), Claude Code and Hermes, then creates
# ~/.openbot/m5c with the dedicated HOME/CLAUDE_CONFIG_DIR wrappers. It does not
# start the stack, log in to Claude, or run the real M5c proof.
# The desktop starts the same five services as on macOS through its pinned Compose project.
# Run this check inside the already started Hermes container, not in a second Ubuntu or as root.
# This mode never installs packages, resets volumes, or accesses credentials.
if [ "${1:-}" = "--desktop" ]; then
  [ "$(uname -s)" = "Linux" ] || { echo "runtime is not Linux" >&2; exit 1; }
  [ -x /opt/turno/hermes-runtime/python3 ] || { echo "Hermes runtime is missing" >&2; exit 1; }
  [ -d /opt/data ] && [ -w /opt/data ] || { echo "Hermes storage is unavailable" >&2; exit 1; }
  echo "desktop runtime ready"
  exit 0
fi

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ "$(id -u)" -eq 0 ]; then
  printf 'Run this as your user, not root.\n' >&2
  exit 1
fi
if [ -z "${WSL_DISTRO_NAME:-}" ] && ! grep -qi microsoft /proc/version 2>/dev/null; then
  printf 'This script must run inside WSL2 (Ubuntu), not on the Windows host.\n' >&2
  exit 1
fi
if ! command -v sudo >/dev/null 2>&1; then
  printf 'sudo is required to install Docker and the Ubuntu packages.\n' >&2
  exit 1
fi

# Check connectivity before apt or the installers can emit opaque errors.
if ! timeout 10 bash -c 'exec 3<>/dev/tcp/bun.sh/443' 2>/dev/null; then
  printf 'Sem conexão com a internet. Conecte o computador e tente novamente.\n' >&2
  exit 1
fi

printf 'WIN-1 bootstrap in %s\n' "${WSL_DISTRO_NAME:-WSL}"
export DEBIAN_FRONTEND=noninteractive
sudo -v

printf '\n== Ubuntu packages ==\n'
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  ca-certificates curl git jq lsof openssl unzip nodejs npm

printf '\n== Bun ==\n'
if command -v bun >/dev/null 2>&1; then
  printf 'bun already installed: %s\n' "$(bun --version)"
else
  curl -fsSL https://bun.sh/install | bash
fi
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"

printf '\n== Docker Engine ==\n'
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  printf 'docker already installed and answering: %s\n' "$(docker --version)"
elif command -v docker >/dev/null 2>&1; then
  printf 'docker is installed but this shell cannot use it yet.\n'
  sudo usermod -aG docker "${USER:-$(id -un)}" || true
  printf 'Run: close and reopen Ubuntu (or newgrp docker) after this script.\n'
else
  sudo install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg |
    sudo tee /etc/apt/keyrings/docker.asc >/dev/null
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\n' \
    "$(dpkg --print-architecture)" "$VERSION_CODENAME" |
    sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y --no-install-recommends \
    docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  sudo usermod -aG docker "${USER:-$(id -un)}"
  printf 'Docker installed. The script starts its daemon below; close and reopen Ubuntu before starting the stack.\n'
fi

if command -v docker >/dev/null 2>&1; then
  if ! sudo docker info >/dev/null 2>&1; then
    if command -v systemctl >/dev/null 2>&1 && [ "$(ps -p 1 -o comm= 2>/dev/null || true)" = "systemd" ]; then
      sudo systemctl enable --now docker || true
    else
      sudo service docker start || true
    fi
    sleep 1
  fi
  if sudo docker info >/dev/null 2>&1; then
    printf 'Docker daemon is running.\n'
  else
    printf 'Warning: Docker is installed but its daemon did not start; check "sudo service docker start" or "sudo systemctl status docker".\n' >&2
  fi
fi

printf '\n== Claude Code ==\n'
if command -v claude >/dev/null 2>&1; then
  printf 'claude already installed: %s\n' "$(claude --version 2>/dev/null || echo unknown)"
else
  curl -fsSL https://claude.ai/install.sh | bash
fi
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
for profile in "$HOME/.profile" "$HOME/.bashrc"; do
  touch "$profile"
  if ! grep -q 'openbot-win1-path' "$profile"; then
    printf '\n# openbot-win1-path\nexport PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"\n' >> "$profile"
  fi
done

printf '\n== Hermes ==\n'
if command -v hermes >/dev/null 2>&1; then
  printf 'hermes already installed: %s\n' "$(hermes --version 2>/dev/null || echo unknown)"
else
  # The upstream Linux installer supports these flags; skip the browser/computer-use
  # payloads for the beta machine, which are not needed by the M5c proof.
  curl -fsSL https://hermes-agent.nousresearch.com/install.sh |
    bash -s -- --non-interactive --skip-browser --skip-computer-use
fi

printf '\n== M5c home ==\n'
chmod 700 "$HOME/.openbot" 2>/dev/null || true
"$ROOT/win/m5c.sh" setup

cat <<'EOF'

Bootstrap finished.

Next:
  1. If Docker was just installed, close and reopen Ubuntu, then run from ~/OpenBot:
       bash win/bootstrap-wsl.sh
     It is idempotent and skips what is already installed.
  2. Log in to Claude:
       ~/.openbot/m5c/bin/login
  3. Check the credential file:
       stat -c '%a %n' ~/.openbot/m5c/claude-code-auth/.credentials.json
     (must print 600)
  4. Run the offline M5c proof:
       win/m5c.sh fake
  5. Start the stack in another Ubuntu terminal:
       win/m5c.sh stack

The real M5c proof is blocked until Atlas approves it:
       M5C_REAL_APPROVED=1 win/m5c.sh real
EOF
