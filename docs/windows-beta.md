# WIN-1 beta guide — OpenBot on Windows through WSL2

This is the guide for the first Windows beta. It runs the OpenBot stack, Hermes, the M5c proof and the Bot's computer **inside Ubuntu on WSL2**; the Windows side only runs the OpenBot Desktop app and the container engine it already installs. Native Windows support for `agent-computer` and for Hermes' provisioner is out of scope.

Target: **x64 Windows 10 21H2+ or Windows 11**, 16 GB RAM recommended, 30 GB free disk. Windows on ARM inside an Apple-silicon VM cannot run WSL2; use an x64 machine.

## 0. What the beta tester needs

- The signed OpenBot Windows installer (`OpenBot-windows-x64-setup.exe`).
- An OpenBot account / CopilotKit sign-in and a model key (for the stack in step 8). The beta owner provides the model key privately; never paste it into chat.
- The repository at the commit this guide names (step 2). `win/` and this guide are part of the tree; there is no separate bundle to download.
- A Claude account only to rehearse the login in step 5. **The fake M5c proof in step 6 needs no Claude account.** The real M5c proof needs Atlas's written OK and is not a beta step.
- About 45–60 minutes for the first install (WSL, reboot, Docker, Hermes).

## 1. Install the desktop app

On a Windows x64 computer, download the beta installer from the official Turno download page,
run it and open Turno. The beta installer is unsigned; Windows may display a publisher warning.
Confirm the download source before continuing.

**On a brand-new Windows account, finish Windows' own first-run screens first.** A freshly created
local account shows "Choose privacy settings for your device", and the first WSL start opens its own
"Welcome to Windows Subsystem for Linux" window; either one can sit above Turno's window, so Turno
looks like it did not open while it is running behind them. Dismiss those windows (or finish them)
before opening Turno, and if Turno still does not appear, look for it on the taskbar.

Turno checks the computer, offers to enable the Windows features it needs, and prepares its local
services. Windows may ask an administrator to approve the change. If a restart is needed, save
your work and choose **Reiniciar agora**. After signing back in, Turno resumes when it opens; if
it does not open automatically, open it from the Start menu. Follow the setup progress on screen,
then connect a model inside Turno before starting a conversation.

**Coming from the app's old name (OpenBot):** an installation of it is not updated in place. Install
Turno from the installer as a fresh installation; it does not pick up the earlier one. Once Turno is
open and working, these folders from the old installation can be deleted, and nothing Turno uses
depends on them:

| Path | What it was |
|---|---|
| `C:\Users\<you>\OpenBot` | The old installation's deployment folder (the equivalent of today's `~/Turno`) |
| `%LOCALAPPDATA%\OpenBot` | The old Recorder host files and the browser profile earlier versions kept |
| `%APPDATA%\ai.copilotkit.openbot.desktop` | The old app's settings and saved window state |
| `%LOCALAPPDATA%\ai.copilotkit.openbot.desktop` | The old app's local data and telemetry |
| `%LOCALAPPDATA%\Programs\OpenBot` | The old per-user install folder, if the app was installed there |

Do not delete the `turno-desktop-*` containers or the `~/Turno` folder before the new installation
is finished: that is where the current one keeps its data.

If Turno says virtualization is disabled, enable Intel VT-x or AMD-V in the computer's firmware
settings. If Windows runs inside a virtual machine, its host must provide nested virtualization.
The initial install and recovery after a restart still require validation on a Windows x64 PC.

### Support and development scripts

The remaining steps are for diagnosis and the separate M5c development proof. They are not part of
the normal desktop installation. The standalone scripts use a separate Ubuntu distribution and
should not be run against an active desktop stack: both can use the same ports. Close Turno before
using that support route.

## 2. Open Ubuntu and get the checkout

From the Start menu, open **Ubuntu**, then:

```sh
cd ~
git clone https://github.com/CopilotKit/OpenBot.git OpenBot
cd OpenBot
git checkout b33d01f3
```

`b33d01f3` is the commit this guide was written against, and it already carries `win/` and this guide — there is **no bundle to extract any more**. (Earlier drafts of this guide pinned `8265ea79` and asked for a zip overlay; that was only while the WIN-1 files lived outside main. They are in the tree now, so the checkout alone is complete.)

