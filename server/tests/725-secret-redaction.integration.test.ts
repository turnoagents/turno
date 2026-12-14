/**
 * #725, against a real PostgreSQL: the value a Bot prints does not reach the stream, the journal or
 * a channel row.
 *
 * The run goes through the same runtime a person's turn does. The endpoint stands in for a Bot that
 * echoed a saved secret in its answer; the assertions read the SSE the screen would receive and the
 * rows a reload would read. A second test writes the same value to a group line and to memory, and
 * proves a secret kept to another Bot is left alone.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAgentInput } from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { eq } from "drizzle-orm";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { createGroupStore } from "../src/channels/group";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import { agents, channels, users } from "../src/db/schema/core";
import { groupMessages } from "../src/db/schema/group";
import { personalMemories } from "../src/db/schema/memory";
import { createMemoryStore } from "../src/memory/store";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { createSecretRedaction, HIDDEN } from "../src/secrets/redact";
import { testDatabaseUrlFrom } from "./support/database";
import { testEnvironment } from "./support/environment";

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured
  ? testDatabaseUrlFrom({ TEST_DATABASE_URL: configured })
  : undefined;
const db = databaseUrl ? describe : describe.skip;

let endpoint: ReturnType<typeof Bun.serve> | undefined;
let replyText = "the key is sk-live-ABC123 and that is all.";
let issued = false;

const SECRET_A = "sk-live-ABC123";
const SECRET_B = "only-for-bot-b";
const PERSON_SECRET = "person-wide-value";

/** The values a Bot may use, as the stores would hand them to the redactor. */
const redaction = createSecretRedaction({
  readValues: async (_owner, agent) =>
    agent === "local-test-bot"
      ? [SECRET_A, PERSON_SECRET]
      : agent === "other-bot"
        ? [SECRET_B, PERSON_SECRET]
        : [PERSON_SECRET],
});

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
      issued = true;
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

