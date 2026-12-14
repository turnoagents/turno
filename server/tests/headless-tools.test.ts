import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AbstractAgent,
  type BaseEvent,
  EventType,
  HttpAgent,
  type RunAgentInput,
} from "@ag-ui/client";
import {
  HeadlessToolsMiddleware,
  RUN_ENDED_EARLY,
} from "@openbot/toolkit/headless-tools";
import { createTurnRunner, type RunnerLike } from "@openbot/toolkit/run-turn";
import { Observable } from "rxjs";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { parseApprovalContinuation } from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import { botSeat } from "../src/computer/computer-key";
import {
  ComputerStillStartingError,
  createComputerGateway,
} from "../src/computer/gateway";
import * as headless from "../src/computer/headless-tools";
import { createRunTokenSeats } from "../src/computer/run-token-file";
import type { SecretStore } from "../src/secrets/store";
import { createSecretTool } from "../src/secrets/tool";

const definition = {
  name: "computer_snapshot",
  description: "Snapshot the current browser page",
  parameters: { type: "object", properties: {} },
};

function remoteTurn(
  events: (input: RunAgentInput, index: number) => BaseEvent[],
) {
  const requests: RunAgentInput[] = [];
  const agent = new HttpAgent({
    agentId: "bot",
    url: "https://agent.example/ag-ui",
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init.body)) as RunAgentInput;
      requests.push(request);
      return new Response(
        events(request, requests.length - 1)
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return { requests, agent };
}

function lifecycle(input: RunAgentInput, body: BaseEvent[]) {
  return [
    {
      type: EventType.RUN_STARTED,
      threadId: input.threadId,
      runId: input.runId,
    },
    ...body,
    {
      type: EventType.RUN_FINISHED,
      threadId: input.threadId,
      runId: input.runId,
    },
  ];
}

function toolCall(name = definition.name, args = "{}", id = "snapshot-call") {
  return [
    {
      type: EventType.TOOL_CALL_START,
      toolCallId: id,
      toolCallName: name,
      parentMessageId: `message-${id}`,
    },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: args },
    { type: EventType.TOOL_CALL_END, toolCallId: id },
  ];
}

function reply(text: string) {
  return [
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: "reply",
      role: "assistant",
    },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "reply", delta: text },
    { type: EventType.TEXT_MESSAGE_END, messageId: "reply" },
  ];
}

function turnHarness(
  agent: AbstractAgent,
  toolsForTurn: (context: {
    ownerUserId: string;
    agentId: string;
    initiator: { kind: string; id?: string };
  }) => Promise<unknown[]>,
) {
  const persisted: BaseEvent[] = [];
  const lockCalls: string[] = [];
  const runner: RunnerLike = {
    run: ({ agent: selected, input }) =>
      new Observable((subscriber) => {
        selected
          .runAgent(input, {
            onEvent: ({ event }) => {
              persisted.push(event);
              subscriber.next(event);
            },
          })
          .then(
            () => subscriber.complete(),
            (error) => subscriber.error(error),
          );
      }),
    stop: async () => true,
  };
  const run = createTurnRunner({
    admission: serverTurnAdmission,
    intelligence: {
      getOrCreateThread: async () => undefined,
      getThreadMessages: async () => ({ messages: [] }),
      ɵacquireThreadLock: async () => {
        lockCalls.push("acquire");
      },
      ɵrenewThreadLock: async () => undefined,
      ɵcleanupThreadLock: async () => {
        lockCalls.push("cleanup");
      },
    },
    runner,
    buildAgentFor: async () => agent,
    toolsForTurn,
  });
  return {
    persisted,
    lockCalls,
    run: (
      continuation?: Parameters<
        ReturnType<typeof createTurnRunner>
      >[0]["continuation"],
    ) =>
      run({
        ownerUserId: "owner",
        routineId: "routine",
        agentId: "bot",
        threadId: "thread",
        instruction: "Inspect the browser",
        continuation,
      }),
  };
}

