# agent-hermes

An AG-UI endpoint that exposes a [Hermes](https://github.com/NousResearch/hermes-agent) agent as an
OpenBot Bot. It is a standalone process; the OpenBot server needs no change to run it.

```
OpenBot ── AG-UI (POST /ag-ui) ──▶ bridge ── Hermes Runs API ──▶ Hermes
                                     │
                                     └── one process, loopback only
```

## What it does

- `POST /ag-ui` receives the OpenBot `RunAgentInput`, takes the last user message and calls
  `POST /v1/runs` with `session_id` set to the OpenBot `threadId`. Hermes keeps the session, so a
  second message on the same thread continues the same Hermes conversation.
- `GET /v1/runs/{id}/events` is mapped to AG-UI: `message.delta` → `TEXT_MESSAGE_*`,
  `tool.started` / `tool.completed` → `TOOL_CALL_*` and `TOOL_CALL_RESULT`, `run.completed` →
  `RUN_FINISHED`, failure or interruption → `RUN_ERROR`.
- `approval.request` becomes a standard `RUN_FINISHED` **interrupt**. Hermes is already parked on
  its side, so the tool has not run. The answer is a new AG-UI run carrying a `resume` entry; the
  bridge sends `once`, `session`, `always` or `deny` to `POST /v1/runs/{id}/approval` and streams the
  rest of the same run. `deny` is what Hermes receives, so the flagged action does not happen.
- The OpenBot stream can be stopped: aborting the request calls `POST /v1/runs/{id}/stop`.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Must be loopback. Anything else is refused at boot. |
| `PORT` | `47821` | AG-UI listener. |
| `OPENBOT_AGENT_TOKEN` | required | The same value as `MANAGED_AGENT_TOKEN` on the server. |
| `HERMES_BASE_URL` | `http://127.0.0.1:8652` | Hermes' API server. |
| `HERMES_API_KEY` / `HERMES_API_KEY_FILE` | one required | The Hermes Bearer key inline or in a file. |
| `MAX_INPUT_CHARS` | `8000` | Longer user messages are refused with 413. |
| `MAX_OUTPUT_CHARS` | `12000` | A longer answer is stopped with a public `RUN_ERROR`. |
| `MAX_CONCURRENT` | `4` | More simultaneous runs answer 429. |
| `RUN_TIMEOUT_MS` | `120000` | A run segment longer than this is stopped. |
| `PENDING_TTL_MS` | `600000` | An unanswered approval is stopped after this. |
| `MAX_BODY_BYTES` | `1000000` | The request body ceiling. |

The Hermes key is read once into this process. It is never logged, never put in an AG-UI event and
never sent to OpenBot.

## Security

- Loopback bind only; the token is required on every route except `/health`, and both
  `Authorization: Bearer` and OpenBot's `x-openbot-agent-token` are accepted.
- Input, output, body size, time and concurrency are bounded as above.
- Logs are JSON with ids, tool names, decisions and redacted previews; no message text, headers or
  keys. Every string that leaves the process goes through `src/redact.ts`.
- Hermes text is carried as AG-UI content. It is never executed, never inserted into a prompt and
  never rendered as HTML by this process.
- A denied approval is sent to Hermes as `deny`; the bridge never retries it as an allow.

## Tests

```sh
bun test
bunx tsc --noEmit
```

The tests use a scripted Hermes; they assert the event mapping, the approval/resume path, denial,
auth, limits, redaction, stopping and session reuse.

## Attribution

The input/output limits, request refusals and log-redaction approach are adapted from the Hermes
bridge in `arcadegeek23/OpenBot`, branch `fix/issue-219-openbot-hermes` (MIT). The files that carry
that adaptation have a header saying so, and `THIRD_PARTY_NOTICES.md` records it.
