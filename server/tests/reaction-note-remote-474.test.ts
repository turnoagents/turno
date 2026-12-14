import { afterAll, beforeAll, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/client";
import { HermesBridge } from "../../agent-hermes/src/bridge";
import type { BridgeConfig } from "../../agent-hermes/src/config";
import { FakeHermes } from "../../agent-hermes/tests/fake-hermes";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { loadConfig } from "../src/config";
import {
  mountCopilotRuntime,
  type ReactionNote,
  type ReactionNotes,
  registeredAgentFromRow,
} from "../src/copilot";
import { testEnvironment } from "./support/environment";

/**
 * What a Bot that runs somewhere else is told about reactions, on the real runtime route (#474
 * review v5, points 1, 2 and 3).
 *
 * THE UNIT TESTS DRIVE THE MIDDLEWARE; THIS ONE DRIVES THE PRODUCT'S PATH. The handler
 * `mountCopilotRuntime` returns, the real resolver building a remote Bot, OpenBot's own guarded
 * fetch and the run route's own mark (`openbotAskedRun`), so a person's turn arrives carrying what a
 * person's turn carries. The Intelligence platform underneath is a small fake, REST and the runner's
 * Phoenix channel, as in `copilot-forwarded-headers.test.ts`.
 *
 * TWO BOTS AT THE OTHER END, the two ways the first version was wrong:
 *
 * - THE HERMES BRIDGE, the repository's own `HermesBridge` with the `FakeHermes` its tests use. It
 *   reads one message, the last `user` row, so what the program receives is `fake.creates[0].input`.
 *   The first version put the note on a row of its own: the program never got it, and the run was
 *   recorded as having said it.
 * - A BOT THAT HANDS THE THREAD BACK, the way the Claude Agent SDK and LangGraph end a run, with a
 *   MESSAGES_SNAPSHOT of what they were sent. The first version's row came back as a message of the
 *   conversation, and Intelligence stores that snapshot as the thread.
 */

const TOKEN = "openbot-agent-token-0123456789";
const NOTE = 'Ana reacted 🔥 to "Quanto ficou o relatório de março?"';
const BRACKET = "[Context for this turn, not written by the person]\n";
const SAID = `${BRACKET}Since your last turn, in this conversation:\n${NOTE}`;

/** The person's words without the per-turn current-time block that rides after them (#799). */
const withoutTurnTime = (text: string | undefined): string =>
  (text ?? "").replace(
    // The reaction note uses the same header, so match the time block's own marker.
    /\n\n\[Context for this turn, not written by the person\]\n<current_time>[\s\S]*$/,
    "",
  );

/** What the program behind the Hermes bridge was handed, one entry per run it created. */
const hermes = new FakeHermes([
  [
    { event: "message.delta", seq: 0, delta: "Também gostei." },
    { event: "run.completed", seq: 1, output: "Também gostei." },
  ],
  [
    { event: "message.delta", seq: 0, delta: "De nada." },
    { event: "run.completed", seq: 1, output: "De nada." },
  ],
]);
/** What the Bot that hands the thread back received, one entry per run. */
const handedBack: RunAgentInput[] = [];
/** AG-UI events the runner delivered to the platform: what the thread store keeps. */
const delivered: Record<string, unknown>[] = [];
const unanswered: string[] = [];

/** What the store owes, and what the runs recorded said. Each reaction is owed until a run says it. */
const marked: { note: ReactionNote; runId: string }[] = [];
let reads = 0;
const reactions: ReactionNotes = {
  read: async () => {
    reads += 1;
    return marked.length > 0
      ? null
      : {
          note: `Since your last turn, in this conversation:\n${NOTE}`,
          keys: ["k1"],
        };
  },
  mark: async (note, runId) => {
    marked.push({ note, runId });
  },
};

let bridge: ReturnType<typeof Bun.serve>;
let echo: ReturnType<typeof Bun.serve>;
let platform: ReturnType<typeof Bun.serve>;

function bridgeConfig(): BridgeConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    agentToken: TOKEN,
    hermesBaseUrl: "http://127.0.0.1:1",
    // Never read: `FakeHermes` stands in for the program, so there is no key to send.
    hermesApiKey: "x".repeat(24),
    // The bridge's own default: the number the 6,000-character rule is there to stay under.
    maxInputChars: 8_000,
    maxOutputChars: 12_000,
    maxConcurrent: 2,
    runTimeoutMs: 5_000,
    pendingTtlMs: 60_000,
    maxBodyBytes: 1_000_000,
  };
}

