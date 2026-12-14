# Revenda — demo vertical

A fictitious vehicle dealership's follow-up Bot. Every lead in `leads.json` is invented; no name,
vehicle enquiry or message belongs to a real person or company. Nothing in this package sends a
message: an approved follow-up is recorded as `approved_for_send` and stops there.

## What the Bot can do

The Bot is `revenda-followup`, a built-in Bot. Its two tools are in the server
(`server/src/verticals/revenda/`), not in a connector:

| Tool | What it does | Approval |
| --- | --- | --- |
| `list_inactive_leads` | Reads `leads.json` and returns the leads 30+ days without contact. | None; it is a read. |
| `register_followup` | Records one message as approved for sending. | **Every call.** The server's approval gate asks before anything is written. |

`register_followup` sets `requiresApproval` on its approval candidate. That wins over the person's
"ask before changes" switch, a saved allow rule and "allow for this conversation"; the person must
answer the card. On approve, the server writes a row to the `vertical_followups` table with
`status: "approved_for_send"`, who decided, when, the lead and the message. On deny, no row is
written; the denial is on the server's audit trail (`approval.person_decided`). There is no HTTP
route that calls the write directly: the tool is executed by the server, behind its gate.

The decision lives in PostgreSQL, not in a bridge's memory. A pending approval and its resume
survive a server restart. The read-only screen surface is
`GET /api/verticals/revenda/leads`, authenticated, returning every lead with its days since contact
and the newest approved follow-up. It has no write verb.

`vertical.yaml` names the vertical and its Bot, so the server's generic registry does not carry a
`REVENDA_BOT_ID` variable and `server/src/index.ts` never names this vertical.

## Run the demo

1. Create the database and run the migrations (the deployment's usual PostgreSQL).
2. Start the deployment with password sign-in, the package, and the simulated model:

   ```sh
   cd server
   OPENBOT_PERSISTENCE=postgres \
   DATABASE_URL=postgres://... \
   KEY_ENCRYPTION_KEY=... \
   PORT=3906 \
   TENANT_PACKAGE_DIR=../examples/revenda \
   BETTER_AUTH_SECRET=... \
   BETTER_AUTH_URL=http://localhost:3906 \
   INITIAL_ADMIN_EMAILS=demo@revenda.local \
   OPENBOT_PASSWORD_AUTH=true \
   TRUSTED_ORIGINS=http://localhost:3906 \
   OPENAI_BASE_URL=http://127.0.0.1:47823/v1 \
   OPENAI_API_KEY=mock-key \
   COPILOTKIT_OPENAI_API=chat \
   REVENDA_MODEL=mock-model \
   bun src/index.ts
   ```

3. Make the one account. Sign-up is closed; this is the only way in:

   ```sh
   cd server
   OPENBOT_PASSWORD_AUTH=true ... OPENBOT_SEED_PASSWORD=... \
     OPENBOT_SEED_EMAIL=demo@revenda.local \
     OPENBOT_SEED_NAME="Demo Revenda" \
     OPENBOT_SEED_CHANNEL_ID=revenda \
     bun scripts/seed-user.ts
   ```

   The password is read from the environment and never printed. The seed defaults to
   `admin@empresa.local`; a package sets `OPENBOT_SEED_EMAIL`, `OPENBOT_SEED_NAME` and, when it
   wants the account in a package channel, `OPENBOT_SEED_CHANNEL_ID`.

4. Sign in with `POST /api/auth/sign-in/email` and the cookie it sets. The password form is the
   app's W3c work; the API is ready now.

## Real model

The package defaults to the simulated model. The same package points at OpenCode Console by
changing environment:

```sh
OPENAI_BASE_URL=https://opencode.ai/inference/openai/v1
OPENAI_API_KEY=<from the OpenBot Vault>
REVENDA_MODEL=claude-haiku-5-5
```

OpenCode Console documents the pay-as-you-go base URL as `https://opencode.ai/inference`, the
OpenAI-compatible path as `/openai/v1`, and the current Haiku model id as `claude-haiku-5-5`
(Claude Haiku 4.5 is `claude-haiku-4-5`). The key belongs in the Vault, never in this repository.

The Hermes side has its own config file outside the repository
(`plataforma-agentes-internal/hermes-home-revenda/config.yaml`), with the simulated model as the
default and `${REVENDA_HERMES_*}` variables for the real one. The revenda Bot itself is built-in so
its two tools and their approval run in the server; the Hermes bridge remains the general agent from
the previous stage.

## Files

- `brand.yaml`, `agents.yaml`, `channels.yaml`, `model.yaml`, `knowledge.yaml`, `vertical.yaml` —
  the package. `vertical.yaml` names `revenda` and its Bot, and points at `leads.json`.
- `leads.json` — eight stale leads and one recent lead, all fictitious.
- `server/src/verticals/` — the generic registry, the route, and this vertical's tools and read.
- `server/src/db/schema/verticals.ts` and `server/drizzle/0089_vertical_followups.sql` — the table.
- `server/scripts/seed-user.ts` — the one email/password account.
