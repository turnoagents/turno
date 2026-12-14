import { expect, test } from "bun:test";
import { HermesBridge } from "../src/bridge";
import type { BridgeConfig } from "../src/config";
import type { AguiEvent } from "../src/types";
import { FakeHermes, scriptedApprovalRun } from "./fake-hermes";

const TOKEN = "openbot-agent-token-0123456789";
const HERMES_KEY = "hermes-api-key-0123456789";

function config(overrides: Partial<BridgeConfig> = {}): BridgeConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    agentToken: TOKEN,
    hermesBaseUrl: "http://127.0.0.1:1",
    hermesApiKey: HERMES_KEY,
    maxInputChars: 1_000,
    maxOutputChars: 10_000,
    maxConcurrent: 2,
    runTimeoutMs: 2_000,
    pendingTtlMs: 60_000,
    maxBodyBytes: 100_000,
    ...overrides,
  };
}

function input(
  text = "Olá",
  threadId = "thread-1",
  runId = "run-1",
): Record<string, unknown> {
  return {
    threadId,
    runId,
    messages: [{ id: "m-1", role: "user", content: text }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  };
}

function request(
  body: Record<string, unknown>,
  token = TOKEN,
  signal?: AbortSignal,
): Request {
  return new Request("http://bridge.test/ag-ui", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

async function eventsOf(response: Response): Promise<AguiEvent[]> {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((frame) => JSON.parse(frame.replace(/^data: /, "")) as AguiEvent);
}

test("health is open; every other route needs the OpenBot token", async () => {
  const bridge = new HermesBridge(config(), { hermes: new FakeHermes() });
  expect(
    (await bridge.handle(new Request("http://bridge.test/health"))).status,
  ).toBe(200);
  expect(
    (await bridge.handle(request(input(), "wrong-token-0123456789"))).status,
  ).toBe(401);
  const missing = new Request("http://bridge.test/ag-ui", {
    method: "POST",
    body: JSON.stringify(input()),
  });
  expect((await bridge.handle(missing)).status).toBe(401);
});

test("a closed admission guard refuses the run before it reaches Hermes", async () => {
  const fake = new FakeHermes();
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    admission: {
      async withAdmission<T>(_work: () => Promise<T>): Promise<T> {
        throw new Error("closed");
      },
    },
  });
  const response = await bridge.handle(request(input()));
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("model_account_unavailable");
  expect(fake.creates).toHaveLength(0);
});

test("the admission guard spans the Hermes run creation", async () => {
  const fake = new FakeHermes([
    [{ event: "run.completed", seq: 0, output: "ok" }],
  ]);
  let locked = false;
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    admission: {
      async withAdmission<T>(work: () => Promise<T>): Promise<T> {
        locked = true;
        try {
          return await work();
        } finally {
          expect(fake.creates).toHaveLength(1);
          locked = false;
        }
      },
    },
  });
  const response = await bridge.handle(request(input()));
  expect(response.status).toBe(200);
  expect(locked).toBe(false);
  await eventsOf(response);
});

test("the managed-agent header is accepted as well as Bearer", async () => {
  const fake = new FakeHermes([
    [{ event: "run.completed", seq: 0, output: "ok" }],
  ]);
  const bridge = new HermesBridge(config(), { hermes: fake });
  const response = await bridge.handle(
    new Request("http://bridge.test/ag-ui", {
      method: "POST",
      headers: {
        "x-openbot-agent-token": TOKEN,
        "content-type": "application/json",
      },
      body: JSON.stringify(input()),
    }),
  );
  expect(response.status).toBe(200);
  expect(await eventsOf(response)).toContainEqual(
    expect.objectContaining({ type: "RUN_FINISHED" }),
  );
});

test("the input ceiling is refused before a Hermes run starts", async () => {
  const fake = new FakeHermes();
  const bridge = new HermesBridge(config({ maxInputChars: 3 }), {
    hermes: fake,
  });
  const response = await bridge.handle(request(input("quatro")));
  expect(response.status).toBe(413);
  expect(fake.creates).toHaveLength(0);
});

