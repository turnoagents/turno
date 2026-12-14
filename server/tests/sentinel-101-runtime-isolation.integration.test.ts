import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAgentInput } from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/*
 * Sentinel attack for task 101 (#812): direct conversations.
 *
 * The delivery's integration test covers a shared Space; the direct /bot conversation goes
 * through the CopilotKit runtime and its own thread owner checks. This file proves B cannot
 * stop, join, continue or read A's direct run, against the real runtime and PostgreSQL.
 */

const databaseUrl = process.env.TEST_DATABASE_URL?.trim();
const db = databaseUrl ? describe : describe.skip;

const prefix = `sentinel101-${randomUUID()}`;
const BOT_ID = `sentinel101-bot-${prefix}`;
let endpoint: ReturnType<typeof Bun.serve> | undefined;
let replyDelayMs = 0;
let replyText = "DIRECT_SECRET_A";

beforeAll(() => {
  if (!databaseUrl) return;
  endpoint = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as {
        threadId: string;
        runId: string;
      };
      if (replyDelayMs > 0) await Bun.sleep(replyDelayMs);
      const messageId = randomUUID();
      const run = { threadId: input.threadId, runId: input.runId };
      const events = [
        { type: "RUN_STARTED", ...run },
        { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId, delta: replyText },
        { type: "TEXT_MESSAGE_END", messageId },
        { type: "RUN_FINISHED", ...run },
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
});

afterAll(() => {
  endpoint?.stop(true);
  ɵGLOBAL_STORE.clear();
});

afterEach(() => {
  replyDelayMs = 0;
});

function bot() {
  if (!endpoint) throw new Error("the test endpoint did not start");
  const agent = registeredAgentFromRow({
    id: BOT_ID,
    name: "Direct Bot",
    type: "remote_ag_ui",
    configuration: { endpoint: `http://127.0.0.1:${endpoint.port}/ag-ui` },
    title: "Test",
    roleDescription: "Answer.",
  });
  if (!agent) throw new Error("the test Bot did not register");
  return agent;
}

function resolver() {
  return createActorAgentResolver({
    model: { provider: "openai", defaultModel: "unused" },
    loadAgents: async () => [bot()],
    resolveModelApiKey: async () => null,
    agentFetch: createAgentFetch({ allowPrivateHosts: true }),
  });
}

function config() {
  return loadConfig(
    testEnvironment({
      OPENBOT_PERSISTENCE: "postgres",
      DATABASE_URL: databaseUrl,
      INTELLIGENCE_API_URL: undefined,
      INTELLIGENCE_GATEWAY_WS_URL: undefined,
      INTELLIGENCE_API_KEY: undefined,
      COPILOTKIT_LICENSE_TOKEN: undefined,
    }) as never,
  );
}

function runtimeFor(person: { id: string; name: string }) {
  return mountCopilotRuntime(
    config(),
    resolver(),
    async () => person,
    async () => ({ id: person.id, role: "user" }),
  );
}

function turnInput(threadId: string, runId: string) {
  return {
    threadId,
    runId,
    state: {},
    messages: [{ id: `m-${runId}`, role: "user", content: "Oi" }],
    tools: [],
    context: [],
    forwardedProps: {},
  } satisfies RunAgentInput;
}

function runRequest(threadId: string, runId: string) {
  return new Request(`http://127.0.0.1/api/runtime/agent/${BOT_ID}/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(turnInput(threadId, runId)),
  });
}

function connectRequest(threadId: string, runId: string) {
  return new Request(`http://127.0.0.1/api/runtime/agent/${BOT_ID}/connect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...turnInput(threadId, runId),
      messages: [],
    }),
  });
}

function stopRequest(threadId: string) {
  return new Request(
    `http://127.0.0.1/api/runtime/agent/${BOT_ID}/stop/${encodeURIComponent(threadId)}`,
    { method: "POST" },
  );
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs)
      throw new Error("condition did not become true in time");
    await Bun.sleep(20);
  }
}

async function bodyWithin(response: Response, ms: number): Promise<string> {
  return Promise.race([
    response.text(),
    new Promise<string>((resolve) =>
      setTimeout(() => resolve("__TIMEOUT__"), ms),
    ),
  ]);
}