beforeAll(() => {
  const program = new HermesBridge(bridgeConfig(), { hermes });
  bridge = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => program.handle(request),
  });

  echo = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      handedBack.push(input);
      const run = { threadId: input.threadId, runId: input.runId };
      const events = [
        { type: "RUN_STARTED", ...run },
        // The thread as it was sent, with the answer added: what ag-ui-langgraph does on every run.
        {
          type: "MESSAGES_SNAPSHOT",
          messages: [
            ...input.messages,
            { id: "echo-answer", role: "assistant", content: "Também gostei." },
          ],
        },
        { type: "RUN_FINISHED", ...run },
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });

  type Frame = [
    string | null,
    string | null,
    string,
    string,
    Record<string, unknown>,
  ];
  platform = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/runner/websocket") {
        return server.upgrade(request, {
          data: undefined,
          headers: { "Sec-WebSocket-Protocol": "phoenix" },
        })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      }
      const [, api, threads, threadId, rest] = url.pathname.split("/");
      if (api === "api" && threads === "threads" && threadId) {
        if (rest === undefined && request.method === "GET")
          return Response.json({
            thread: { id: threadId, name: "Reactions" },
          });
        if (rest === "messages" && request.method === "GET")
          return Response.json({ messages: [] });
        if (rest === "lock" && request.method === "POST") {
          const body = (await request.json()) as { runId: string };
          return Response.json({
            threadId,
            runId: body.runId,
            joinToken: "join-token",
            ttlSeconds: 20,
          });
        }
        if (rest === "lock" && request.method === "PATCH")
          return Response.json({ ttlSeconds: 20 });
        if (rest === "lock" && request.method === "DELETE")
          return new Response(null, { status: 204 });
      }
      unanswered.push(`${request.method} ${url.pathname}`);
      return Response.json({ error: "not found" }, { status: 404 });
    },
    websocket: {
      message(socket, message) {
        const [joinRef, ref, topic, event, payload] = JSON.parse(
          String(message),
        ) as Frame;
        if (event === "event") delivered.push(payload);
        if (event === "events")
          delivered.push(...(payload.events as typeof delivered));
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
      },
    },
  });
});

afterAll(() => {
  bridge.stop(true);
  echo.stop(true);
  platform.stop(true);
});

/** A remote Bot as the runtime loader produces it, at an endpoint of this test's own. */
function remoteBot(id: string, port: number) {
  const agent = registeredAgentFromRow({
    id,
    name: id,
    type: "remote_ag_ui",
    configuration: { endpoint: `http://127.0.0.1:${port}/ag-ui` },
    title: "A Bot that runs somewhere else",
    roleDescription: "Answer whoever asks.",
  });
  if (agent?.type !== "remote_ag_ui")
    throw new Error(`${id} did not parse as a remote Bot`);
  // The bridge refuses a caller without its token; this is what the runtime loader attaches.
  agent.headers = { authorization: `Bearer ${TOKEN}` };
  return agent;
}

function mount() {
  const config = loadConfig(
    testEnvironment({
      INTELLIGENCE_API_URL: `http://127.0.0.1:${platform.port}`,
      INTELLIGENCE_GATEWAY_WS_URL: `ws://127.0.0.1:${platform.port}`,
    }),
  );
  const person = { id: "colleague", name: "Colleague" };
  return mountCopilotRuntime(
    config,
    createActorAgentResolver({
      model: { provider: "openai", defaultModel: "unused" },
      loadAgents: async () => [
        remoteBot("hermes", bridge.port as number),
        remoteBot("echo", echo.port as number),
      ],
      resolveModelApiKey: async () => null,
      // The fetch production dials a remote Bot with, allowed onto loopback for these endpoints.
      agentFetch: createAgentFetch({ allowPrivateHosts: true }),
      reactions,
    }),
    async () => person,
    async () => ({ id: person.id, role: "user" }),
  );
}