test("the body ceiling is refused before parsing", async () => {
  const fake = new FakeHermes();
  const bridge = new HermesBridge(config({ maxBodyBytes: 20 }), {
    hermes: fake,
  });
  const response = await bridge.handle(request(input()));
  expect(response.status).toBe(413);
  expect(fake.creates).toHaveLength(0);
});

test("a second run on one thread is refused while the first is open", async () => {
  const fake = new FakeHermes([
    [
      { event: "message.delta", seq: 0, delta: "a" },
      { event: "run.completed", seq: 1, output: "a" },
    ],
  ]);
  fake.delayMs = 500;
  const bridge = new HermesBridge(config(), { hermes: fake });
  const abort = new AbortController();
  const first = await bridge.handle(
    request(input("um", "thread-busy", "run-1"), TOKEN, abort.signal),
  );
  expect(first.status).toBe(200);
  const second = await bridge.handle(
    request(input("dois", "thread-busy", "run-2")),
  );
  expect(second.status).toBe(409);
  abort.abort();
  await Bun.sleep(20);
});

test("the concurrency ceiling answers 429 with a clear code", async () => {
  const fake = new FakeHermes([
    [
      { event: "message.delta", seq: 0, delta: "a" },
      { event: "run.completed", seq: 1, output: "a" },
    ],
    [{ event: "run.completed", seq: 0, output: "b" }],
  ]);
  fake.delayMs = 500;
  const bridge = new HermesBridge(config({ maxConcurrent: 1 }), {
    hermes: fake,
  });
  const abort = new AbortController();
  const first = await bridge.handle(
    request(input("um", "thread-1", "run-1"), TOKEN, abort.signal),
  );
  expect(first.status).toBe(200);
  const second = await bridge.handle(
    request(input("dois", "thread-2", "run-2")),
  );
  expect(second.status).toBe(429);
  expect((await second.json()) as { code: string }).toMatchObject({
    code: "too_many_runs",
  });
  abort.abort();
  await Bun.sleep(20);
});

test("two messages on one thread use the same Hermes session", async () => {
  const fake = new FakeHermes([
    [{ event: "run.completed", seq: 0, output: "primeira" }],
    [{ event: "run.completed", seq: 0, output: "segunda" }],
  ]);
  const bridge = new HermesBridge(config(), { hermes: fake });
  const first = await eventsOf(
    await bridge.handle(request(input("um", "thread-session", "run-1"))),
  );
  const second = await eventsOf(
    await bridge.handle(request(input("dois", "thread-session", "run-2"))),
  );
  expect(fake.creates.map((call) => call.sessionId)).toEqual([
    "thread-session",
    "thread-session",
  ]);
  expect(
    first.find((event) => event.name === "hermes.run.started")?.value,
  ).toMatchObject({ sessionId: "thread-session" });
  expect(
    first
      .filter((event) => event.name === "hermes.run.status")
      .map((event) => (event.value as { status: string }).status),
  ).toEqual(["running", "completed"]);
  expect(second.some((event) => event.type === "RUN_FINISHED")).toBe(true);
});

test("an approval parks the run and an answer releases it", async () => {
  const fake = new FakeHermes([scriptedApprovalRun("p-1")]);
  const bridge = new HermesBridge(config(), { hermes: fake });
  const first = await eventsOf(
    await bridge.handle(request(input("apague", "thread-a", "run-1"))),
  );
  const finished = first.find((event) => event.type === "RUN_FINISHED");
  expect(finished).toBeDefined();
  expect(
    (finished as { outcome?: { type?: string } } | undefined)?.outcome?.type,
  ).toBe("interrupt");
  expect(
    first
      .filter((event) => event.name === "hermes.run.status")
      .map((event) => (event.value as { status: string }).status),
  ).toEqual(["running", "waiting_approval"]);
  expect(bridge.pending("thread-a")?.interruptId).toBe("p-1");

  const resume = {
    ...input("apague", "thread-a", "run-2"),
    resume: [
      { interruptId: "p-1", status: "resolved", payload: { choice: "once" } },
    ],
  };
  const second = await eventsOf(await bridge.handle(request(resume)));
  expect(fake.approvals).toEqual([
    {
      runId: "hermes-1",
      choice: "once",
      requestId: "p-1",
      executionGeneration: 1,
    },
  ]);
  expect(bridge.pending("thread-a")).toBeUndefined();
  expect(second[0]?.type).toBe("RUN_STARTED");
  expect(
    second.some((event) => event.name === "hermes.approval.resolved"),
  ).toBe(true);
  expect(
    second.some(
      (event) =>
        event.type === "CUSTOM" &&
        event.name === "hermes.approval.resolved" &&
        (event.value as { choice: string }).choice === "once",
    ),
  ).toBe(true);
  expect(second.some((event) => event.type === "TOOL_CALL_RESULT")).toBe(true);
  expect(second.some((event) => event.type === "RUN_FINISHED")).toBe(true);
});