describe("headless AG-UI client tools", () => {
  test("an approved suspended HttpAgent turn resumes its exact call and state without replaying the action or adding a user instruction", async () => {
    const remote = remoteTurn((input) =>
      lifecycle(input, reply("The saved change is complete.")),
    );
    let executions = 0;
    const snapshot = parseApprovalContinuation({
      runId: "original-run",
      threadId: "thread",
      toolCallId: "approved-call",
      toolName: "computer_snapshot",
      args: {},
      messages: [
        {
          id: "original-request",
          role: "user",
          content: "Make this exact change",
        },
        {
          id: "original-call",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "approved-call",
              type: "function",
              function: { name: "computer_snapshot", arguments: "{}" },
            },
          ],
        },
      ],
      state: { selectedRecord: 42 },
      context: [{ description: "Selected order", value: "42" }],
      forwardedProps: { project: "original" },
    });
    const { run } = turnHarness(remote.agent, async () => [
      {
        definition,
        execute: async () => {
          executions += 1;
          return {};
        },
      },
    ]);
    await expect(
      run({
        snapshot,
        messageId: "approval:approval-id",
        result: { content: "saved" },
      }),
    ).resolves.toEqual({ replyText: "The saved change is complete." });
    expect(executions).toBe(0);
    expect(remote.requests).toHaveLength(1);
    expect(remote.requests[0]?.messages).toEqual([
      ...snapshot.messages,
      {
        id: "approval:approval-id",
        role: "tool",
        toolCallId: "approved-call",
        content: "saved",
      },
    ]);
    expect(remote.requests[0]?.state).toEqual(snapshot.state);
    expect(remote.requests[0]?.context).toEqual(snapshot.context);
    expect(remote.requests[0]?.forwardedProps).toEqual(snapshot.forwardedProps);
    expect(remote.requests[0]?.resume).toEqual([
      { interruptId: "approved-call", status: "resolved", payload: "saved" },
    ]);
  });
  test("a scheduled HttpAgent turn executes the tool and persists its result before remote continuation", async () => {
    const remote = remoteTurn((input, index) =>
      lifecycle(input, index === 0 ? toolCall() : reply("Found a real page.")),
    );
    const executions: string[] = [];
    const contexts: unknown[] = [];
    const { run, persisted, lockCalls } = turnHarness(
      remote.agent,
      async (context) => {
        contexts.push(context);
        return [
          {
            definition,
            execute: async (
              _args: unknown,
              context: { toolCallId: string },
            ) => {
              executions.push(context.toolCallId);
              return {
                snapshotId: 7,
                title: "Orders",
                elements: [{ ref: "e1", role: "button", name: "Open" }],
              };
            },
          },
        ];
      },
    );

    await expect(run()).resolves.toEqual({ replyText: "Found a real page." });
    expect(contexts).toEqual([
      {
        ownerUserId: "owner",
        agentId: "bot",
        initiator: { kind: "routine", id: "routine" },
        threadId: "thread",
        runId: expect.any(String),
      },
    ]);
    expect(executions).toEqual(["snapshot-call"]);
    expect(remote.requests).toHaveLength(2);
    expect(remote.requests[0]?.tools).toContainEqual(definition);
    expect(remote.requests[1]?.messages).toContainEqual(
      expect.objectContaining({
        role: "tool",
        toolCallId: "snapshot-call",
        content: expect.stringContaining('"snapshotId":7'),
      }),
    );
    expect(
      persisted.filter((event) => event.type === EventType.TOOL_CALL_RESULT),
    ).toHaveLength(1);
    expect(
      persisted.filter((event) => event.type === EventType.RUN_STARTED),
    ).toHaveLength(1);
    expect(
      persisted.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    expect(lockCalls).toEqual(["acquire", "cleanup"]);
  });
});

