# Hermes as an OpenBot Bot

This package registers a [Hermes](https://github.com/NousResearch/hermes-agent) agent (MIT) as an
ordinary `remote-ag-ui` Bot. The adapter is [`agent-hermes/`](../../agent-hermes); it speaks AG-UI to
OpenBot and Hermes' Runs API to the agent.

Nothing in the OpenBot server is changed. The Bot is a row in `agents.yaml`, the way a customer's own
AG-UI service is: OpenBot sends `POST /ag-ui` with a `RunAgentInput`, receives AG-UI events, and
persists the conversation with the same runner as any other remote Bot.

## Run it

1. Start Hermes on loopback. It needs its own `HERMES_HOME` and an API key:

   ```sh
   mkdir -p ./hermes-home
   openssl rand -hex 32 > ./hermes-home/api_server_key
   docker run -d --name hermes-agent \
     -p 127.0.0.1:8652:8642 --memory 2g \
     -v "$PWD/hermes-home:/opt/data" \
     -e HERMES_HOME=/opt/data \
     -e API_SERVER_ENABLED=true \
     -e API_SERVER_KEY="$(cat hermes-home/api_server_key)" \
     hermes-agent:local gateway run
   ```

   Use a Hermes image that exposes `/v1/runs`, `/v1/runs/{id}/events`, `/v1/runs/{id}/approval` and
   `/v1/runs/{id}/stop`; `GET /v1/capabilities` says which it has. The bridge refuses to guess.

2. Start the bridge. `OPENBOT_AGENT_TOKEN` is the same value as `MANAGED_AGENT_TOKEN` on the OpenBot
   server; `HERMES_API_KEY_FILE` is the file above.

   ```sh
   cd agent-hermes
   OPENBOT_AGENT_TOKEN=... \
   HERMES_API_KEY_FILE=../hermes-home/api_server_key \
   HERMES_BASE_URL=http://127.0.0.1:8652 \
   PORT=47821 bun src/index.ts
   ```

3. Boot OpenBot on this package:

   ```sh
   cd server
   OPENBOT_PERSISTENCE=postgres \
   DATABASE_URL=postgres://... \
   KEY_ENCRYPTION_KEY=... \
   OPENBOT_SINGLE_USER=true \
   TENANT_PACKAGE_DIR=../examples/hermes \
   MANAGED_AGENT_AG_UI_URL=http://127.0.0.1:47821/ag-ui \
   MANAGED_AGENT_TOKEN=... \
   AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true \
   bun src/index.ts
   ```

The `hermes` row is dropped when `MANAGED_AGENT_AG_UI_URL` is blank, so a deployment that does not
run Hermes still boots.

## Profiles: one Hermes, many Bots

A production installation serves one profile per Bot from a single Hermes gateway. The server writes
the profiles when `HERMES_PROFILES_HOME` is a writable mount of the Hermes home:

```sh
HERMES_PROFILES_HOME=/srv/hermes-home \
HERMES_BRIDGE_HOST=host.docker.internal \
  # ... the rest of the OpenBot environment
```

There is no list of Bots to set. A Bot runs on Hermes when its configuration says `engine: "hermes"`
(or, for Bots made before that marker, when its endpoint is the managed bridge). Each such Bot,
not deleted, gets `profiles/bot-<id>/` with:

- `config.yaml`: the deployment's model/provider/`base_url`, `agent.disabled_toolsets` with the
  native terminal, browser, computer-use and file toolsets cut, and only
  `mcp_servers.plataforma` pointing at that Bot's bridge (`/mcp` on its AG-UI port);
- `.env` mode `0600`: the company model key as `OPENBOT_MODEL_API_KEY` and the bridge MCP bearer;
- `profile.yaml` so `hermes profile list` sees it.

The default `config.yaml` gets `gateway.multiplex_profiles: true`. The profile's model key is written
from the OpenBot credential store and never appears in `config.yaml`, a log, an event or the bridge.
The panel/API is published on `127.0.0.1` only; do not publish it on `0.0.0.0`.

`HERMES_BRIDGE_HOST` rewrites the bridge host for a Hermes in another container or network (for
example `host.docker.internal`). Without it, the bridge address is used as-is.

The real proof starts an isolated Hermes image with a temporary home, two profiles and a
loopback-only port; it never touches the demo:

```sh
HERMES_IMAGE=other-project-hermes:088f657 bun scripts/hermes-m5-proof.ts
```

## Claude Code over ACP (internal instances only)

For internal use and tests, a deployment can run the official Claude Code CLI as the Hermes engine.
It is off by default and must not be enabled on a client instance. The operator installs the pinned
ACP adapter first:

```sh
cd server/claude-agent-acp
npm ci --omit=dev
```

Then the internal instance sets:

```sh
HERMES_PROFILE_AUTH_MODE=claude-code
HERMES_PROFILES_HOME=/srv/hermes-home
HERMES_CLAUDE_CODE_ACP_COMMAND=/srv/openbot/server/claude-agent-acp/node_modules/.bin/claude-agent-acp
HERMES_CLAUDE_CODE_EXECUTABLE=/srv/claude/bin/claude
HERMES_CLAUDE_CODE_SHA256=<sha256 of that binary>
HERMES_CLAUDE_CODE_MODEL=claude-sonnet-5
```

The provisioner installs the `claude-code-acp` model-provider plugin under
`$HERMES_HOME/plugins/model-providers/`, creates `$HERMES_HOME/claude-code-auth` and
`$HERMES_HOME/claude-code-home` at mode `0700`, and points the profile at them. The account owner
signs in on the host:

```sh
CLAUDE_CONFIG_DIR=/srv/hermes-home/claude-code-auth claude auth login
```

The Platform never reads, copies, stores or forwards that credential. The ACP client gets only a
clean allowlisted environment, no `ANTHROPIC_API_KEY`/`ANTHROPIC_TOKEN`/`CLAUDE_CODE_OAUTH_TOKEN`.
The native Claude Code tools (Bash, Edit, Write, Read, WebFetch, WebSearch) are denied; the only
tool source is the Bot's Platform MCP server, whose approvals are the server's (M3). The ACP file
bridge is disabled too. The option is not in the web catalogue and the server refuses the
token-based `claude-agent-sdk` harness outside an owner's Desktop.

## Disconnecting the ChatGPT account

A deployment that manages its own gateway container can let an administrator disconnect the
ChatGPT account from the model-account screen. It is off unless the installation is named:

```sh
HERMES_INSTALLATION=company-a \
HERMES_GATEWAY_CONTAINER=openbot-hermes-company-a \
HERMES_OAUTH_PYTHON=/opt/hermes/.venv/bin/python3 \
HERMES_OAUTH_SOURCE=/opt/hermes \
  # ... the rest of the OpenBot environment, including HERMES_PROFILES_HOME
```

`HERMES_GATEWAY_CONTAINER` defaults to `openbot-hermes-$HERMES_INSTALLATION`. The container must
carry the labels `org.openbot.installation=$HERMES_INSTALLATION` and
`org.openbot.component=hermes-gateway`, publish no protected demo port, and run on a non-host
network. The `DELETE /api/admin/model-accounts/chatgpt` route then closes admission for that
installation, cancels its active runs and pending MCP approvals, stops the container by its verified
identity, removes the provider from every Hermes auth store, starts a new generation, verifies that
a new run is refused, records `credential.revoked` / `model_account.disconnect` in the audit trail,
and only then reopens admission. A fence left closed by a crash is finished on the next boot, never
reopened as if the account had stayed connected. Without `HERMES_INSTALLATION` the route stays
closed and reports that the account cannot be disconnected safely.

## Kill test (M6)

`server/scripts/hermes-m6-kill.ts` is the real `kill -9` harness. It refuses the demo containers and
non-`m6`/`test` databases, is dry-run by default, and needs the private server PID, the
`openbot-m6-*` Hermes container, a migrated M6 database, and the restart commands. See its header for
the full environment.

## Approvals

When Hermes emits `approval.request`, the bridge closes the text message and ends the AG-UI run with
a standard `RUN_FINISHED` interrupt. Hermes stays parked on its side: the tool has not run. The
interrupt carries the prompt id, the command, the description and the choices in
`metadata.hermes`; the answer is a new AG-UI run with a `resume` entry:

```json
{
  "resume": [
    { "interruptId": "<prompt_id>", "status": "resolved", "payload": { "choice": "once" } }
  ]
}
```

The bridge sends that choice to `POST /v1/runs/{id}/approval` and streams the rest of the same
Hermes run. `deny` reaches Hermes as `deny`, so the flagged command does not execute. A
`status: "cancelled"` resume stops the Hermes run instead.

The OpenBot server already accepts this standard interrupt and resume. The chat surface needs a
card that calls `useInterrupt().resolve(...)`; that UI is deliberately out of scope for this adapter,
so an API client can answer the interrupt today and the person's card is the remaining step.