test("denying sends deny and never approves the tool", async () => {
  const fake = new FakeHermes([scriptedApprovalRun("p-2")]);
  const bridge = new HermesBridge(config(), { hermes: fake });
  await eventsOf(
    await bridge.handle(request(input("apague", "thread-d", "run-1"))),
  );
  const resume = {
    ...input("apague", "thread-d", "run-2"),
    resume: [
      { interruptId: "p-2", status: "resolved", payload: { choice: "deny" } },
    ],
  };
  const second = await eventsOf(await bridge.handle(request(resume)));
  expect(fake.approvals[0]?.choice).toBe("deny");
  expect(
    second.some(
      (event) =>
        event.type === "CUSTOM" &&
        event.name === "hermes.approval.resolved" &&
        (event.value as { choice: string }).choice === "deny",
    ),
  ).toBe(true);
  expect(second.some((event) => event.type === "TOOL_CALL_RESULT")).toBe(true);
});

test("an answer with an unknown choice leaves the approval waiting", async () => {
  const fake = new FakeHermes([scriptedApprovalRun("p-3")]);
  const bridge = new HermesBridge(config(), { hermes: fake });
  await eventsOf(
    await bridge.handle(request(input("apague", "thread-i", "run-1"))),
  );
  const resume = {
    ...input("apague", "thread-i", "run-2"),
    resume: [
      { interruptId: "p-3", status: "resolved", payload: { choice: "maybe" } },
    ],
  };
  const response = await bridge.handle(request(resume));
  expect(response.status).toBe(400);
  expect(fake.approvals).toHaveLength(0);
  expect(bridge.pending("thread-i")?.interruptId).toBe("p-3");
});

test("cancelling an approval stops the Hermes run", async () => {
  const fake = new FakeHermes([scriptedApprovalRun("p-4")]);
  const bridge = new HermesBridge(config(), { hermes: fake });
  await eventsOf(
    await bridge.handle(request(input("apague", "thread-c", "run-1"))),
  );
  const resume = {
    ...input("apague", "thread-c", "run-2"),
    resume: [{ interruptId: "p-4", status: "cancelled" }],
  };
  const events = await eventsOf(await bridge.handle(request(resume)));
  expect(fake.stops).toEqual(["hermes-1"]);
  expect(
    events.some(
      (event) =>
        event.type === "RUN_FINISHED" &&
        (event.outcome as { type: string }).type === "cancelled",
    ),
  ).toBe(true);
  expect(bridge.pending("thread-c")).toBeUndefined();
});

test("aborting the OpenBot request stops the Hermes run", async () => {
  const fake = new FakeHermes([
    [
      { event: "message.delta", seq: 0, delta: "a" },
      { event: "run.completed", seq: 1, output: "a" },
    ],
  ]);
  fake.delayMs = 500;
  const bridge = new HermesBridge(config(), { hermes: fake });
  const abort = new AbortController();
  const response = await bridge.handle(
    request(input("pare", "thread-stop", "run-1"), TOKEN, abort.signal),
  );
  expect(response.status).toBe(200);
  abort.abort();
  const events = await eventsOf(response);
  expect(
    events
      .filter((event) => event.name === "hermes.run.status")
      .map((event) => (event.value as { status: string }).status),
  ).toEqual(["running", "cancelled"]);
  expect(
    events.some(
      (event) =>
        event.type === "RUN_FINISHED" &&
        (event.outcome as { type?: string } | undefined)?.type === "cancelled",
    ),
  ).toBe(true);
  await Bun.sleep(30);
  expect(fake.stops).toContain("hermes-1");
});