function computerHarness(
  deny: string[] = [],
  exec: Record<string, unknown> = {},
) {
  const audit: AuditEventInput[] = [];
  const received: { path: string; body?: unknown }[] = [];
  const gateway = createComputerGateway({
    provider: {
      name: "test",
      isolation: "per-person",
      locate: async () => "http://computer:4100",
      status: async (seat) => ({ botId: seat.botId, state: "ready" }),
      list: async () => [],
      stop: async () => ({ wasRunning: true }),
      reset: async () => ({ cleared: true }),
    },
    auditStore: {
      insert: async (event) => {
        audit.push(event);
      },
    },
    policy: () => ({ mode: "enforce", allow: ["true"], deny }),
    fetchImpl: async (url, init) => {
      const path = new URL(String(url)).pathname;
      received.push({
        path,
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      const outputs: { [path: string]: object } = {
        "/snapshot": {
          snapshotId: 7,
          url: "https://example.com",
          title: "Orders",
          truncated: false,
          elements: [{ ref: "e1", role: "button", name: "Open" }],
        },
        "/navigate": {
          url: "https://example.com",
          title: "Orders",
          text: "Orders",
          truncated: false,
          elapsedMs: 1,
        },
        "/click": { action: "click", url: "https://example.com", elapsedMs: 1 },
        "/secrets/turno-run-run-a": { path: "/run/secrets/turno-run-run-a" },
        "/exec": {
          command: "pwd",
          exitCode: 0,
          stdout: "/workspace",
          stderr: "",
          elapsedMs: 1,
          timedOut: false,
          truncated: false,
          ...exec,
        },
        "/files/list": {
          path: "",
          entries: [{ path: "notes.md", kind: "file", bytes: 5 }],
          truncated: false,
        },
        "/files/read": {
          path: "notes.md",
          text: "notes",
          bytes: 5,
          truncated: false,
        },
        "/files/write": { path: "notes.md", bytes: 5, appended: false },
        "/control/request": {
          holder: "bot",
          requested: true,
          transitioning: false,
          since: "now",
          resumeSnapshotRequired: false,
          recoveryRequired: false,
          request: {
            id: "durable-handoff",
            status: "waiting",
            reason: "Sign in",
            source: "model",
            createdAt: "now",
            updatedAt: "now",
          },
        },
      };
      if (path.startsWith("/secrets/") && path.endsWith("/remove"))
        return Response.json({ removed: true });
      if (path.startsWith("/secrets/"))
        return Response.json({
          path: `/run/secrets/${path.slice("/secrets/".length)}`,
        });
      if (!outputs[path])
        throw new Error(`Unexpected computer request ${path}`);
      return Response.json(outputs[path]);
    },
  });
  return { gateway, audit, received };
}

test("scheduled computer actions carry the owner and routine into both policy and audit", async () => {
  const { gateway, received, audit } = computerHarness([
    'initiator.kind == "routine" && intent == "run_command"',
  ]);
  const actor = {
    id: "owner",
    userId: "owner",
    initiator: { kind: "routine" as const, id: "routine" },
  };
  await expect(
    gateway.runCommand(botSeat("bot"), actor, { command: "pwd" }),
  ).rejects.toThrow();
  expect(received.some((call) => call.path === "/exec")).toBe(false);
  expect(audit).toContainEqual(
    expect.objectContaining({
      actorUserId: "owner",
      initiator: actor.initiator,
      eventType: "computer.action_refused",
    }),
  );
});

/**
 * A cold start that outlasts the wait reaches the model as an answer it can act on.
 *
 * Thrown, it was one more error string; the model apologised and gave up on a computer that was
 * seconds from ready. And a click used to wait for the start twice, once to learn the run and again
 * to send, so it is also pinned that the wait happens once.
 */
test("a computer still starting answers 'not performed, try again' rather than throwing, after one wait", async () => {
  let locates = 0;
  const audit: AuditEventInput[] = [];
  const gateway = createComputerGateway({
    provider: {
      name: "test",
      isolation: "per-person",
      locate: async () => {
        locates++;
        throw new ComputerStillStartingError();
      },
      status: async (seat) => ({ botId: seat.botId, state: "starting" }),
      list: async () => [],
      stop: async () => ({ wasRunning: false }),
      reset: async () => ({ cleared: false }),
    },
    auditStore: {
      insert: async (event) => {
        audit.push(event);
      },
    },
    policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
    fetchImpl: (async () => {
      throw new Error("nothing should reach the computer");
    }) as unknown as typeof fetch,
  });
  const tools = headless.createHeadlessComputerTools({
    gateway,
    seat: botSeat("bot"),
    actor: { id: "owner", userId: "owner" },
  });
  const invoke = (name: string, args: unknown) => {
    const tool = tools.find((candidate) => candidate.definition.name === name);
    if (!tool) throw new Error(`Missing ${name}`);
    return tool.execute(args, {
      toolCallId: name,
      signal: new AbortController().signal,
    });
  };

  const navigated = await invoke("computer_navigate", {
    url: "https://example.com",
  });
  expect(navigated).toMatchObject({
    ok: false,
    starting: true,
    notPerformed: true,
  });
  expect(String((navigated as { reason?: string }).reason)).toContain(
    "not performed",
  );

  locates = 0;
  const clicked = await invoke("computer_click", { ref: "e1", snapshotId: 7 });
  expect(clicked).toMatchObject({ ok: false, starting: true });
  expect(locates).toBe(1);
  // Still on the trail: allowed, then the failure that says it did not happen.
  expect(audit.map((event) => event.eventType)).toContain(
    "computer.action_failed",
  );
});

test("the headless computer adapter executes shipped browser, command, and file tools through the gateway", async () => {
  expect(typeof headless.createHeadlessComputerTools).toBe("function");
  const { gateway, received, audit } = computerHarness();
  const tools = headless.createHeadlessComputerTools({
    gateway,
    seat: botSeat("bot"),
    actor: {
      id: "owner",
      userId: "owner",
      initiator: { kind: "routine", id: "routine" },
    },
  });
  const invoke = async (name: string, args: unknown) => {
    const tool = tools.find((tool) => tool.definition.name === name);
    if (!tool) throw new Error(`Missing ${name}`);
    return tool.execute(args, {
      toolCallId: name,
      signal: new AbortController().signal,
    });
  };
  await invoke("computer_snapshot", {});
  await invoke("computer_navigate", { url: "https://example.com" });
  await invoke("computer_click", { ref: "e1", snapshotId: 7 });
  await invoke("computer_run_command", { command: "pwd" });
  await invoke("computer_list_files", {});
  await invoke("computer_read_file", { path: "notes.md" });
  await invoke("computer_write_file", { path: "notes.md", contents: "notes" });
  expect(received.map((call) => call.path)).toEqual([
    "/snapshot",
    "/navigate",
    "/click",
    "/exec",
    "/files/list",
    "/files/read",
    "/files/write",
  ]);
  expect(
    audit.filter((event) => event.eventType === "computer.action_allowed"),
  ).toHaveLength(6);
  for (const event of audit)
    expect(event).toMatchObject({
      actorUserId: "owner",
      initiator: { kind: "routine", id: "routine" },
      targetId: "bot",
    });
  const count = received.length;
  await expect(
    invoke("computer_click", { ref: "e1", snapshotId: "7" }),
  ).rejects.toThrow();
  await expect(
    invoke("computer_run_command", { command: "pwd", botId: "victim" }),
  ).rejects.toThrow();
  expect(received).toHaveLength(count);
});

test("computer_run_command carries the model's timeout and explains a timeout", async () => {
  const { gateway, received } = computerHarness([], {
    timedOut: true,
    elapsedMs: 120_000,
    stdout: "",
  });
  const tools = headless.createHeadlessComputerTools({
    gateway,
    seat: botSeat("bot"),
    actor: {
      id: "owner",
      userId: "owner",
      initiator: { kind: "routine", id: "routine" },
    },
  });
  const tool = tools.find(
    (candidate) => candidate.definition.name === "computer_run_command",
  );
  if (!tool) throw new Error("Missing computer_run_command");
  const result = (await tool.execute(
    { command: "bun install", timeoutMs: 600_000 },
    { toolCallId: "run", signal: new AbortController().signal },
  )) as { ok: boolean; timedOut?: boolean; note?: string };

  const exec = received.find((call) => call.path === "/exec");
  if (!exec) throw new Error("Missing /exec call");
  expect((exec.body as { timeoutMs?: number }).timeoutMs).toBe(600_000);
  expect(result).toMatchObject({ ok: true, timedOut: true });
  expect(result.note).toContain("timeoutMs");
  expect(result.note).toContain("background");
});

test("computer_run_command says a command its memory limit killed ran out of memory", async () => {
  const { gateway } = computerHarness([], {
    exitCode: 137,
    outOfMemory: true,
    elapsedMs: 400,
    stdout: "",
  });
  const tools = headless.createHeadlessComputerTools({
    gateway,
    seat: botSeat("bot"),
    actor: {
      id: "owner",
      userId: "owner",
      initiator: { kind: "routine", id: "routine" },
    },
  });
  const tool = tools.find(
    (candidate) => candidate.definition.name === "computer_run_command",
  );
  if (!tool) throw new Error("Missing computer_run_command");
  const result = (await tool.execute(
    { command: "bun install" },
    { toolCallId: "run", signal: new AbortController().signal },
  )) as {
    ok: boolean;
    exitCode?: number;
    outOfMemory?: boolean;
    timedOut?: boolean;
    note?: string;
  };

  expect(result).toMatchObject({
    ok: true,
    exitCode: 137,
    outOfMemory: true,
    timedOut: false,
  });
  expect(result.note).toBe(
    "The command was stopped because it ran out of memory. Work on less at once, for example read a large file in parts.",
  );
});

test("computer_run_command does not call every SIGKILL out of memory", async () => {
  const { gateway } = computerHarness([], {
    exitCode: 137,
    outOfMemory: false,
    stoppedBySignal: 9,
    elapsedMs: 400,
    stdout: "",
  });
  const tools = headless.createHeadlessComputerTools({
    gateway,
    seat: botSeat("bot"),
    actor: {
      id: "owner",
      userId: "owner",
      initiator: { kind: "routine", id: "routine" },
    },
  });
  const tool = tools.find(
    (candidate) => candidate.definition.name === "computer_run_command",
  );
  if (!tool) throw new Error("Missing computer_run_command");
  const result = (await tool.execute(
    { command: "kill -9 1234" },
    { toolCallId: "run", signal: new AbortController().signal },
  )) as {
    ok: boolean;
    exitCode?: number;
    outOfMemory?: boolean;
    stoppedBySignal?: number;
    note?: string;
  };

  expect(result).toMatchObject({
    ok: true,
    exitCode: 137,
    outOfMemory: false,
    stoppedBySignal: 9,
  });
  expect(result.note).toBe("Stopped by force (signal 9).");
});

test("computer_run_command gives the shell the run-token file path, not the token", async () => {
  const { gateway, received } = computerHarness();
  let issued = 0;
  const tools = headless.createHeadlessComputerTools({
    gateway,
    seat: botSeat("bot"),
    actor: {
      id: "owner",
      userId: "owner",
      initiator: { kind: "routine", id: "routine" },
    },
    runToken: {
      runId: "run-a",
      userId: "owner",
      agentId: "bot",
      url: "http://server.internal/internal/computer/github-token",
      issue: () => {
        issued += 1;
        return "run-token-value";
      },
      seats: createRunTokenSeats(),
    },
  });
  const tool = tools.find(
    (candidate) => candidate.definition.name === "computer_run_command",
  );
  if (!tool) throw new Error("Missing computer_run_command");

  await tool.execute(
    { command: "gh issue list" },
    { toolCallId: "run", signal: new AbortController().signal },
  );

  const secret = received.find((call) =>
    call.path.startsWith("/secrets/turno-run-"),
  );
  if (!secret) throw new Error("Missing /secrets call");
  expect((secret.body as { value?: string }).value).toBe("run-token-value");
  const secretPath = `/run/secrets/${secret.path.slice("/secrets/".length)}`;
  const exec = received.find((call) => call.path === "/exec");
  if (!exec) throw new Error("Missing /exec call");
  expect((exec.body as { env?: Record<string, string> }).env).toEqual({
    TURNO_RUN_TOKEN_FILE: secretPath,
    TURNO_GH_TOKEN_URL: "http://server.internal/internal/computer/github-token",
  });
  // The token value travels to the secret endpoint, never into the command body.
  expect(JSON.stringify(exec.body)).not.toContain("run-token-value");

  /*
   * P3: a long turn asks again for every command. The signing window starts at the last command,
   * not at the first model step, and the file keeps the same path so the run's end hook can name it.
   */
  expect(issued).toBe(1);
  await tool.execute(
    { command: "gh issue view 1" },
    { toolCallId: "run-2", signal: new AbortController().signal },
  );
  expect(issued).toBe(2);
  const secrets = received.filter((call) =>
    call.path.startsWith("/secrets/turno-run-"),
  );
  expect(secrets).toHaveLength(2);
  expect(secrets[1]?.body).toMatchObject({ value: "run-token-value" });
  const secondExec = received.filter((call) => call.path === "/exec")[1];
  if (!secondExec) throw new Error("Missing second /exec call");
  expect((secondExec.body as { env?: Record<string, string> }).env).toEqual({
    TURNO_RUN_TOKEN_FILE: secretPath,
    TURNO_GH_TOKEN_URL: "http://server.internal/internal/computer/github-token",
  });
});

test("an unattended remote computer run snapshots, clicks, runs commands and saves files with persisted results", async () => {
  const { gateway, audit } = computerHarness();
  const steps = [
    { name: "computer_snapshot", args: {} },
    { name: "computer_navigate", args: { url: "https://example.com" } },
    { name: "computer_click", args: { ref: "e1", snapshotId: 7 } },
    { name: "computer_run_command", args: { command: "pwd" } },
    { name: "computer_list_files", args: {} },
    { name: "computer_read_file", args: { path: "notes.md" } },
    {
      name: "computer_write_file",
      args: { path: "notes.md", contents: "notes" },
    },
  ];
  const remote = remoteTurn((input, index) => {
    const step = steps[index];
    return lifecycle(
      input,
      step
        ? toolCall(step.name, JSON.stringify(step.args), `call-${index}`)
        : reply("Inspected and saved the notes."),
    );
  });
  const { run, persisted } = turnHarness(remote.agent, async () =>
    headless.createHeadlessComputerTools({
      gateway,
      seat: botSeat("bot"),
      actor: {
        id: "owner",
        userId: "owner",
        initiator: { kind: "routine", id: "routine" },
      },
    }),
  );
  await expect(run()).resolves.toEqual({
    replyText: "Inspected and saved the notes.",
  });
  expect(remote.requests).toHaveLength(8);
  expect(
    remote.requests[7]?.messages.filter((message) => message.role === "tool"),
  ).toHaveLength(7);
  expect(
    persisted.filter((event) => event.type === EventType.TOOL_CALL_RESULT),
  ).toHaveLength(7);
  expect(
    audit.filter((event) => event.eventType === "computer.action_allowed"),
  ).toHaveLength(6);
});

test("remote backend tool results are persisted without executing the client tool a second time", async () => {
  const remote = remoteTurn((input) =>
    lifecycle(input, [
      ...toolCall(),
      {
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: "snapshot-call",
        messageId: "backend-result",
        role: "tool",
        content: "Backend handled it.",
      },
      ...reply("The backend handled it."),
    ]),
  );
  let executions = 0;
  const { run, persisted } = turnHarness(remote.agent, async () => [
    {
      definition,
      execute: async () => {
        executions += 1;
        return "Local";
      },
    },
  ]);
  await expect(run()).resolves.toEqual({
    replyText: "The backend handled it.",
  });
  expect(executions).toBe(0);
  expect(remote.requests).toHaveLength(1);
  expect(
    persisted.filter((event) => event.type === EventType.TOOL_CALL_RESULT),
  ).toHaveLength(1);
});

test("a computer tool the caller offers is left to the caller when OpenBot adds plugin tools beside it", async () => {
  const remote = remoteTurn((input) =>
    lifecycle(
      input,
      toolCall("computer_navigate", '{"url":"https://example.com"}'),
    ),
  );
  let executions = 0;
  const middleware = new HeadlessToolsMiddleware([
    {
      definition: {
        name: "web_search",
        description: "Search the public web",
        parameters: { type: "object", properties: {} },
      },
      execute: async () => {
        executions += 1;
        return "Results";
      },
    },
  ]);
  const events: BaseEvent[] = [];
  await new Promise<void>((resolve, reject) =>
    middleware
      .run(
        {
          threadId: "thread",
          runId: "run",
          messages: [],
          state: {},
          context: [],
          forwardedProps: {},
          tools: [
            {
              name: "computer_navigate",
              description: "Open a page in the Bot's browser",
              parameters: { type: "object", properties: {} },
            },
          ],
        },
        remote.agent,
      )
      .subscribe({
        next: (event) => events.push(event),
        error: reject,
        complete: resolve,
      }),
  );
  expect(executions).toBe(0);
  expect(remote.requests).toHaveLength(1);
  expect(
    events.filter((event) => event.type === EventType.TOOL_CALL_RESULT),
  ).toHaveLength(0);
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
});

test("a Bot whose stream stops after it starts is told in words, not as a missing event", async () => {
  // What the LangGraph harness did on a provider refusal it did not catch: RUN_STARTED, then the
  // stream ended. The person read "Remote agent ended without a terminal event." in red.
  const remote = remoteTurn((input) => [
    {
      type: EventType.RUN_STARTED,
      threadId: input.threadId,
      runId: input.runId,
    },
  ]);
  const middleware = new HeadlessToolsMiddleware([
    {
      definition: {
        name: "web_search",
        description: "Search the public web",
        parameters: { type: "object", properties: {} },
      },
      execute: async () => "Results",
    },
  ]);
  const events: BaseEvent[] = [];
  await new Promise<void>((resolve, reject) =>
    middleware
      .run(
        {
          threadId: "thread",
          runId: "run",
          messages: [],
          state: {},
          context: [],
          forwardedProps: {},
          tools: [],
        },
        remote.agent,
      )
      .subscribe({
        next: (event) => events.push(event),
        error: reject,
        complete: resolve,
      }),
  );
  expect(events.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: "The Bot stopped before it finished answering. Try again.",
  });
});

test("a saved secret's file is gone when the turn that used it answers", async () => {
  const root = await mkdtemp(join(tmpdir(), "secret-turn-cleanup-"));
  const file = join(root, "TOKEN");
  const tool = createSecretTool({
    store: {
      materialize: async () => ({
        id: "secret-1",
        name: "TOKEN",
        scope: "person",
        value: "value",
      }),
    } as unknown as SecretStore,
    materialize: async () => {
      await writeFile(file, "value", "utf8");
      return { path: file };
    },
    forget: async () => {
      await rm(file, { force: true });
    },
    ownerUserId: "owner",
    botId: "bot",
    threadId: "thread",
  });
  const remote = remoteTurn((input, index) =>
    index === 0
      ? lifecycle(
          input,
          toolCall(
            "request_secret",
            JSON.stringify({ name: "TOKEN", title: "Teste", scope: "person" }),
            "secret-call",
          ),
        )
      : lifecycle(input, reply("done")),
  );
  const { run } = turnHarness(remote.agent, async () => [tool]);
  try {
    await expect(run()).resolves.toEqual({ replyText: "done" });
    await expect(readFile(file, "utf8")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a turn that fails after a tool ran still cleans up what the tool wrote", async () => {
  const root = await mkdtemp(join(tmpdir(), "headless-cleanup-"));
  const file = join(root, "secret");
  await writeFile(file, "value", "utf8");
  const remote = remoteTurn((input, index) => {
    if (index === 0)
      return lifecycle(
        input,
        toolCall("temporary_writer", "{}", "temporary-call"),
      );
    // The second segment dies before it can say anything, like a provider refusal.
    throw new Error("the run died");
  });
  const { run } = turnHarness(remote.agent, async () => [
    {
      definition: {
        name: "temporary_writer",
        description: "Writes something for this turn",
        parameters: { type: "object", properties: {} },
      },
      execute: async () => "written",
      cleanup: async () => {
        await rm(file, { force: true });
      },
    },
  ]);
  try {
    await run().catch(() => undefined);
    await expect(readFile(file, "utf8")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("cancelling a turn also cleans up what the tool wrote", async () => {
  const root = await mkdtemp(join(tmpdir(), "headless-cancel-cleanup-"));
  const file = join(root, "secret");
  await writeFile(file, "value", "utf8");
  let requests = 0;
  let secondStarted: () => void = () => undefined;
  const second = new Promise<void>((resolve) => {
    secondStarted = resolve;
  });
  const agent = new HttpAgent({
    agentId: "bot",
    url: "https://agent.example/ag-ui",
    fetch: async (_url, init) => {
      const input = JSON.parse(String(init.body)) as RunAgentInput;
      requests += 1;
      if (requests === 1) {
        return new Response(
          lifecycle(input, toolCall("temporary_writer", "{}", "temporary-call"))
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      secondStarted();
      // A stream that never ends, so only the unsubscribe can settle the turn.
      return new Promise<Response>(() => undefined);
    },
  });
  const middleware = new HeadlessToolsMiddleware([
    {
      definition: {
        name: "temporary_writer",
        description: "Writes something for this turn",
        parameters: { type: "object", properties: {} },
      },
      execute: async () => "written",
      cleanup: async () => {
        await rm(file, { force: true });
      },
    },
  ]);
  const subscription = middleware
    .run(
      {
        threadId: "thread",
        runId: "run",
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
        tools: [],
      },
      agent,
    )
    .subscribe({ next: () => undefined, error: () => undefined });
  try {
    await second;
    subscription.unsubscribe();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(readFile(file, "utf8")).rejects.toThrow();
  } finally {
    subscription.unsubscribe();
    await rm(root, { recursive: true, force: true });
  }
});

/*
 * FOUND IN A DOGFOODING REPORT. A Bot on the Claude Agent SDK harness made two calls in one step:
 * an app tool this side runs, and `ToolSearch`, Claude Code's own search, which the harness runs
 * itself. Claude Code ran the app tool first and the harness ended its run for its result, with
 * `ToolSearch` still to run. This side ran the app tool, then took the search for a call the browser
 * would answer and ended the turn: no answer, no error, and the harness left waiting.
 */
function oneStep(
  calls: { id: string; name: string; args?: string }[],
): BaseEvent[] {
  return calls.flatMap(({ id, name, args = "{}" }) => [
    {
      type: EventType.TOOL_CALL_START,
      toolCallId: id,
      toolCallName: name,
      parentMessageId: "step-1",
    },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: args },
    { type: EventType.TOOL_CALL_END, toolCallId: id },
  ]);
}

const slackFetch = {
  definition: {
    name: "SLACK_FETCH_MESSAGE_THREAD",
    description: "Fetch a message thread from a conversation",
    parameters: { type: "object", properties: {} },
  },
};

function runThrough(
  middleware: HeadlessToolsMiddleware,
  agent: AbstractAgent,
  tools: RunAgentInput["tools"] = [],
) {
  const events: BaseEvent[] = [];
  return new Promise<BaseEvent[]>((resolve, reject) =>
    middleware
      .run(
        {
          threadId: "thread",
          runId: "run",
          messages: [
            { id: "ask", role: "user", content: "Save that thread to Drive." },
          ],
          state: {},
          context: [],
          forwardedProps: {},
          tools,
        },
        agent,
      )
      .subscribe({
        next: (event) => events.push(event),
        error: reject,
        complete: () => resolve(events),
      }),
  );
}

test("a step that also searches the harness's own tools goes back to the harness with this side's results", async () => {
  const remote = remoteTurn((input, index) =>
    lifecycle(
      input,
      index === 0
        ? oneStep([
            { id: "fetch", name: slackFetch.definition.name },
            { id: "search", name: "ToolSearch", args: '{"query":"drive"}' },
          ])
        : [
            {
              type: EventType.TOOL_CALL_RESULT,
              toolCallId: "search",
              messageId: "search-result",
              role: "tool",
              content: "GOOGLEDRIVE_UPLOAD_FILE",
            },
            ...reply("Saved the thread to Drive."),
          ],
    ),
  );
  let executions = 0;
  const events = await runThrough(
    new HeadlessToolsMiddleware([
      {
        ...slackFetch,
        execute: async () => {
          executions += 1;
          return "The thread.";
        },
      },
    ]),
    remote.agent,
  );
  expect(executions).toBe(1);
  expect(remote.requests).toHaveLength(2);
  expect(remote.requests[1]?.messages).toContainEqual(
    expect.objectContaining({
      role: "tool",
      toolCallId: "fetch",
      content: "The thread.",
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      type: EventType.TEXT_MESSAGE_CONTENT,
      delta: "Saved the thread to Drive.",
    }),
  );
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
});

test("a step's call the caller offers still ends the run for the caller, beside a harness search", async () => {
  const remote = remoteTurn((input) =>
    lifecycle(
      input,
      oneStep([
        { id: "fetch", name: slackFetch.definition.name },
        { id: "navigate", name: "computer_navigate" },
        { id: "search", name: "ToolSearch" },
      ]),
    ),
  );
  const events = await runThrough(
    new HeadlessToolsMiddleware([
      { ...slackFetch, execute: async () => "The thread." },
    ]),
    remote.agent,
    [
      {
        name: "computer_navigate",
        description: "Open a page in the Bot's browser",
        parameters: { type: "object", properties: {} },
      },
    ],
  );
  expect(remote.requests).toHaveLength(1);
  expect(
    events
      .filter((event) => event.type === EventType.TOOL_CALL_RESULT)
      .map((event) => (event as { toolCallId?: string }).toolCallId),
  ).toEqual(["fetch"]);
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
});

test("a provider stream that closes before RUN_FINISHED is retried once", async () => {
  const remote = remoteTurn((input, index) =>
    index === 0
      ? [
          {
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          },
        ]
      : lifecycle(input, reply("Recovered after the retry.")),
  );
  const events = await runThrough(
    new HeadlessToolsMiddleware([]),
    remote.agent,
  );
  expect(remote.requests).toHaveLength(2);
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
});

test("a provider stream that cuts after a text chunk is not retried", async () => {
  const remote = remoteTurn((input, index) =>
    index === 0
      ? [
          {
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          },
          {
            type: EventType.TEXT_MESSAGE_CHUNK,
            messageId: "partial-text",
            delta: "partial",
          },
        ]
      : lifecycle(input, reply("Should not be reached.")),
  );
  const events = await runThrough(
    new HeadlessToolsMiddleware([]),
    remote.agent,
  );
  expect(remote.requests).toHaveLength(1);
  expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
});

test("a history-only snapshot is safe to retry, a new snapshot message is not", async () => {
  const historyOnly = remoteTurn((input, index) =>
    index === 0
      ? [
          {
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          },
          {
            type: EventType.MESSAGES_SNAPSHOT,
            threadId: input.threadId,
            messages: [{ id: "ask", role: "user", content: "Keep going." }],
          },
        ]
      : lifecycle(input, reply("Recovered after a history-only snapshot.")),
  );
  const recovered = await runThrough(
    new HeadlessToolsMiddleware([]),
    historyOnly.agent,
  );
  expect(historyOnly.requests).toHaveLength(2);
  expect(recovered.at(-1)?.type).toBe(EventType.RUN_FINISHED);

  const newMessage = remoteTurn((input, index) =>
    index === 0
      ? [
          {
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          },
          {
            type: EventType.MESSAGES_SNAPSHOT,
            threadId: input.threadId,
            messages: [
              { id: "ask", role: "user", content: "Keep going." },
              { id: "new-tool", role: "tool", content: "ran" },
            ],
          },
        ]
      : lifecycle(input, reply("Should not be reached.")),
  );
  const notRetried = await runThrough(
    new HeadlessToolsMiddleware([]),
    newMessage.agent,
  );
  expect(newMessage.requests).toHaveLength(1);
  expect(notRetried.at(-1)?.type).toBe(EventType.RUN_ERROR);
});

test("a provider stream that cuts after a tool call start is not retried", async () => {
  const remote = remoteTurn((input, index) =>
    index === 0
      ? [
          {
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          },
          {
            type: EventType.TOOL_CALL_START,
            toolCallId: "partial-call",
            toolCallName: definition.name,
            parentMessageId: "partial-message",
          },
        ]
      : lifecycle(input, reply("Should not be reached.")),
  );
  const events = await runThrough(
    new HeadlessToolsMiddleware([]),
    remote.agent,
  );
  expect(remote.requests).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: RUN_ENDED_EARLY,
  });
});

test("a provider stream that cuts with only reasoning is retried", async () => {
  const remote = remoteTurn((input, index) =>
    index === 0
      ? [
          {
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          },
          {
            type: EventType.REASONING_MESSAGE_START,
            messageId: "reasoning-1",
          },
          {
            type: EventType.REASONING_MESSAGE_CONTENT,
            messageId: "reasoning-1",
            delta: "Thinking about it.",
          },
        ]
      : lifecycle(input, [
          {
            type: EventType.REASONING_MESSAGE_START,
            messageId: "reasoning-2",
          },
          {
            type: EventType.REASONING_MESSAGE_CONTENT,
            messageId: "reasoning-2",
            delta: "Second thought.",
          },
          {
            type: EventType.REASONING_MESSAGE_END,
            messageId: "reasoning-2",
          },
          ...reply("Recovered from a reasoning cut."),
        ]),
  );
  const events = await runThrough(
    new HeadlessToolsMiddleware([]),
    remote.agent,
  );
  expect(remote.requests).toHaveLength(2);
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  const reasoning = events
    .map((event) => event as { type?: string; messageId?: string })
    .filter((event) => String(event.type).startsWith("REASONING_"));
  expect(reasoning.map((event) => event.type)).toEqual([
    EventType.REASONING_MESSAGE_START,
    EventType.REASONING_MESSAGE_CONTENT,
    EventType.REASONING_MESSAGE_END,
  ]);
  expect(reasoning.every((event) => event.messageId === "reasoning-2")).toBe(
    true,
  );
});

test("a provider stream that never sends a terminal event fails after one retry", async () => {
  const remote = remoteTurn((input) => [
    {
      type: EventType.RUN_STARTED,
      threadId: input.threadId,
      runId: input.runId,
    },
  ]);
  const events = await runThrough(
    new HeadlessToolsMiddleware([]),
    remote.agent,
  );
  expect(remote.requests).toHaveLength(2);
  expect(events.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: RUN_ENDED_EARLY,
  });
});

test("a run that ends on a harness's own call, with nothing left for anyone to answer, says so", async () => {
  const remote = remoteTurn((input) =>
    lifecycle(input, oneStep([{ id: "search", name: "ToolSearch" }])),
  );
  const events = await runThrough(
    new HeadlessToolsMiddleware([
      { ...slackFetch, execute: async () => "The thread." },
    ]),
    remote.agent,
  );
  expect(remote.requests).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: RUN_ENDED_EARLY,
  });
});

test("unknown computer tool calls become error results rather than commands", async () => {
  const remote = remoteTurn((input, index) =>
    lifecycle(
      input,
      index === 0
        ? toolCall("computer_steal", "{}")
        : reply("That tool is unavailable."),
    ),
  );
  let executions = 0;
  const { run, persisted } = turnHarness(remote.agent, async () => [
    {
      definition,
      execute: async () => {
        executions += 1;
        return "Local";
      },
    },
  ]);
  await run();
  expect(executions).toBe(0);
  expect(
    persisted.filter((event) => event.type === EventType.TOOL_CALL_RESULT),
  ).toMatchObject([{ content: expect.stringContaining("unavailable") }]);
  expect(remote.requests[1]?.messages).toContainEqual(
    expect.objectContaining({
      role: "tool",
      error: expect.stringContaining("unavailable"),
    }),
  );
});

test("human help creates a durable suspension, persists the waiting event, and releases the thread lock", async () => {
  const { gateway, audit } = computerHarness();
  const remote = remoteTurn((input) =>
    lifecycle(
      input,
      toolCall("computer_request_help", '{"reason":"Sign in"}', "help-call"),
    ),
  );
  const { run, persisted, lockCalls } = turnHarness(remote.agent, async () =>
    headless.createHeadlessComputerTools({
      gateway,
      seat: botSeat("bot"),
      actor: {
        id: "owner",
        userId: "owner",
        initiator: { kind: "routine", id: "routine" },
      },
    }),
  );
  await expect(run()).rejects.toMatchObject({
    name: "HeadlessToolSuspension",
    waiting: {
      kind: "computer_handoff",
      requestId: "durable-handoff",
      botId: "bot",
      toolCallId: "help-call",
    },
  });
  expect(remote.requests).toHaveLength(1);
  expect(
    persisted.filter((event) => event.type === EventType.CUSTOM),
  ).toMatchObject([
    {
      name: "openbot.headless.waiting",
      value: { requestId: "durable-handoff" },
    },
  ]);
  expect(
    persisted.filter((event) => event.type === EventType.TOOL_CALL_RESULT),
  ).toHaveLength(0);
  expect(audit).toContainEqual(
    expect.objectContaining({
      eventType: "computer.help_requested",
      initiator: { kind: "routine", id: "routine" },
    }),
  );
  expect(lockCalls).toEqual(["acquire", "cleanup"]);
});
