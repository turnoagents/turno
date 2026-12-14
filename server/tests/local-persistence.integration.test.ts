/**
 * Durable conversations without CopilotKit Intelligence, against a real PostgreSQL.
 *
 * Run with TEST_DATABASE_URL pointing at a scratch database. The file is skipped without it, like
 * the rest of the upstream integration suite.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAgentInput } from "@ag-ui/client";
import { InMemoryAgentRunner, ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { isLockConflict } from "@openbot/toolkit/lease";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import {
  LocalIntelligence,
  LocalPersistenceError,
  threadTitle,
} from "../src/persistence/local-intelligence";
import { PostgresAgentRunner } from "../src/persistence/postgres-runner";
import { testDatabaseUrlFrom } from "./support/database";
import { testEnvironment } from "./support/environment";

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured
  ? testDatabaseUrlFrom({ TEST_DATABASE_URL: configured })
  : undefined;
const db = databaseUrl ? describe : describe.skip;

let endpoint: ReturnType<typeof Bun.serve> | undefined;
let replyDelayMs = 0;
let replyText = "Resposta durável.";
let emitTool = false;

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
        ...(emitTool
          ? [
              {
                type: "TOOL_CALL_START",
                toolCallId: "call-1",
                toolCallName: "list_inactive_leads",
                parentMessageId: messageId,
              },
              {
                type: "TOOL_CALL_ARGS",
                toolCallId: "call-1",
                delta: "{}",
              },
              { type: "TOOL_CALL_END", toolCallId: "call-1" },
              {
                type: "TOOL_CALL_RESULT",
                messageId: "tool-result-call-1",
                toolCallId: "call-1",
                content: '{"count":1}',
                role: "tool",
              },
              {
                type: "CUSTOM",
                name: "hermes.run.status",
                value: { status: "running" },
              },
            ]
          : []),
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
  );
}

function turnInput(threadId: string, runId: string, text = "Oi") {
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

function runRequest(threadId: string, runId: string, text = "Oi") {
  return new Request("http://127.0.0.1/api/runtime/agent/local-test-bot/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(turnInput(threadId, runId, text)),
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs)
      throw new Error("condition did not become true in time");
    await Bun.sleep(20);
  }
}

db("local persistence configuration and store", () => {
  test("config selects postgres and refuses stray Intelligence variables", () => {
    expect(config().runtime.mode).toBe("postgres");
    expect(config().runtime.intelligence.local?.databaseUrl).toBe(databaseUrl);
    expect(() =>
      loadConfig(
        testEnvironment({
          OPENBOT_PERSISTENCE: "postgres",
          DATABASE_URL: databaseUrl,
        }) as never,
      ),
    ).toThrow(/remove .*INTELLIGENCE/);
  });

  test("title strips markdown and cuts near 60 characters", () => {
    expect(
      threadTitle([{ role: "user", content: "## **Résumé** `les MR` d'hier" }]),
    ).toBe("Résumé les MR d'hier");
    const long = threadTitle([{ role: "user", content: "mot ".repeat(40) }]);
    expect((long ?? "").length).toBeLessThanOrEqual(61);
    expect(long?.endsWith("…")).toBe(true);
  });

  test("locks are idempotent per run, exclusive across runs and lost after cleanup", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const threadId = `t-${randomUUID()}`;
      const runId = `r-${randomUUID()}`;
      await store.getOrCreateThread({
        threadId,
        userId: "u1",
        agentId: "a",
      });
      await store.ɵacquireThreadLock({
        threadId,
        runId,
        userId: "u1",
        agentId: "a",
      });
      await store.ɵacquireThreadLock({
        threadId,
        runId,
        userId: "u1",
        agentId: "a",
      });
      const other = await store
        .ɵacquireThreadLock({
          threadId,
          runId: `r-${randomUUID()}`,
          userId: "u1",
          agentId: "a",
        })
        .catch((error) => error);
      expect(isLockConflict(other)).toBe(true);
      await store.ɵcleanupThreadLock({ threadId, runId });
      const lost = await store
        .ɵrenewThreadLock({ threadId, runId, ttlSeconds: 60 })
        .catch((error) => error);
      expect(isLockConflict(lost)).toBe(true);
    } finally {
      await store.close();
    }
  });

  test("a saved run is read back with its messages and stays owner-only", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const threadId = `t-${randomUUID()}`;
      const runId = `r-${randomUUID()}`;
      await store.getOrCreateThread({
        threadId,
        userId: "owner",
        agentId: "a",
      });
      await store.saveRun({
        runId,
        threadId,
        agentId: "a",
        parentRunId: null,
        events: [{ type: "RUN_FINISHED" }],
        messages: [
          { id: "m1", role: "user", content: "Oi" },
          { id: "m2", role: "assistant", content: "Olá" },
        ],
        createdAt: Date.now(),
        status: "done",
      });
      expect(
        (await store.getThreadMessages({ threadId, userId: "owner" })).messages,
      ).toHaveLength(2);
      await expect(
        store.getThreadMessages({ threadId, userId: "other" }),
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      await store.close();
    }
  });

  test("an instruction written for a model is not read back as history (#622)", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const threadId = `t-${randomUUID()}`;
      await store.getOrCreateThread({
        threadId,
        userId: "owner",
        agentId: "a",
      });
      await store.saveRun({
        runId: `r-${randomUUID()}`,
        threadId,
        agentId: "a",
        parentRunId: null,
        events: [{ type: "RUN_FINISHED" }],
        messages: [
          { id: "m1", role: "user", content: "Pergunta a outro Bot" },
          {
            id: "internal:handoff:run-1",
            role: "user",
            content:
              "You asked agent-4f2c to help with this and it never answered. Say this in your own words.",
          },
          { id: "m2", role: "assistant", content: "Ele não voltou." },
        ],
        createdAt: Date.now(),
        status: "done",
      });
      const read = await store.getThreadMessages({
        threadId,
        userId: "owner",
      });
      expect(
        read.messages.map((message) => (message as { id: string }).id),
      ).toEqual(["m1", "m2"]);
    } finally {
      await store.close();
    }
  });

  test("a thread evicted from the live store is hydrated again", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const threadA = `t-${randomUUID()}`;
      const threadB = `t-${randomUUID()}`;
      for (const threadId of [threadA, threadB]) {
        await store.getOrCreateThread({
          threadId,
          userId: "owner",
          agentId: "a",
        });
        await store.saveRun({
          runId: `r-${randomUUID()}`,
          threadId,
          agentId: "a",
          parentRunId: null,
          events: [{ type: "RUN_FINISHED" }],
          messages: [{ id: `m-${threadId}`, role: "user", content: threadId }],
          createdAt: Date.now(),
          status: "done",
        });
      }
      const runner = new PostgresAgentRunner(store, {
        maxThreads: 1,
        maxRunsPerThread: 10,
      });
      await runner.hydrate(threadA);
      expect(ɵGLOBAL_STORE.peek(threadA)?.historicRuns.length).toBeGreaterThan(
        0,
      );
      await runner.hydrate(threadB);
      expect(ɵGLOBAL_STORE.peek(threadA)).toBeUndefined();
      await runner.hydrate(threadA);
      expect(ɵGLOBAL_STORE.peek(threadA)?.historicRuns.length).toBeGreaterThan(
        0,
      );
    } finally {
      await store.close();
      // The in-memory limits are process-wide; put the default back for the next tests.
      new InMemoryAgentRunner({ maxThreads: 500, maxRunsPerThread: 200 });
      ɵGLOBAL_STORE.clear();
    }
  });
});

db("local persistence through the runtime", () => {
  test("a run survives a restart and another user cannot read or continue it", async () => {
    replyDelayMs = 0;
    replyText = "Resposta durável.";
    const person = { id: `u-${randomUUID()}`, name: "Owner" };
    const other = { id: `u-${randomUUID()}`, name: "Other" };
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    const first = runtimeFor(person);
    const response = await first.handler.fetch(runRequest(threadId, runId));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(replyText);
    await Bun.sleep(100);

    // Restart: the live store is gone, so the second runtime must rehydrate from PostgreSQL.
    ɵGLOBAL_STORE.clear();
    const second = runtimeFor(person);
    await second.postgresRunner?.warm();
    const read = await second.handler.fetch(
      new Request(`http://127.0.0.1/api/runtime/threads/${threadId}/messages`),
    );
    expect(read.status).toBe(200);
    const body = (await read.json()) as {
      messages: { id: string; role: string; content: string }[];
      messageTimes?: Record<string, string>;
    };
    expect(body.messages.map((message) => message.content)).toEqual([
      "Oi",
      replyText,
    ]);
    /*
     * #490: the map rides beside the messages, keyed by the ids above, and only for the owner who
     * just read them. The person's message is stamped at the run's start and the reply at its first
     * event; the old-message rule is proved in thread-message-time-490.integration.test.ts.
     */
    expect(typeof body.messageTimes?.[`m-${runId}`]).toBe("string");
    expect(typeof body.messageTimes?.[body.messages[1]!.id]).toBe("string");

    const foreign = runtimeFor(other);
    await foreign.postgresRunner?.warm();
    const denied = await foreign.handler.fetch(
      new Request(`http://127.0.0.1/api/runtime/threads/${threadId}/messages`),
    );
    expect(denied.status).toBe(404);
    const continuation = await foreign.handler.fetch(
      runRequest(threadId, `r-${randomUUID()}`),
    );
    expect(continuation.status).toBe(404);
    const list = await foreign.handler.fetch(
      new Request("http://127.0.0.1/api/runtime/threads"),
    );
    expect(list.status).toBe(200);
    expect(((await list.json()) as { threads: unknown[] }).threads).toEqual([]);
  });

  test("a run with text and a tool survives a restart without duplicate history", async () => {
    replyDelayMs = 0;
    replyText = "Com ferramenta.";
    emitTool = true;
    const person = { id: `u-${randomUUID()}`, name: "Owner" };
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      const first = runtimeFor(person);
      const response = await first.handler.fetch(runRequest(threadId, runId));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(replyText);
      await Bun.sleep(100);

      await store.ready();
      const runs = await store.loadRuns(threadId);
      expect(runs).toHaveLength(1);
      const types = (runs[0]?.events ?? []).map(
        (event) => (event as { type?: string }).type,
      );
      expect(types).toContain("TOOL_CALL_START");
      expect(types).toContain("TOOL_CALL_RESULT");
      expect(types).toContain("CUSTOM");
      expect(types).toContain("RUN_FINISHED");

      // A reload reads the same persisted thread; a restart without the live store rehydrates it.
      ɵGLOBAL_STORE.clear();
      const second = runtimeFor(person);
      await second.postgresRunner?.warm();
      const read = async () =>
        (await (
          await second.handler.fetch(
            new Request(
              `http://127.0.0.1/api/runtime/threads/${threadId}/messages`,
            ),
          )
        ).json()) as { messages: { role: string; content: string }[] };
      const firstRead = await read();
      const secondRead = await read();
      expect(firstRead.messages.map((message) => message.content)).toEqual([
        "Oi",
        replyText,
        '{"count":1}',
      ]);
      expect(secondRead).toEqual(firstRead);
      expect(await store.loadRuns(threadId)).toHaveLength(1);
    } finally {
      emitTool = false;
      await store.close();
    }
  });

  test("a stopped run ends and does not stay running in PostgreSQL", async () => {
    replyDelayMs = 1_200;
    replyText = "Interrompido.";
    const person = { id: `u-${randomUUID()}`, name: "Owner" };
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    const runtime = runtimeFor(person);
    const observer = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await observer.ready();
      const response = runtime.handler.fetch(
        runRequest(threadId, runId, "Pare"),
      );
      await waitFor(() => ɵGLOBAL_STORE.peek(threadId)?.isRunning === true);
      const stopped = await runtime.postgresRunner?.stop({
        threadId,
        ownerId: person.id,
      });
      expect(stopped).toBe(true);
      expect(await (await response).text()).not.toContain(replyText);
      await waitFor(() => ɵGLOBAL_STORE.peek(threadId)?.isRunning !== true);
      let status: string | undefined;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        status = await observer.runStatus(runId);
        if (status !== "running" && status !== undefined) break;
        await Bun.sleep(20);
      }
      expect(status).not.toBe("running");

      replyDelayMs = 0;
      replyText = "Depois do stop.";
      const again = await runtime.handler.fetch(
        runRequest(threadId, `r-${randomUUID()}`, "De novo"),
      );
      expect(await again.text()).toContain(replyText);
    } finally {
      replyDelayMs = 0;
      await observer.close();
    }
  });

  test("a second concurrent run is refused, and the thread is usable afterwards", async () => {
    replyDelayMs = 300;
    replyText = "Concorrente.";
    const person = { id: `u-${randomUUID()}`, name: "Owner" };
    const threadId = `t-${randomUUID()}`;
    const runtime = runtimeFor(person);
    const first = runtime.handler.fetch(
      runRequest(threadId, `r-${randomUUID()}`),
    );
    const second = runtime.handler.fetch(
      runRequest(threadId, `r-${randomUUID()}`),
    );
    const [a, b] = await Promise.all([first, second]);
    const texts = await Promise.all([a.text(), b.text()]);
    expect(texts.filter((text) => text.includes(replyText))).toHaveLength(1);
    expect(
      texts.filter((text) => text.includes("THREAD_ALREADY_RUNNING")),
    ).toHaveLength(1);
    replyDelayMs = 0;
    const again = await runtime.handler.fetch(
      runRequest(threadId, `r-${randomUUID()}`),
    );
    expect(await again.text()).toContain(replyText);
  });

  test("the question is stored as running and becomes lost after a restart", async () => {
    replyDelayMs = 1_200;
    replyText = "Demorou.";
    const person = { id: `u-${randomUUID()}`, name: "Owner" };
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    const runtime = runtimeFor(person);
    const observer = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    const restarted = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await observer.ready();
      const response = runtime.handler.fetch(runRequest(threadId, runId));
      let status: string | undefined;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        status = await observer.runStatus(runId);
        if (status === "running") break;
        await Bun.sleep(20);
      }
      expect(status).toBe("running");
      const during = await observer.getThreadMessages({
        threadId,
        userId: person.id,
      });
      expect(
        during.messages.some(
          (message) => (message as { content?: string }).content === "Oi",
        ),
      ).toBe(true);

      await restarted.ready();
      expect(await restarted.runStatus(runId)).toBe("lost");
      const after = await restarted.getThreadMessages({
        threadId,
        userId: person.id,
      });
      expect(
        after.messages.some(
          (message) => (message as { content?: string }).content === "Oi",
        ),
      ).toBe(true);
      replyDelayMs = 0;
      await (await response).text();
    } finally {
      replyDelayMs = 0;
      await restarted.close();
      await observer.close();
    }
  });

  test("an expired lock marks its run lost before a different run takes the thread", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const person = `u-${randomUUID()}`;
      const threadId = `t-${randomUUID()}`;
      const oldRunId = `r-${randomUUID()}`;
      const newRunId = `r-${randomUUID()}`;
      await store.saveRun({
        runId: oldRunId,
        threadId,
        agentId: "local-test-bot",
        parentRunId: null,
        events: [],
        messages: [],
        createdAt: Date.now(),
        status: "running",
        userId: person,
      });
      // A run whose process is gone: its lock expired, but the server did not restart.
      await store.ɵacquireThreadLock({
        threadId,
        runId: oldRunId,
        userId: person,
        agentId: "local-test-bot",
        ttlSeconds: 0,
      });
      await store.ɵacquireThreadLock({
        threadId,
        runId: newRunId,
        userId: person,
        agentId: "local-test-bot",
      });
      expect(await store.runStatus(oldRunId)).toBe("lost");
      expect(await store.runStatus(newRunId)).toBeUndefined();
    } finally {
      await store.close();
    }
  });

  test("a routine and a browser run refuse each other on one thread, both ways", async () => {
    replyDelayMs = 250;
    replyText = "Concorrência entre caminhos.";
    const owner = `u-${randomUUID()}`;
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const browserRunner = new PostgresAgentRunner(store);
      const routineRunner = new PostgresAgentRunner(store);
      const agent = await resolver().resolveAgentForActor(
        { id: owner, role: "user" },
        "local-test-bot",
      );
      const start = (
        runner: PostgresAgentRunner,
        threadId: string,
        ownerId?: string,
      ) => {
        const events: { type?: string }[] = [];
        const done = new Promise<void>((resolve, reject) => {
          runner
            .run({
              threadId,
              agent,
              input: turnInput(threadId, `r-${randomUUID()}`),
              ...(ownerId ? { ownerId } : {}),
            })
            .subscribe({
              next: (event) => events.push(event as { type?: string }),
              complete: resolve,
              error: reject,
            });
        });
        return { events, done };
      };

      const browserFirstThread = `t-${randomUUID()}`;
      await store.getOrCreateThread({
        threadId: browserFirstThread,
        userId: owner,
        agentId: "local-test-bot",
      });
      const browserFirst = start(browserRunner, browserFirstThread, owner);
      await waitFor(
        () => ɵGLOBAL_STORE.peek(browserFirstThread)?.isRunning === true,
      );
      const routineSecond = start(routineRunner, browserFirstThread);
      await routineSecond.done;
      expect(
        routineSecond.events.some((event) => event.type === "RUN_ERROR"),
      ).toBe(true);
      await browserFirst.done;
      replyDelayMs = 0;
      const browserAgain = start(browserRunner, browserFirstThread, owner);
      await browserAgain.done;
      expect(
        browserAgain.events.some((event) => event.type === "RUN_ERROR"),
      ).toBe(false);

      replyDelayMs = 250;
      const routineFirstThread = `t-${randomUUID()}`;
      await store.getOrCreateThread({
        threadId: routineFirstThread,
        userId: owner,
        agentId: "local-test-bot",
      });
      const routineFirst = start(routineRunner, routineFirstThread);
      await waitFor(
        () => ɵGLOBAL_STORE.peek(routineFirstThread)?.isRunning === true,
      );
      const browserSecond = start(browserRunner, routineFirstThread, owner);
      await browserSecond.done;
      expect(
        browserSecond.events.some((event) => event.type === "RUN_ERROR"),
      ).toBe(true);
      await routineFirst.done;
      replyDelayMs = 0;
      const routineAgain = start(routineRunner, routineFirstThread);
      await routineAgain.done;
      expect(
        routineAgain.events.some((event) => event.type === "RUN_ERROR"),
      ).toBe(false);
    } finally {
      replyDelayMs = 0;
      await store.close();
    }
  });

  function headlessTurn(store: LocalIntelligence) {
    return createTurnRunner({
      intelligence: store as never,
      runner: new PostgresAgentRunner(store),
      admission: async ({ signal }) => signal,
      buildAgentFor: async ({ ownerUserId, agentId }) =>
        resolver().resolveAgentForActor(
          { id: ownerUserId, role: "user" },
          agentId,
        ),
    });
  }

  test("a headless turn writes the thread and is readable afterwards", async () => {
    replyDelayMs = 0;
    replyText = "Rotina respondeu.";
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const turn = headlessTurn(store);
      const ownerUserId = `u-${randomUUID()}`;
      const threadId = `t-${randomUUID()}`;
      const result = await turn({
        ownerUserId,
        routineId: `routine-${randomUUID()}`,
        agentId: "local-test-bot",
        threadId,
        instruction: "Faça a rotina.",
      });
      expect(result.replyText).toContain(replyText);
      const history = await store.getThreadMessages({
        threadId,
        userId: ownerUserId,
      });
      expect(history.messages.length).toBeGreaterThanOrEqual(2);
      expect(
        history.messages.some(
          (message) => (message as { content?: string }).content === replyText,
        ),
      ).toBe(true);
    } finally {
      await store.close();
    }
  });

  test("an approved continuation resumes the same durable thread", async () => {
    replyDelayMs = 0;
    replyText = "Continuação aprovada.";
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const turn = headlessTurn(store);
      const ownerUserId = `u-${randomUUID()}`;
      const threadId = `t-${randomUUID()}`;
      const snapshot = {
        runId: `r-${randomUUID()}`,
        threadId,
        toolCallId: "tc-1",
        toolName: "ask",
        args: {},
        messages: [
          { id: "u-1", role: "user", content: "Peça aprovação." },
          {
            id: "a-1",
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "tc-1",
                type: "function",
                function: { name: "ask", arguments: "{}" },
              },
            ],
          },
        ],
        state: {},
        context: [],
        forwardedProps: {},
      };
      const result = await turn({
        ownerUserId,
        routineId: `routine-${randomUUID()}`,
        agentId: "local-test-bot",
        threadId,
        instruction: "continuar",
        continuation: {
          snapshot: snapshot as never,
          result: { content: "sim" },
          messageId: "tool-result-1",
        },
      });
      expect(result.replyText).toContain(replyText);
      const history = await store.getThreadMessages({
        threadId,
        userId: ownerUserId,
      });
      expect(
        history.messages.some(
          (message) =>
            (message as { role?: string; toolCallId?: string }).role ===
              "tool" &&
            (message as { toolCallId?: string }).toolCallId === "tc-1",
        ),
      ).toBe(true);
    } finally {
      await store.close();
    }
  });
  test("history page 2 after an edit is refused instead of serving a removed message", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const person = `u-${randomUUID()}`;
      const threadId = `t-${randomUUID()}`;
      const oldRunId = `r-${randomUUID()}`;
      const messages = Array.from({ length: 100 }, (_, index) => ({
        id: `a-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        content: `message ${index}`,
      }));
      await store.saveRun({
        runId: oldRunId,
        threadId,
        agentId: "local-test-bot",
        parentRunId: null,
        events: [],
        messages,
        createdAt: Date.now(),
        status: "done",
        userId: person,
      });
      const page1 = await store.getThreadMessagesPage({
        threadId,
        userId: person,
        limit: 50,
      });
      expect(page1.snapshot).not.toBeNull();
      expect(page1.nextCursor).not.toBeNull();

      /*
       * A new turn starts between the two pages and cuts the conversation back (an edit). The
       * append-only store keeps one current truth and no version history, so the old cursor was
       * removed with the message. A conversation created after the upgrade has no snapshot to
       * fall back to: page 2 is refused and the caller starts again from page 1. Legacy threads,
       * whose snapshots this release keeps, still serve the pinned page (proved in the #249
       * integration file).
       */
      await store.saveRun({
        runId: `r-${randomUUID()}`,
        threadId,
        agentId: "local-test-bot",
        parentRunId: null,
        events: [],
        messages: messages.slice(0, 10),
        createdAt: Date.now(),
        status: "done",
        userId: person,
      });

      await expect(
        store.getThreadMessagesPage({
          threadId,
          userId: person,
          limit: 50,
          cursor: page1.nextCursor as string,
          snapshot: page1.snapshot as number,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: "history_cursor_gone",
      });

      let lost: unknown;
      try {
        await store.getThreadMessagesPage({
          threadId,
          userId: person,
          limit: 50,
          cursor: page1.nextCursor as string,
        });
      } catch (error) {
        lost = error;
      }
      expect(lost).toBeInstanceOf(LocalPersistenceError);
      expect((lost as LocalPersistenceError).status).toBe(409);
      expect((lost as LocalPersistenceError).code).toBe("history_cursor_gone");
      expect((lost as LocalPersistenceError).message).toContain("page 1");
    } finally {
      await store.close();
    }
  });

  test("a page with only tool and reasoning walks back to a visible message", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const person = `u-${randomUUID()}`;
      const threadId = `t-${randomUUID()}`;
      const messages = [
        ...Array.from({ length: 50 }, (_, index) => ({
          id: `old-${index}`,
          role: index === 0 ? "user" : "assistant",
          content: `old ${index}`,
        })),
        ...Array.from({ length: 50 }, (_, index) => ({
          id: `trace-${index}`,
          role: index % 2 === 0 ? "tool" : "reasoning",
          content: `trace ${index}`,
        })),
      ];
      await store.saveRun({
        runId: `r-${randomUUID()}`,
        threadId,
        agentId: "local-test-bot",
        parentRunId: null,
        events: [],
        messages,
        createdAt: Date.now(),
        status: "done",
        userId: person,
      });
      const page = await store.getThreadMessagesPage({
        threadId,
        userId: person,
        limit: 50,
      });
      expect(
        page.messages.some((message) => {
          const role = (message as { role?: string }).role;
          return role === "user" || role === "assistant";
        }),
      ).toBe(true);
      expect(page.messages.length).toBe(50);
    } finally {
      await store.close();
    }
  });

  test("a run that finishes between two pages keeps page 1's snapshot and cursor (#670)", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const person = `u-${randomUUID()}`;
      const threadId = `t-${randomUUID()}`;
      const runId = `r-${randomUUID()}`;
      const messages = Array.from({ length: 100 }, (_, index) => ({
        id: `m-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        content: `message ${index}`,
      }));
      await store.saveRun({
        runId,
        threadId,
        agentId: "local-test-bot",
        parentRunId: null,
        events: [],
        messages,
        createdAt: Date.now(),
        status: "running",
        userId: person,
      });
      const page1 = await store.getThreadMessagesPage({
        threadId,
        userId: person,
        limit: 50,
      });
      expect(page1.snapshot).not.toBeNull();
      expect(page1.nextCursor).not.toBeNull();

      // The same run finishes between the two reads, now holding the whole turn.
      await store.saveRun({
        runId,
        threadId,
        agentId: "local-test-bot",
        parentRunId: null,
        events: [],
        messages: [
          ...messages,
          ...Array.from({ length: 20 }, (_, index) => ({
            id: `tail-${index}`,
            role: "assistant",
            content: `tail ${index}`,
          })),
        ],
        createdAt: Date.now(),
        status: "done",
        userId: person,
      });
      const page2 = await store.getThreadMessagesPage({
        threadId,
        userId: person,
        limit: 50,
        cursor: page1.nextCursor as string,
        snapshot: page1.snapshot as number,
      });
      expect(page2.snapshot).toBe(page1.snapshot);
      expect(page2.messages.length).toBeGreaterThan(0);
    } finally {
      await store.close();
    }
  });

  test("an assistant message with only tool calls is not a visible opening (#670)", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const person = `u-${randomUUID()}`;
      const threadId = `t-${randomUUID()}`;
      await store.saveRun({
        runId: `r-${randomUUID()}`,
        threadId,
        agentId: "local-test-bot",
        parentRunId: null,
        events: [],
        messages: [
          ...Array.from({ length: 50 }, (_, index) => ({
            id: `old-${index}`,
            role: index === 0 ? "user" : "assistant",
            content: `old ${index}`,
          })),
          ...Array.from({ length: 50 }, (_, index) => ({
            id: `tool-only-${index}`,
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: `call-${index}`,
                type: "function",
                function: { name: "read_file", arguments: "{}" },
              },
            ],
          })),
        ],
        createdAt: Date.now(),
        status: "done",
        userId: person,
      });
      const page = await store.getThreadMessagesPage({
        threadId,
        userId: person,
        limit: 50,
      });
      const visible = page.messages.some((message) => {
        const said = message as { role?: string; content?: unknown };
        return (
          said.role === "user" ||
          (said.role === "assistant" &&
            typeof said.content === "string" &&
            said.content.trim().length > 0)
        );
      });
      expect(visible).toBe(true);
      expect(page.messages.length).toBe(50);
    } finally {
      await store.close();
    }
  });
});