test("a run that outlives its deadline is stopped and reported", async () => {
  const fake = new FakeHermes([
    [{ event: "message.delta", seq: 0, delta: "tarde" }],
  ]);
  fake.delayMs = 500;
  const bridge = new HermesBridge(config({ runTimeoutMs: 50 }), {
    hermes: fake,
  });
  const events = await eventsOf(
    await bridge.handle(request(input("demore", "thread-t", "run-1"))),
  );
  expect(
    events.some(
      (event) => event.type === "RUN_ERROR" && event.code === "timeout",
    ),
  ).toBe(true);
  expect(
    events.some(
      (event) =>
        event.name === "hermes.run.status" &&
        (event.value as { status?: string }).status === "timeout",
    ),
  ).toBe(true);
  await Bun.sleep(20);
  expect(fake.stops).toContain("hermes-1");
});

test("an approval nobody answers is stopped after its deadline", async () => {
  const fake = new FakeHermes([scriptedApprovalRun("p-5")]);
  const now = 1_000;
  const bridge = new HermesBridge(config({ pendingTtlMs: 1_000 }), {
    hermes: fake,
    now: () => now,
  });
  await eventsOf(
    await bridge.handle(request(input("apague", "thread-s", "run-1"))),
  );
  await bridge.sweep(now + 1);
  expect(bridge.pending("thread-s")).toBeDefined();
  await bridge.sweep(now + 1_001);
  expect(bridge.pending("thread-s")).toBeUndefined();
  expect(fake.stops).toContain("hermes-1");
});

test("a run is admitted with an idempotency key and recorded in the journal", async () => {
  const fake = new FakeHermes([
    [{ event: "run.completed", seq: 0, output: "Pronto." }],
  ]);
  const records: { status: string; hermesRunId?: string }[] = [];
  const registry = {
    register: async (input: { status: string; hermesRunId?: string }) => {
      records.push({ status: input.status, hermesRunId: input.hermesRunId });
    },
    get: async () => null,
    listActive: async () => [],
    markLost: async () => undefined,
    acquireLease: async () => ({ state: "acquired" as const }),
    renewLease: async () => true,
    releaseLease: async () => true,
  };
  const bridge = new HermesBridge(config(), { hermes: fake, runs: registry });
  const body = input("Olá", "thread-run", "run-journal");
  body.forwardedProps = { openbotRun: "signed-run-token" };
  const response = await bridge.handle(request(body));
  expect(await response.text()).toContain("Pronto.");
  expect(fake.idempotencyKeys).toEqual(["run-journal"]);
  expect(records[0]).toEqual({
    status: "running",
    hermesRunId: "hermes-1",
  });
  expect(records.some((record) => record.status === "completed")).toBe(true);
});

