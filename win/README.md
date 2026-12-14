# WIN-1 scripts

The Windows path is WSL2-first. These files are run in this order:

| File | Where it runs | What it does |
|---|---|---|
| `preflight.ps1` | Windows PowerShell | Checks Windows/WSL2, the desktop container engine, Docker/Bun/Claude/Hermes inside Ubuntu, the M5c modes and the ports. |
| `bootstrap-wsl.sh` | Ubuntu on WSL2 | Installs Bun, Docker Engine, Claude Code and Hermes, and creates `~/.openbot/m5c`. It does not log in or start the stack. |
| `m5c.sh` | Ubuntu on WSL2 | `setup`, `login`, `status`, `fake`, `real` (approval-gated), `stack` and `stop`. |

The step-by-step beta guide is [`docs/windows-beta.md`](../docs/windows-beta.md).

Quick start inside Ubuntu, from the repository root:

```sh
bash win/bootstrap-wsl.sh
win/m5c.sh setup
win/m5c.sh login          # optional for the fake
win/m5c.sh fake
umask 077
cp .env.example .env
bun install
npx --yes copilotkit@latest login
npx --yes copilotkit@latest project select
bun scripts/setup-learning.ts
# set OPENAI_API_KEY, or ANTHROPIC_API_KEY plus BOT_PROVIDER=anthropic
chmod 600 .env
win/m5c.sh stack
```

Re-run `win/preflight.ps1` after `.env` is filled; it checks the model key and the `0600` mode.

`win/m5c.sh stack` uses the isolated Compose project `openbot-win1`; stop it with `win/m5c.sh stop`. The beta guide has the full `.env` and evidence steps.

From Windows PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\win\preflight.ps1
```

The real M5c proof is gated: it refuses unless `M5C_REAL_APPROVED=1` and the M5c database/package are supplied. The beta uses the fake proof only.
