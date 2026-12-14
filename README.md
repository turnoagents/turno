<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/banner-dark.jpg">
  <img src="assets/readme/banner-light.jpg" alt="Turno: your team of AI agents. You approve what matters. Runs on macOS, Windows, Linux, iPhone, Android and the web, with ChatGPT, Claude, Gemini or xAI." width="100%">
</picture>

<p>
  <a href="https://turnoagents.com/en/#convite"><img src="https://img.shields.io/badge/private_beta-join_the_waitlist-3355ff?style=flat-square" alt="Private beta: join the waitlist"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-14151a?style=flat-square" alt="License: AGPL-3.0"></a>
  <a href="COMMERCIAL-LICENSE.md"><img src="https://img.shields.io/badge/commercial_license-available-14151a?style=flat-square" alt="Commercial license available"></a>
  <a href="https://github.com/turnoagents/turno/stargazers"><img src="https://img.shields.io/github/stars/turnoagents/turno?style=flat-square&color=3355ff" alt="GitHub stars"></a>
</p>

**AI agents that work together on your computer or server, with the ChatGPT, Claude, Gemini, Grok or DeepSeek you already pay for. Free for personal use.**

[Website](https://turnoagents.com/en/) · [Join the beta](https://turnoagents.com/en/#convite) · [Docs](docs/README.md) · [Em português](https://turnoagents.com)

</div>

## What it is

Turno is a team of AI agents that work together on your own computer or server. Each agent has a name, a role and a workspace; it can read your files, use a browser and run commands. You decide what each agent may do on its own, and its browser, file and command actions are recorded.

Turno runs on your own computer or on a server you control. The desktop app and the browser are the screen; the agents, the files and the audit trail stay on that machine. The desktop app keeps conversation history in its own database by default; when you run from source, you can use PostgreSQL or CopilotKit Intelligence.

## Get the beta

Turno is in **private beta**. Join the waitlist at **<https://turnoagents.com/en/#convite>**; invites go out in waves.

The desktop app runs on **macOS (Apple silicon, M1 or newer)**; a **Windows 11 (or Windows 10 21H2 and newer, 64-bit)** build is in beta too. You can also run Turno from source today (below).

## Run from source

You need Git, Docker with Compose, and Bun 1.4 or newer. You also need a model key. The default built-in agents use OpenAI: set `OPENAI_API_KEY`. `.env.example` documents the Anthropic and Google alternatives.

```sh
git clone https://github.com/turnoagents/turno.git
cd turno
cp .env.example .env
bun install
```

Choose where conversation history lives:

- **PostgreSQL, all local (the desktop default).** In `.env`, uncomment `OPENBOT_PERSISTENCE=postgres` and remove or comment out every `INTELLIGENCE_*`, `CPK_*` and `COPILOTKIT_LICENSE_TOKEN` value.
- **CopilotKit Intelligence (the `.env.example` default).** Provision it once:

  ```sh
  npx --yes copilotkit@latest login
  npx --yes copilotkit@latest project select
  bun scripts/setup-learning.ts
  ```

Set your model key in `.env`, then start the stack:

```sh
bash scripts/start.sh
```

Open <http://localhost:3010>. `bash scripts/stop.sh` stops the app, the API, the worker and the Docker services.

## Development and tests

Run the app and the API in development mode:

```sh
bun run dev
```

Quality checks and tests:

```sh
bun run typecheck
bun run lint
bun run test        # app, server, worker and desktop suites
bun run test:app    # app tests only
bun run test:server # server suite only; starts a disposable PostgreSQL container
bun run e2e         # Playwright end-to-end suite; starts its own database and servers
```

The desktop shell is a Tauri app:

```sh
cd desktop
bun install
bun run typecheck
bun run tauri dev  # needs Rust and the Tauri prerequisites
```

## Architecture

| Part | What it does |
| --- | --- |
| **Server** | Runs on your computer or a server you control. It holds the agents, files, approvals and the audit trail; PostgreSQL stores the workspace, and conversations live there or in CopilotKit Intelligence. |
| **Apps** | The macOS and Windows desktop app (Tauri) and the browser app are the screen. They talk to your server. |
| **Central** | Verifies the account token, keeps the list of computers paired with a phone and relays the WebRTC connection. It does not run agents or keep conversations. |

Agents reach the computer through one gateway: it resolves the target, checks the approval rules, records the action and only then runs it. Every action is on the audit trail.

## License

Turno is open source under the [GNU Affero General Public License v3.0](LICENSE). Organizations that cannot meet the AGPL can buy a [commercial license](COMMERCIAL-LICENSE.md).

Turno is derived from [OpenBot](https://github.com/CopilotKit/OpenBot) by CopilotKit, which is MIT-licensed. The original copyright and permission notice are kept in [LICENSE-MIT-COPILOTKIT](LICENSE-MIT-COPILOTKIT) and [NOTICE](NOTICE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Contributions require the [CLA](CLA.md). The Turno name and logo are governed by [TRADEMARK.md](TRADEMARK.md).