test("a retry of a live run reconnects instead of creating another Hermes run", async () => {
  const fake = new FakeHermes();
  fake.seed("hermes-existing", [
    { event: "message.delta", seq: 3, delta: "Continuando." },
    { event: "run.completed", seq: 4, output: "Continuando." },
  ]);
  const registry = {
    register: async () => undefined,
    get: async () => ({
      openbotRunId: "run-existing",
      threadId: "thread-existing",
      botId: "bot",
      actorId: "person",
      hermesRunId: "hermes-existing",
      sessionId: "thread-existing",
      sessionGeneration: 1,
      lastSeq: 2,
      status: "running" as const,
      approvalId: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    listActive: async () => [],
    markLost: async () => undefined,
    acquireLease: async () => ({ state: "acquired" as const }),
    renewLease: async () => true,
    releaseLease: async () => true,
  };
  const bridge = new HermesBridge(config(), { hermes: fake, runs: registry });
  const body = input("Olá", "thread-existing", "run-existing");
  body.forwardedProps = { openbotRun: "signed-run-token" };
  const response = await bridge.handle(request(body));
  const text = await response.text();
  expect(text).toContain("Continuando.");
  expect(fake.creates).toHaveLength(0);
});

test("a Hermes stream that dies marks the run lost exactly once", async () => {
  const fake = new FakeHermes();
  fake.failEvents = new Error("the stream closed");
  const records: { status: string; error?: string }[] = [];
  const registry = {
    register: async (input: { status: string; error?: string }) => {
      records.push({ status: input.status, error: input.error });
    },
    get: async () => null,
    listActive: async () => [],
    markLost: async () => undefined,
    acquireLease: async () => ({ state: "acquired" as const }),
    renewLease: async () => true,
    releaseLease: async () => true,
  };
  const bridge = new HermesBridge(config(), { hermes: fake, runs: registry });
  const body = input("Olá", "thread-hermes-dies", "run-hermes-dies");
  body.forwardedProps = { openbotRun: "signed-run-token" };
  const response = await bridge.handle(request(body));
  expect(await response.text()).toContain("RUN_ERROR");
  expect(records.filter((record) => record.status === "lost")).toHaveLength(1);
  expect(records.find((record) => record.status === "lost")?.error).toBe(
    "failed",
  );
});

test("the MCP proxy sees exactly one live run's signed assertion", async () => {
  const fake = new FakeHermes([
    [{ event: "run.completed", seq: 0, output: "Pronto." }],
  ]);
  fake.delayMs = 100;
  const bridge = new HermesBridge(config(), { hermes: fake });
  const body = input("Olá", "thread-mcp", "run-1");
  body.forwardedProps = { openbotRun: "signed-run-token" };
  const response = await bridge.handle(request(body));
  expect(bridge.mcpContext()).toEqual({
    active: 1,
    token: "signed-run-token",
  });
  await response.text();
  await Bun.sleep(30);
  expect(bridge.mcpContext()).toEqual({ active: 0 });
});

test("logs carry no message text, key or token", async () => {
  const logs: Record<string, unknown>[] = [];
  const script = scriptedApprovalRun("p-6");
  script[1] = {
    ...script[1],
    command: `rm -rf /tmp/${HERMES_KEY}`,
  };
  const fake = new FakeHermes([script]);
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    log: (line) => logs.push(line),
  });
  await eventsOf(
    await bridge.handle(
      request(input("minha mensagem privada", "thread-l", "run-1")),
    ),
  );
  const all = JSON.stringify(logs);
  expect(all).not.toContain("minha mensagem privada");
  expect(all).not.toContain(HERMES_KEY);
  expect(all).not.toContain(TOKEN);
  expect(all).toContain("[private]");
});

const RENDER_ARGS = {
  target: "chat",
  operations: [
    {
      version: "1.0",
      createSurface: { surfaceId: "reserva", catalogId: "turno/ui@1" },
    },
  ],
};

test("a render_ui call the proxy drew is not replaced by Hermes' preview", async () => {
  const fake = new FakeHermes([
    [
      {
        event: "tool.started",
        seq: 0,
        tool: "render_ui",
        preview: '{"target":"chat"}',
        tool_call_id: "call-9",
      },
      {
        event: "tool.completed",
        seq: 1,
        tool: "render_ui",
        error: false,
        tool_call_id: "call-9",
        preview: "",
      },
      { event: "run.completed", seq: 2, output: "ok" },
    ],
  ]);
  fake.delayMs = 50;
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    // A Platform MCP is what makes the proxy the one that draws render_ui.
    mcp: async () => new Response("{}"),
  });
  const response = await bridge.handle(request(input()));
  expect(bridge.renderUi(RENDER_ARGS)).toBe(true);
  const events = await eventsOf(response);

  const starts = events.filter((event) => event.type === "TOOL_CALL_START");
  expect(starts).toHaveLength(1);
  expect(starts[0]).toMatchObject({
    type: "TOOL_CALL_START",
    toolCallName: "render_ui",
  });
  const args = events.filter((event) => event.type === "TOOL_CALL_ARGS");
  expect(args).toHaveLength(1);
  expect(JSON.parse(String(args[0]?.delta))).toEqual(RENDER_ARGS);
  // Hermes' preview pair is dropped, so the browser has one call and no stray result.
  expect(
    events.filter((event) => event.type === "TOOL_CALL_RESULT"),
  ).toHaveLength(0);
});