db("Sentinel 101 — #812 direct conversation ownership", () => {
  test("B cannot stop A's direct run", async () => {
    const owner = { id: `${prefix}-alice`, name: "Alice" };
    const stranger = { id: `${prefix}-bob`, name: "Bob" };
    const threadId = `thread-${randomUUID()}`;
    const runId = `run-${randomUUID()}`;
    replyDelayMs = 1_500;
    replyText = "DIRECT_SECRET_A";

    const ownerRuntime = runtimeFor(owner);
    const strangerRuntime = runtimeFor(stranger);
    const answer = ownerRuntime.handler.fetch(runRequest(threadId, runId));
    await waitFor(() => ɵGLOBAL_STORE.peek(threadId)?.isRunning === true);

    const stopped = await strangerRuntime.handler.fetch(stopRequest(threadId));
    await stopped.text().catch(() => "");
    await Bun.sleep(100);

    // The run this server is executing must still be alive; a stop from B must not reach it.
    expect(ɵGLOBAL_STORE.peek(threadId)?.isRunning).toBe(true);
    expect(await (await answer).text()).toContain("DIRECT_SECRET_A");
  });

  test("B cannot join A's direct run through connect", async () => {
    const owner = { id: `${prefix}-carol`, name: "Carol" };
    const stranger = { id: `${prefix}-dave`, name: "Dave" };
    const threadId = `thread-${randomUUID()}`;
    const runId = `run-${randomUUID()}`;
    replyDelayMs = 1_000;
    replyText = "DIRECT_SECRET_CONNECT";

    const ownerRuntime = runtimeFor(owner);
    const strangerRuntime = runtimeFor(stranger);
    const answer = ownerRuntime.handler.fetch(runRequest(threadId, runId));
    await waitFor(() => ɵGLOBAL_STORE.peek(threadId)?.isRunning === true);

    const joined = await strangerRuntime.handler.fetch(
      connectRequest(threadId, `join-${randomUUID()}`),
    );
    const body = await bodyWithin(joined, 2_500);

    // No event from A's live run reaches B: not the text, not its message id, not a running state.
    expect(body).not.toContain("DIRECT_SECRET_CONNECT");
    expect(body).not.toContain(threadId);
    expect(
      joined.status === 204 || joined.status === 404 || joined.status === 200,
    ).toBe(true);

    await (await answer).text();
  });

  test("B cannot continue A's direct thread with a new run", async () => {
    const owner = { id: `${prefix}-erin`, name: "Erin" };
    const stranger = { id: `${prefix}-frank`, name: "Frank" };
    const threadId = `thread-${randomUUID()}`;
    const runId = `run-${randomUUID()}`;
    replyDelayMs = 0;
    replyText = "DIRECT_SECRET_FIRST";

    const ownerRuntime = runtimeFor(owner);
    const strangerRuntime = runtimeFor(stranger);
    await (
      await ownerRuntime.handler.fetch(runRequest(threadId, runId))
    ).text();
    await Bun.sleep(100);

    const foreignRun = `run-${randomUUID()}`;
    const continuation = await strangerRuntime.handler.fetch(
      runRequest(threadId, foreignRun),
    );
    expect(continuation.status).toBe(404);
    expect(await continuation.text()).not.toContain("DIRECT_SECRET_FIRST");
  });

  test("B cannot read A's direct thread messages", async () => {
    const owner = { id: `${prefix}-grace`, name: "Grace" };
    const stranger = { id: `${prefix}-heidi`, name: "Heidi" };
    const threadId = `thread-${randomUUID()}`;
    const runId = `run-${randomUUID()}`;
    replyDelayMs = 0;
    replyText = "DIRECT_SECRET_READ";

    const ownerRuntime = runtimeFor(owner);
    const strangerRuntime = runtimeFor(stranger);
    await (
      await ownerRuntime.handler.fetch(runRequest(threadId, runId))
    ).text();
    await Bun.sleep(100);

    const read = await strangerRuntime.handler.fetch(
      new Request(
        `http://127.0.0.1/api/runtime/threads/${encodeURIComponent(threadId)}/messages`,
      ),
    );
    expect(read.status).toBe(404);
    expect(await read.text()).not.toContain("DIRECT_SECRET_READ");
  });
});