If `git clone` asks for GitHub credentials, use the account the beta owner gave you; the repository is not public for every tester.

Keep the checkout in the Linux filesystem (`~/OpenBot`), **not** `/mnt/c/...`: permissions, file modes and file-watching are unreliable across the Windows/Linux boundary, and the M5c credential mode check depends on real Linux permissions.

If `git` is missing:

```sh
sudo apt-get update && sudo apt-get install -y git
```

## 3. Bootstrap the Ubuntu side

From `~/OpenBot`:

```sh
bash win/bootstrap-wsl.sh
```

It installs, idempotently:

- Ubuntu packages: `curl`, `git`, `jq`, `lsof`, `openssl`, `unzip`, `nodejs`, `npm`;
- Bun (if absent), and keeps `~/.bun/bin` and `~/.local/bin` on the PATH in `.profile`/`.bashrc`;
- Docker Engine and the Compose plugin (Ubuntu's official Docker repository), adds your user to the `docker` group, and **starts the daemon** (`systemctl enable --now docker` or `service docker start`);
- Claude Code (official installer, `~/.local/bin/claude`);
- Hermes (official Linux installer, non-interactive, without the browser/computer-use payloads);
- `~/.openbot/m5c`, the dedicated Claude HOME (`claude-code-home`, `0700`), the config dir (`claude-code-auth`, `0700`) and the `claude`/`login`/`status` wrappers (`0700`). The `claude` wrapper exports both dedicated directories itself.

If the script says Docker was just installed, **close and reopen Ubuntu** (or run `newgrp docker`) so the group applies, then run `bash win/bootstrap-wsl.sh` again. It skips what is already there.

## 4. Run the preflight from Windows

The checkout is inside WSL, so run PowerShell from its UNC path. In Windows 11 / modern Windows 10:

```powershell
cd "\\wsl.localhost\Ubuntu\home\<you>\OpenBot"
powershell -NoProfile -ExecutionPolicy Bypass -File .\win\preflight.ps1 -Distro Ubuntu
```

`<you>` is your Ubuntu username. On older Windows 10, use `\\wsl$\Ubuntu\...` instead. If the distro is not named `Ubuntu`, pass its name from `wsl --list --verbose` to `-Distro`.

A script delivered inside a zip can carry the Mark-of-the-Web. If PowerShell still refuses to run it, run `Unblock-File .\win\preflight.ps1` once and repeat the command.

The preflight checks: Windows build and firmware virtualization; WSL2 and the chosen distro; the desktop Podman/Docker engine; Docker daemon and permissions inside Ubuntu; Bun, Claude and Hermes on the Ubuntu PATH; the `~/OpenBot` checkout; the `.env` model key and mode (warning until step 7); `~/.openbot/m5c` and its `0700`/`0600` modes; the Claude login; and ports `3001`, `3010`, `4100`, `3911`, `8660`, `47822` on Windows and inside WSL.

- `fail` means the beta cannot continue; fix the named step.
- `warn` is usually “Claude login not done yet”, “`.env` not created yet” or “port held by the old stack”. A held port must be freed before starting a new stack. The Docker warning names whether the daemon is down or the user lacks the group. Re-run the preflight after step 7 so the `.env` warning is resolved before step 8.

For a machine-readable copy:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\win\preflight.ps1 -Distro Ubuntu -Json |
  Out-File .\preflight.json -Encoding utf8
```

Do not send credentials; the JSON contains paths and modes, never tokens.

## 5. Log in to Claude inside Ubuntu (optional for the fake)

Do this to test the login. The fake proof in step 6 does **not** need it; the real proof does.

```sh
~/.openbot/m5c/bin/login
```

The wrapper uses the dedicated HOME and `CLAUDE_CONFIG_DIR`, opens the browser (or prints a URL you can paste into the Windows browser), and completes the sign-in. Then:

```sh
~/.openbot/m5c/bin/status --json
stat -c '%a %n' ~/.openbot/m5c/claude-code-auth/.credentials.json
```

Expected: `"loggedIn": true` and `600 /home/<you>/.openbot/m5c/claude-code-auth/.credentials.json`.

The credential is a Linux file in the WSL filesystem. It is not Windows Credential Manager, and there is no Keychain symlink. Do not copy it to Windows, attach it to a ticket, or print it.

## 6. Run the offline M5c proof (the beta acceptance)

```sh
win/m5c.sh fake
```

This uses the fake ACP agent only: no Claude account, no network, no quota. It must print a JSON object with:

- `"status": "proved"`;
- `"model": { "requested": "claude-opus-5-5", "selected": "opus", ... }`;
- `"nativeTools": { "offered": [], "disallowed": [ ... "PowerShell", "Monitor" ... ] }`;
- `"permissions": { "native": reject-native, "powershell": reject-powershell, "platformMcp": allow-mcp }`.

The proof writes `~/.openbot/m5c/proof-fake.json`. Send that file with the preflight JSON.

Do **not** run `win/m5c.sh real` during the beta. The guard refuses unless `M5C_REAL_APPROVED=1`; that is Atlas's approval, not a tester step. It also requires the M5c database on `127.0.0.1:55433/nexus_m5c_real` and the proof package: `vertical.yaml` with `id: revenda` and `bot_id: hermes`, a non-empty `leads.json`, and not the repository's own `examples/` folder.

## 7. Configure `.env` before the stack

A fresh clone has no `.env`, and `scripts/start.sh` exits without it. From `~/OpenBot`:

```sh
umask 077
cp .env.example .env
bun install
npx --yes copilotkit@latest login
npx --yes copilotkit@latest project select
bun scripts/setup-learning.ts
```

`copilotkit login` opens a browser. If it prints a URL, paste it into the Windows browser. If it cannot open one inside Ubuntu, install Chromium or Edge there (or use the CLI's browser option, if it shows one) and retry; do not run this login from PowerShell.

`setup-learning.ts` writes `CPK_INTELLIGENCE_API_KEY` and `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID` into `.env`; do not edit those. Then set the model key the beta owner gave you, in `.env`:

```sh
# OpenAI-compatible stack (the default example):
OPENAI_API_KEY=<the beta model key>
# or, for an Anthropic model:
ANTHROPIC_API_KEY=<the beta model key>
BOT_PROVIDER=anthropic
```

Replace the entire `<the beta model key>` text, angle brackets included. The Anthropic option needs both lines: without `BOT_PROVIDER=anthropic` the stack keeps the default OpenAI provider and ignores the Anthropic key. The preflight fails if the value still looks like `<...>`, `your-key`, `changeme` or another example.

Open `.env` in `nano`/`vim`; never paste the key into chat, a ticket or the evidence. When the key is saved, lock the file down; `cp` creates it world-readable, and it now holds a secret:

```sh
chmod 600 .env
```

If you do not have the model key, stop here and ask the beta owner; the stack cannot answer without one.

Re-run the preflight from step 4 now. Its `.env` check should move from warning to ok; then start the stack.

## 8. Start the stack

Close OpenBot Desktop first. In a second Ubuntu terminal:

```sh
cd ~/OpenBot
win/m5c.sh stack
```

This runs `scripts/start.sh` under the isolated Compose project `openbot-win1`: migrations, PostgreSQL, the server, the app, the worker, the supervisor and the Bot's Linux computer. Open <http://localhost:3010> from the Windows browser. Keep at least one Ubuntu terminal open; WSL stops the distro soon after the last one closes, and the stack stops with it.

To stop it, use the same wrapper so the Compose project is the same:

```sh
win/m5c.sh stop
```

`scripts/stop.sh` on its own uses the default Compose project and could touch another OpenBot stack; the wrapper sets `COMPOSE_PROJECT_NAME=openbot-win1`. The Bot's computer is a Linux container (the `agent-computer`), not the Windows desktop. That is intentional: native Windows computer support is out of scope for WIN-1.

Useful checks:

```sh
docker ps
curl -fsS http://localhost:3001/health
```

## 9. What to send back

Attach to the beta report:

1. `preflight.json` from the step 7 rerun (the one without the `.env` warning).
2. `~/.openbot/m5c/proof-fake.json` from step 6.
3. `wsl --status` and `wsl --list --verbose` output from Windows.
4. `podman machine list` (or `docker version`) from Windows.
5. `docker version` and `bun --version` from Ubuntu.
6. A short note: Windows build, RAM, whether the desktop app opened, whether the login rehearsal worked, and any step that needed a retry.

Do not include `.credentials.json`, `CLAUDE_CONFIG_DIR` contents, `.env`, API keys, tokens, or screenshots that show them.

## 10. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `wsl --install` fails or WSL2 will not start | Virtual Machine Platform/firmware virtualization is off, or this Windows is a VM without nested virtualization. Fix the host; WSL2 is required. |
| Desktop app says “engine” not ready | Let OpenBot Desktop finish `podman machine init/start`; check `podman machine list`. The desktop engine is separate from Docker inside Ubuntu. |
| `docker: permission denied` in Ubuntu | Close and reopen Ubuntu after `bootstrap-wsl.sh` added you to the `docker` group; `newgrp docker` is a temporary alternative. |
| `Cannot connect to the Docker daemon` | Start it: `sudo service docker start`, or `sudo systemctl enable --now docker` when systemd is on. This is not a group-permission problem. |
| `scripts/start.sh` says `.env` is missing | Do step 7: `cp .env.example .env`, `bun install`, CopilotKit login/select, `bun scripts/setup-learning.ts`, and the model key. |
| `win/m5c.sh fake` says Hermes Python/source missing | Re-run `bash win/bootstrap-wsl.sh`; check `~/.hermes/hermes-agent` and `~/.hermes/installs/*/venv/bin/python`. |
| Claude login opens nothing | Copy the URL from the Ubuntu terminal into the Windows browser. Do not run the login in Windows PowerShell. |
| `.credentials.json` mode is not 600 | `chmod 600 ~/.openbot/m5c/claude-code-auth/.credentials.json`; if it returns, check the wrapper uses the dedicated `CLAUDE_CONFIG_DIR`. |
| `EADDRINUSE` / port already allocated | Close OpenBot Desktop and stop the old WSL stack (`win/m5c.sh stop`), then re-run the preflight. Never stop the demo. |
| WSL stops when the terminal closes | Keep an Ubuntu terminal open, or arrange WSL to stay alive for the beta session; the stack is not a Windows service. |

## 11. Security rules

- Run the stack as your user, not root; `bootstrap-wsl.sh` refuses root.
- Keep `~/.openbot/m5c`, `claude-code-home`, `claude-code-auth` and the wrappers at `0700`; the credential file at `0600`. The `claude` wrapper itself exports both dedicated directories, so running it does not write to the real home.
- Do not put the checkout on `/mnt/c`; use ext4 inside WSL.
- Do not use the demo ports `3905`, `3906`, `3909`, `4310`, `8652`, or the demo containers. `win/m5c.sh stack/stop` use the `openbot-win1` Compose project so they cannot stop the demo's compose services.
- Do not run the real M5c proof without Atlas's written OK; the wrapper checks `M5C_REAL_APPROVED` and the database/package shape.
- Sentinel reviews this guide before the beta starts; report a confusing step rather than improvising around it.

## 12. What is Unix-first in the code, and why it is fine inside WSL2

Reviewed on `b33d01f3`. The rule the team works to is that every piece of system-specific code needs
an equivalent on the other system, or an explicit backlog item. Everything below runs **inside the
Ubuntu filesystem of WSL2**, which is real Linux, so the answer is "ok" for almost all of it — the
point of this table is to name the exceptions, so nobody assumes WSL2 covers them.

| Item (Unix-first) | Where | Ok inside WSL2? | Action |
|---|---|---|---|
| `chmod` / `mkdir { mode: 0o700 }` on the profile and M5c directories | `server/src/agents/hermes-profiles.ts`, `win/m5c.sh` | **Yes.** Ext4 inside WSL applies real modes. | None. It **would** silently do nothing on native Windows — that is the argument for WSL2, not a bug here. |
| `symlink` for `Library/Keychains`, the macOS Keychain bridge | `hermes-profiles.ts:95-130` | **Yes, and it never runs.** The call is gated on `process.platform === "darwin"`. | None. On Linux the Claude login is a file inside the dedicated `CLAUDE_CONFIG_DIR`, which is what `win/m5c.sh` already does. |
| `realpath` on the shared-file path and its roots (F1) | `server/src/files/path-safety.ts`, `agent-hermes/src/file-delivery.ts` | **Yes.** Both sides resolve and compare real Linux paths. | None. |
| Denied prefixes `/proc`, `/etc`, `/sys` (F1) | `path-safety.ts:77`, `file-delivery.ts:63` | **Yes.** These paths exist in Ubuntu and are exactly what the rule must refuse. | None. The check normalises both `/` and `\`, so it also holds if a path ever arrives with Windows separators. |
| `sharedFileRoots`: `<home>/profiles/<bot>/{work,cache/images,cache/audio}` | `hermes-profiles.ts:172` | **Yes.** All are inside `~/.openbot` (Linux side). | None for the beta. A file the **Windows** app produces is not reachable by this feature — it would need a Windows-side root, which is a backlog item, not a beta step. |
| `/proc/<pid>/stat` in the computer's live shell | `agent-computer/src/live-shell.ts:221` | **Yes.** `agent-computer` runs as a Linux container under Docker in Ubuntu, never as a Windows process. | None. |
| `scripts/start.sh`, `require-bash.sh`, `processes.sh` | `scripts/` | **Yes.** Bash is the shell inside Ubuntu. `processes.sh` already carries a Git Bash path for the Windows side. | None. |
| `sh -c` / `#!/bin/sh` fake Claude in the M5c proof | `server/scripts/hermes-m5c-proof.ts:57` | **Yes**, it runs in Ubuntu. | None. It is the reason the proof is a WSL2 step and not a Windows one. |
| `PYTHONPATH` joined with `:`, `.bin/claude-agent-acp` without extension | `server/scripts/hermes-m5c-real.ts` | **Yes.** POSIX separators and extensionless shims are correct there. | None. On native Windows these would need `;` and `.cmd` — that is the "native, later" project. |
| `launchctl` / LaunchAgents | — | **Not present.** A search across `server/`, `desktop/src-tauri/src/` and `agent-computer/` finds none. | None. Nothing to port. |
| `~/Library/...` paths | `desktop/src-tauri/src/*.rs`, docs | **Not in the stack path.** They are macOS desktop-feature code (recorder, host access), and the desktop has its own Windows build. | None for the beta; the desktop is installed on Windows and the stack runs in Ubuntu. |

### The two things WSL2 does not cover

1. **A file the Windows-side app writes.** F1's roots are Linux paths. A Bot delivering a file from
   `C:\Users\...` would be refused; that needs a Windows path root and a separate decision.
2. **Native Windows.** Everything in the table above that is "yes" is yes *because it is Linux*. If
   the CEO ever wants the stack without WSL2, the profile provisioner, the M5c proof and the
   `PYTHONPATH`/shim work become a portability project — the survey puts that at 15–25 days.

## 13. What only the Windows VM can prove

These are the items no amount of reading or macOS testing settles. Sentinel's VM run is where they
become evidence:

- **WSL2 starts and the desktop's Podman machine coexists with Docker inside Ubuntu.** The two engines
  share the same kernel and are supposed to be independent; only a real Windows install shows it.
- **`wsl --install`, Virtual Machine Platform and firmware virtualisation** on the tester's hardware,
  including a VM without nested virtualisation (where it must fail with the guide's message).
- **The preflight's Windows-side checks** — build number, virtualisation, Windows features, ports
  listening on the Windows side. Nothing on macOS can execute `preflight.ps1`.
- **`\\wsl.localhost\Ubuntu\...` UNC access** to the checkout from Explorer, and the Windows 10
  `\\wsl$\...` spelling.
- **A real Claude Code login inside Ubuntu** producing `.credentials.json` at `0600`, and the token
  refreshing over a session. The guide rehearses the login; it cannot verify the vendor's behaviour.
- **ConPTY versus POSIX PTY** — the Hermes documentation contradicts itself on whether the embedded
  `/chat` panel works natively; inside WSL2 it is a POSIX PTY, which is the documented-good case, but
  only a run confirms the panel opens.
- **Docker networking between the Ubuntu stack and the Windows browser** — `localhost:3010` from
  Windows reaching the server in WSL2, and the agent-computer's port mapping.
- **The signed installer on a standard `Users`-only account**, which is the desktop team's
  `test-windows-standard-user.ps1` and needs the real machine.
- **Performance of the bind mounts** (`~/.openbot`, the Postgres volume) on the Windows host disk.