test("a form action becomes the user message for the next Hermes run", async () => {
  const fake = new FakeHermes([
    [{ event: "run.completed", seq: 0, output: "Recebi." }],
  ]);
  const bridge = new HermesBridge(config(), { hermes: fake });
  const body = input("", "thread-action", "run-action");
  body.forwardedProps = {
    a2uiAction: {
      version: "1.0",
      action: {
        name: "submit",
        surfaceId: "reserva",
        sourceComponentId: "enviar",
        context: { nome: "Ana", pessoas: 2, password: "segredo" },
      },
    },
  };
  const response = await bridge.handle(request(body));
  expect(response.status).toBe(200);
  await eventsOf(response);

  const sent = fake.creates[0]?.input ?? "";
  expect(sent).toContain("The person submitted the interface.");
  expect(sent).toContain('"nome":"Ana"');
  expect(sent).toContain('"pessoas":2');
  expect(sent).not.toContain("segredo");
});

test("an oversized form action is refused before Hermes sees it", async () => {
  const fake = new FakeHermes();
  const bridge = new HermesBridge(config(), { hermes: fake });
  const body = input("", "thread-big", "run-big");
  body.forwardedProps = {
    a2uiAction: { action: { text: "x".repeat(20_000) } },
  };
  const response = await bridge.handle(request(body));
  expect(response.status).toBe(413);
  expect((await response.json()).code).toBe("form_action_invalid");
  expect(fake.creates).toHaveLength(0);
});

function leasedRegistry(
  acquire: (run: string, messageId?: string) => Promise<"acquired" | "busy">,
  calls: string[] = [],
) {
  return {
    register: async () => undefined,
    get: async () => null,
    listActive: async () => [],
    markLost: async () => undefined,
    acquireLease: async (run: string, messageId?: string) => {
      calls.push(`acquire:${run}`);
      const outcome = await acquire(run, messageId);
      return outcome === "acquired"
        ? { state: "acquired" as const }
        : { state: "busy" as const, waitingForApproval: false };
    },
    renewLease: async () => true,
    releaseLease: async (run: string) => {
      calls.push(`release:${run}`);
      return true;
    },
  };
}

test("a run waits for the Bot's profile lease, then runs and releases it when the stream ends", async () => {
  const fake = new FakeHermes([
    [{ event: "run.completed", seq: 0, output: "Pronto." }],
  ]);
  const calls: string[] = [];
  let busyAnswers = 2;
  const sleeps: number[] = [];
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    runs: leasedRegistry(async () => {
      if (busyAnswers > 0) {
        busyAnswers -= 1;
        return "busy";
      }
      return "acquired";
    }, calls),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    leaseWaitMs: 60_000,
  });
  const body = input("Olá", "thread-lease", "run-lease");
  body.forwardedProps = { openbotRun: "signed-lease-token" };
  const response = await bridge.handle(request(body));
  expect(await response.text()).toContain("Pronto.");
  expect(fake.idempotencyKeys).toEqual(["run-lease"]);
  expect(sleeps.length).toBe(2);
  expect(calls.filter((call) => call.startsWith("acquire:")).length).toBe(3);
  expect(calls).toContain("release:signed-lease-token");
});

test("a run that never gets the Bot's lease answers agent_busy and starts no Hermes run", async () => {
  const fake = new FakeHermes();
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    runs: leasedRegistry(async () => "busy"),
    sleep: async () => undefined,
    leaseWaitMs: 0,
  });
  const body = input("Olá", "thread-busy", "run-busy");
  body.forwardedProps = { openbotRun: "signed-busy-token" };
  const response = await bridge.handle(request(body));
  expect(response.status).toBe(503);
  expect(((await response.json()) as { code: string }).code).toBe("agent_busy");
  expect(fake.idempotencyKeys).toEqual([]);
});