/** The request a person's browser sends to run a Bot: no mark of its own, the route writes it. */
function turn(bot: string, runId: string, words: string) {
  return new Request(`http://127.0.0.1/api/runtime/agent/${bot}/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId: `thread-${runId}`,
      runId,
      state: {},
      messages: [{ id: `ask-${runId}`, role: "user", content: words }],
      tools: [],
      context: [],
      forwardedProps: {},
    } satisfies RunAgentInput),
  });
}

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline)
      throw new Error(
        `Timed out waiting for ${what}. Unanswered platform calls: ${unanswered.join(", ") || "none"}`,
      );
    await Bun.sleep(10);
  }
}

const finished = (runId: string) =>
  delivered.some(
    (event) => event.runId === runId && event.type === "RUN_FINISHED",
  );

test("the program behind the Hermes bridge receives the note in the person's message, once, and the run is recorded said only then", async () => {
  const runtime = mount();
  const response = await runtime.handler.fetch(
    turn("hermes", "run-hermes-1", "E o de maio?"),
  );
  expect(response.status).toBe(200);
  await until(() => finished("run-hermes-1"), "the Hermes run to finish");
  await until(() => marked.length > 0, "the run to say the reaction");

  // What the program was handed: the note, then the person's own words, in the one message it reads.
  expect(hermes.creates).toHaveLength(1);
  expect(withoutTurnTime(hermes.creates[0]?.input)).toBe(
    `${SAID}\n\nE o de maio?`,
  );
  expect(marked).toHaveLength(1);
  expect(marked[0]?.runId).toBe("run-hermes-1");

  // The next turn is not told again: a reaction said twice is noise.
  const readsBefore = reads;
  await runtime.handler.fetch(turn("hermes", "run-hermes-2", "Obrigado."));
  await until(
    () => finished("run-hermes-2"),
    "the second Hermes run to finish",
  );
  expect(reads).toBeGreaterThan(readsBefore);
  expect(hermes.creates).toHaveLength(2);
  expect(withoutTurnTime(hermes.creates[1]?.input)).toBe("Obrigado.");
  expect(marked).toHaveLength(1);

  // And the conversation the platform keeps holds the person's words and nothing written for the model.
  expect(JSON.stringify(delivered)).not.toContain("Since your last turn");
});

test("a Bot that hands the thread back is told, and the thread it hands back is the conversation as the person wrote it", async () => {
  // Owed again, as a new reaction would be: the first test's was said.
  marked.length = 0;
  delivered.length = 0;
  const runtime = mount();
  const response = await runtime.handler.fetch(
    turn("echo", "run-echo-1", "E agora?"),
  );
  expect(response.status).toBe(200);
  await until(() => finished("run-echo-1"), "the run to finish");
  await until(() => marked.length > 0, "the run to say the reaction");

  // The endpoint was told, in the person's own message, which is the only user message it got.
  const received = handedBack.at(-1);
  const users = received?.messages.filter((message) => message.role === "user");
  expect(
    users?.map((message) => withoutTurnTime(String(message.content))),
  ).toEqual([`${SAID}\n\nE agora?`]);

  // What it handed back is what the runner delivered to the platform, and it is the person's words.
  const snapshots = delivered.filter(
    (event) => event.type === "MESSAGES_SNAPSHOT",
  ) as { messages: { id: string; role: string; content: string }[] }[];
  expect(snapshots.length).toBeGreaterThan(0);
  for (const snapshot of snapshots) {
    const asked = snapshot.messages.filter(
      (message) => message.role === "user",
    );
    expect(asked.map((message) => message.content)).toEqual(["E agora?"]);
  }
  expect(JSON.stringify(delivered)).not.toContain("Since your last turn");
  expect(JSON.stringify(delivered)).not.toContain("Ana reacted");
});

test("a suggestion is a run nobody asked for: the Bot is not told and nothing is recorded said", async () => {
  marked.length = 0;
  const managed = process.env.MANAGED_AGENT_TOKEN;
  process.env.MANAGED_AGENT_TOKEN = "deployment-token";
  try {
    // A harness this deployment runs, the one kind of Bot a suggestion reaches: somebody's own agent
    // is run only for what a person asked it (see `copilot-forwarded-headers.test.ts`).
    const harness = remoteBot("harness", echo.port as number);
    harness.headers = {
      ...harness.headers,
      "x-openbot-agent-token": "deployment-token",
    };
    const config = loadConfig(
      testEnvironment({
        INTELLIGENCE_API_URL: `http://127.0.0.1:${platform.port}`,
        INTELLIGENCE_GATEWAY_WS_URL: `ws://127.0.0.1:${platform.port}`,
      }),
    );
    const person = { id: "colleague", name: "Colleague" };
    const runtime = mountCopilotRuntime(
      config,
      createActorAgentResolver({
        model: { provider: "openai", defaultModel: "unused" },
        loadAgents: async () => [harness],
        resolveModelApiKey: async () => null,
        agentFetch: createAgentFetch({ allowPrivateHosts: true }),
        reactions,
      }),
      async () => person,
      async () => ({ id: person.id, role: "user" }),
    );
    const readsBefore = reads;
    const runsBefore = handedBack.length;
    // The runtime answers `agent/<id>/suggest` by running the Bot on a body the caller wrote, and a
    // caller who claims the run as a person's own has the claim taken off.
    const response = await runtime.handler.fetch(
      new Request("http://127.0.0.1/api/runtime/agent/harness/suggest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          threadId: "thread-suggest",
          runId: "run-suggest",
          state: {},
          messages: [{ id: "ask-suggest", role: "user", content: "Sugira." }],
          tools: [],
          context: [],
          forwardedProps: { openbotAskedRun: true },
        } satisfies RunAgentInput),
      }),
    );
    expect(response.status).toBe(200);
    // It streams back on the response itself, so reading it to the end is the run.
    expect(await response.text()).toContain("RUN_FINISHED");

    // The run did reach the endpoint, so what it was sent is worth reading: no note, no read, no mark.
    expect(handedBack).toHaveLength(runsBefore + 1);
    expect(JSON.stringify(handedBack.at(-1)?.messages)).toContain("Sugira.");
    expect(JSON.stringify(handedBack.at(-1)?.messages)).not.toContain(
      "Since your last turn",
    );
    expect(reads).toBe(readsBefore);
    expect(marked).toEqual([]);
  } finally {
    if (managed === undefined) delete process.env.MANAGED_AGENT_TOKEN;
    else process.env.MANAGED_AGENT_TOKEN = managed;
  }
});