function bot() {
  if (!endpoint) throw new Error("the test endpoint did not start");
  const agent = registeredAgentFromRow({
    id: "local-test-bot",
    name: "Local Test Bot",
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

function runtimeFor(person: { id: string; name: string }) {
  return mountCopilotRuntime(
    config(),
    resolver(),
    async () => person,
    async () => ({ id: person.id, role: "user" }),
    { redaction },
  );
}

function turnInput(threadId: string, runId: string, text: string) {
  return {
    threadId,
    runId,
    state: {},
    messages: [{ id: `m-${runId}`, role: "user", content: text }],
    tools: [],
    context: [],
    forwardedProps: {},
  } satisfies RunAgentInput;
}

function runRequest(threadId: string, runId: string, text: string) {
  return new Request("http://127.0.0.1/api/runtime/agent/local-test-bot/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(turnInput(threadId, runId, text)),
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs)
      throw new Error("condition did not become true in time");
    await Bun.sleep(20);
  }
}

db("secret redaction", () => {
  test("the stream and the journal never carry the value", async () => {
    const person = { id: `u-${randomUUID()}`, name: "Owner" };
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    replyText = `the key is ${SECRET_A} and that is all.`;
    issued = false;
    const runtime = runtimeFor(person);
    const response = await runtime.handler.fetch(
      runRequest(threadId, runId, `remember ${SECRET_A}`),
    );
    expect(response.status).toBe(200);
    const streamed = await response.text();
    expect(streamed).not.toContain(SECRET_A);
    expect(streamed).toContain(HIDDEN);
    expect(issued).toBe(true);
    await waitFor(() => !ɵGLOBAL_STORE.peek(threadId)?.isRunning);
    await Bun.sleep(150);

    const read = await runtime.handler.fetch(
      new Request(`http://127.0.0.1/api/runtime/threads/${threadId}/messages`),
    );
    expect(read.status).toBe(200);
    const body = (await read.json()) as {
      messages: { role: string; content: unknown }[];
    };
    const text = JSON.stringify(body.messages);
    expect(text).not.toContain(SECRET_A);
    expect(text).toContain(HIDDEN);

    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      const stored = await store.getThreadMessages({
        threadId,
        userId: person.id,
      });
      expect(JSON.stringify(stored.messages)).not.toContain(SECRET_A);
      expect(JSON.stringify(stored.messages)).toContain(HIDDEN);
    } finally {
      await store.close();
    }
  });

  test("a group line and a memory are masked for the Bot that wrote them", async () => {
    const database = createDatabase(databaseUrl as string, { max: 5 });
    const owner = `u-${randomUUID()}`;
    const channelId = `c-${randomUUID()}`;
    try {
      await database.insert(users).values({
        id: owner,
        email: `${owner}@example.test`,
        name: "Owner",
      });
      await database
        .insert(agents)
        .values({
          id: "local-test-bot",
          name: "Local Test Bot",
          type: "remote_ag_ui",
          configuration: {},
        })
        .onConflictDoNothing();
      await database.insert(channels).values({
        id: channelId,
        name: "Test channel",
        description: "Test channel",
      });
      const group = createGroupStore(database, () => `thread-${randomUUID()}`, {
        redactText: (input) => redaction.redactText(input),
      });
      const messageId = `g-${randomUUID()}`;
      await group.start(
        {
          ownerUserId: owner,
          channelId,
          messageId,
          agentIds: ["local-test-bot"],
          text: "",
        },
        "local-test-bot",
        `thread-${randomUUID()}`,
      );
      await group.progress(`${messageId}:local-test-bot`, `so ${SECRET_A}`);
      await group.finish(
        `${messageId}:local-test-bot`,
        `it is ${SECRET_A}`,
        "completed",
      );
      const [row] = await database
        .select()
        .from(groupMessages)
        .where(eq(groupMessages.id, `${messageId}:local-test-bot`));
      expect(row?.text).not.toContain(SECRET_A);
      expect(row?.text).toContain(HIDDEN);

      const memory = createMemoryStore(database, {
        redactText: (input) => redaction.redactText(input),
      });
      const formed = await memory.formMemory(owner, {
        content: `the value is ${SECRET_A}`,
        agentId: "local-test-bot",
        sourceApp: "test",
      });
      const rows = await database
        .select()
        .from(personalMemories)
        .where(eq(personalMemories.ownerUserId, owner));
      expect(JSON.stringify(rows)).not.toContain(SECRET_A);
      expect(JSON.stringify(rows)).toContain(HIDDEN);
      expect(formed.id).toBeTruthy();
    } finally {
      await database.$client.close();
    }
  });

  test("a stored row from before the fix is masked when the page is read", async () => {
    const person = { id: `u-${randomUUID()}`, name: "Owner" };
    const threadId = `t-${randomUUID()}`;
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.getOrCreateThread({
        threadId,
        userId: person.id,
        agentId: "local-test-bot",
      });
      await store.saveRun({
        runId: `r-${randomUUID()}`,
        threadId,
        agentId: "local-test-bot",
        parentRunId: null,
        events: [{ type: "RUN_FINISHED" }],
        messages: [
          { id: "old-u", role: "user", content: `the key ${SECRET_A}` },
          { id: "old-a", role: "assistant", content: `it is ${SECRET_A}` },
        ],
        createdAt: Date.now(),
        status: "done",
        userId: person.id,
      });
      ɵGLOBAL_STORE.clear();
      const runtime = runtimeFor(person);
      const read = await runtime.handler.fetch(
        new Request(
          `http://127.0.0.1/api/runtime/threads/${threadId}/messages?limit=50`,
        ),
      );
      expect(read.status).toBe(200);
      const body = (await read.json()) as { messages: unknown[] };
      expect(JSON.stringify(body.messages)).not.toContain(SECRET_A);
      expect(JSON.stringify(body.messages)).toContain(HIDDEN);
    } finally {
      await store.close();
    }
  });

  test("a secret kept to another Bot is not rewritten", async () => {
    const database = createDatabase(databaseUrl as string, { max: 5 });
    const owner = `u-${randomUUID()}`;
    const channelId = `c-${randomUUID()}`;
    try {
      await database.insert(users).values({
        id: owner,
        email: `${owner}@example.test`,
        name: "Owner",
      });
      await database.insert(channels).values({
        id: channelId,
        name: "Test channel",
        description: "Test channel",
      });
      const group = createGroupStore(database, () => `thread-${randomUUID()}`, {
        redactText: (input) => redaction.redactText(input),
      });
      const messageId = `g-${randomUUID()}`;
      await group.start(
        {
          ownerUserId: owner,
          channelId,
          messageId,
          agentIds: ["other-bot"],
          text: "",
        },
        "other-bot",
        `thread-${randomUUID()}`,
      );
      await group.finish(
        `${messageId}:other-bot`,
        `it is ${SECRET_A} and ${SECRET_B} and ${PERSON_SECRET}`,
        "completed",
      );
      const [row] = await database
        .select()
        .from(groupMessages)
        .where(eq(groupMessages.id, `${messageId}:other-bot`));
      // This Bot's own secret and the person-wide one are masked; another Bot's is left alone.
      expect(row?.text).toContain(SECRET_A);
      expect(row?.text).not.toContain(SECRET_B);
      expect(row?.text).not.toContain(PERSON_SECRET);
    } finally {
      await database.$client.close();
    }
  });
});