test("a journal that cannot be reached refuses the run before Hermes sees it", async () => {
  const fake = new FakeHermes();
  const registry = {
    ...leasedRegistry(async () => "acquired"),
    acquireLease: async () => {
      throw new Error("journal down");
    },
  };
  const bridge = new HermesBridge(config(), { hermes: fake, runs: registry });
  const body = input("Olá", "thread-down", "run-down");
  body.forwardedProps = { openbotRun: "signed-down-token" };
  const response = await bridge.handle(request(body));
  expect(response.status).toBe(503);
  expect(((await response.json()) as { code: string }).code).toBe(
    "journal_unavailable",
  );
  expect(fake.idempotencyKeys).toEqual([]);
});

test("a run without a signed run context takes no lease", async () => {
  const fake = new FakeHermes([
    [{ event: "run.completed", seq: 0, output: "Pronto." }],
  ]);
  const calls: string[] = [];
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    runs: leasedRegistry(async () => "acquired", calls),
  });
  const response = await bridge.handle(
    request(input("Olá", "thread-none", "run-none")),
  );
  expect(await response.text()).toContain("Pronto.");
  expect(calls).toEqual([]);
});

/**
 * A lease registry with its own clock. Each renewal is one minute of the run's life; the lease lives
 * ten minutes past its last renewal, and a renewal after that is refused. `waiting` is what the
 * server records when a run reports it is parked on an approval.
 */
function clockedLeases() {
  const TTL_MS = 10 * 60_000;
  let clock = 0;
  let holder: string | undefined;
  let holderThread = "";
  let expiresAt = 0;
  let waiting = false;
  const renewals: boolean[] = [];
  const waitingFlags: boolean[] = [];
  const registry = {
    register: async () => undefined,
    get: async () => null,
    listActive: async () => [],
    markLost: async () => undefined,
    acquireLease: async (run: string, messageId?: string) => {
      void messageId;
      if (holder && holder !== run && expiresAt > clock)
        return {
          state: "busy" as const,
          waitingForApproval: waiting,
          threadId: holderThread,
        };
      holder = run;
      expiresAt = clock + TTL_MS;
      waiting = false;
      return { state: "acquired" as const };
    },
    renewLease: async (run: string, waitingForApproval?: boolean) => {
      clock += 60_000;
      if (waitingForApproval !== undefined) {
        waiting = waitingForApproval;
        waitingFlags.push(waitingForApproval);
      }
      if (holder !== run || expiresAt <= clock) {
        renewals.push(false);
        return false;
      }
      expiresAt = clock + TTL_MS;
      renewals.push(true);
      return true;
    },
    releaseLease: async (run: string) => {
      if (holder !== run) return false;
      holder = undefined;
      return true;
    },
  };
  return {
    registry,
    renewals,
    waitingFlags,
    state: () => ({ clock, holder, expiresAt, waiting }),
    setThread: (threadId: string) => {
      holderThread = threadId;
    },
  };
}

test("a run parked on an approval keeps the Bot's lease past ten minutes, and a new turn is told why", async () => {
  const leases = clockedLeases();
  const fake = new FakeHermes([scriptedApprovalRun("p-lease")]);
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    runs: leases.registry,
    leaseRenewMs: 1,
    leaseWaitMs: 120_000,
    sleep: async () => undefined,
  });
  const first = input("apague", "thread-approval", "run-approval");
  first.forwardedProps = { openbotRun: "signed-approval-token" };
  leases.setThread("thread-approval");
  await eventsOf(await bridge.handle(request(first)));
  expect(bridge.pending("thread-approval")?.interruptId).toBe("p-lease");

  // Wait for the renewals that carry the run past its ten-minute lease, with the stream long closed.
  for (
    let attempt = 0;
    attempt < 500 && leases.renewals.length < 12;
    attempt += 1
  )
    await new Promise((resolve) => setTimeout(resolve, 2));
  expect(leases.renewals.length).toBeGreaterThanOrEqual(12);
  expect(leases.renewals.every(Boolean)).toBe(true);
  // Twelve renewals of one minute each: the fake clock is past the first ten-minute lease.
  expect(leases.state().clock).toBeGreaterThanOrEqual(12 * 60_000);
  expect(leases.state().holder).toBe("signed-approval-token");
  expect(leases.waitingFlags).toContain(true);

  // Another turn of the same Bot is refused at once, naming the conversation that waits.
  const next = input("outra coisa", "thread-next", "run-next");
  next.forwardedProps = { openbotRun: "signed-next-token" };
  const refused = await bridge.handle(request(next));
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({
    code: "waiting_for_approval",
    threadId: "thread-approval",
  });

  // The person answers (cancels): the run ends and the lease goes back.
  const cancel = {
    ...input("apague", "thread-approval", "run-cancel"),
    resume: [{ interruptId: "p-lease", status: "cancelled" }],
    forwardedProps: { openbotRun: "signed-approval-token" },
  };
  await eventsOf(await bridge.handle(request(cancel)));
  expect(bridge.pending("thread-approval")).toBeUndefined();
  expect(leases.state().holder).toBeUndefined();
  const renewedBefore = leases.renewals.length;
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(leases.renewals.length).toBe(renewedBefore);
});

test("after a denial, the next message in the same conversation is answered", async () => {
  const fake = new FakeHermes([
    scriptedApprovalRun("p-deny"),
    [{ event: "run.completed", seq: 0, output: "Segunda resposta." }],
  ]);
  const bridge = new HermesBridge(config(), { hermes: fake });
  await eventsOf(
    await bridge.handle(request(input("apague", "thread-deny-next", "run-1"))),
  );
  expect(bridge.pending("thread-deny-next")?.interruptId).toBe("p-deny");
  const denied = {
    ...input("apague", "thread-deny-next", "run-2"),
    resume: [
      {
        interruptId: "p-deny",
        status: "resolved",
        payload: { choice: "deny" },
      },
    ],
  };
  await eventsOf(await bridge.handle(request(denied)));
  expect(bridge.pending("thread-deny-next")).toBeUndefined();

  const next = await bridge.handle(
    request(input("outra coisa", "thread-deny-next", "run-3")),
  );
  expect(next.status).toBe(200);
  const events = await eventsOf(next);
  expect(
    events.some(
      (event) =>
        event.type === "TEXT_MESSAGE_CONTENT" &&
        String((event as { delta?: string }).delta).includes(
          "Segunda resposta",
        ),
    ),
  ).toBe(true);
});

test("after a denial with a journal, the Bot's lease is released and the next message is answered", async () => {
  const leases = clockedLeases();
  const fake = new FakeHermes([
    scriptedApprovalRun("p-lease-deny"),
    [{ event: "run.completed", seq: 0, output: "Segunda resposta com lease." }],
  ]);
  const bridge = new HermesBridge(config(), {
    hermes: fake,
    runs: leases.registry,
    leaseRenewMs: 1_000_000,
    leaseWaitMs: 0,
    sleep: async () => undefined,
  });
  const first = input("apague", "thread-lease-deny", "run-1");
  first.forwardedProps = { openbotRun: "signed-deny-1" };
  leases.setThread("thread-lease-deny");
  await eventsOf(await bridge.handle(request(first)));
  expect(leases.state().holder).toBe("signed-deny-1");
  const denied = {
    ...input("apague", "thread-lease-deny", "run-2"),
    resume: [
      {
        interruptId: "p-lease-deny",
        status: "resolved",
        payload: { choice: "deny" },
      },
    ],
    forwardedProps: { openbotRun: "signed-deny-1" },
  };
  await eventsOf(await bridge.handle(request(denied)));
  expect(leases.state().holder).toBeUndefined();
  const next = {
    ...input("outra coisa", "thread-lease-deny", "run-3"),
    forwardedProps: { openbotRun: "signed-deny-2" },
  };
  const response = await bridge.handle(request(next));
  expect(response.status).toBe(200);
  const events = await eventsOf(response);
  expect(JSON.stringify(events)).toContain("Segunda resposta com lease");
});
