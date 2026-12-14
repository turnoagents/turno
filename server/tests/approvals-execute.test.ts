import { expect, test } from "bun:test";
import {
  mintRunAssertion,
  readApprovedRunAssertion,
} from "../src/agents/callback-token";
import {
  type ApprovedActionDependencies,
  createApprovedActionExecutor,
} from "../src/approvals/execute";
import { createApprovalService } from "../src/approvals/service";
import { approvalAction } from "../src/approvals/types";

// How index.ts reads a stored run for an approved action.
const APPROVED_RUN_READER = (key: string) => (value: unknown) =>
  readApprovedRunAssertion(value, key);

const PERSON = { kind: "person" as const, id: "" };

function continuation(toolName: string, args: Record<string, unknown>) {
  return {
    runId: "run",
    threadId: "thread",
    toolCallId: "call",
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

function harness(overrides: Partial<ApprovedActionDependencies> = {}) {
  const calls: unknown[] = [];
  const coordination: unknown[] = [];
  const deps = {
    sourceFor: async () => ({ channelId: "channel" }),
    gate: async () => undefined,
    computerTools: async () => [],
    hostTools: () => [],
    callTool: async (input: unknown) => {
      calls.push(input);
      return { text: "sent", isError: false };
    },
    answer: (result: { text: string }) => result.text,
    privateShareToolRef: "openbot/private_share",
    refusalMarker: "REFUSED:",
    personInitiator: PERSON,
    coordinationCall: async (input: unknown) => {
      coordination.push(input);
      return { text: "Handed over to Research Desk.", isError: false };
    },
    credentialActorFor: async () => "owner-of-team-bot",
    ...overrides,
  } as ApprovedActionDependencies;
  return { execute: createApprovedActionExecutor(deps), calls, coordination };
}

test("an approved computer action carries its run id, so the command gets the run token file (#206)", async () => {
  const args = { command: "gh issue list -R turnoagents/turno" };
  const runs: (string | undefined)[] = [];
  const action = approvalAction({
    actorId: "person",
    botId: "general",
    toolRef: "computer_run_command",
    effect: "execute",
    scope: "workspace",
    args,
    target: { command: args.command },
    continuation: continuation("computer_run_command", args),
  });
  const { execute } = harness({
    computerTools: async (_actor, _bot, _initiator, runId) => {
      runs.push(runId);
      return [
        {
          definition: {
            name: "computer_run_command",
            description: "Run a command.",
            parameters: {},
          },
          execute: async () => ({ ok: true, exitCode: 0 }),
        },
      ] as never;
    },
  });
  await expect(execute(action)).resolves.toEqual({
    ok: true,
    exitCode: 0,
  });
  /*
   * The approved action is executed after the person answers, outside the live run. It still has
   * the run id on the action, and the computer needs it to write TURNO_RUN_TOKEN_FILE before `gh`
   * runs; without it the wrapper falls through to an unauthenticated `gh`.
   */
  expect(runs).toEqual(["run"]);
});

test("a blocked shared computer does not stop a host_* approval", async () => {
  const args = { path: "note.txt" };
  const action = approvalAction({
    actorId: "person",
    botId: "general",
    toolRef: "host_read_file",
    effect: "read",
    scope: "folder",
    args,
    target: { path: args.path },
    continuation: continuation("host_read_file", args),
  });
  let computerAsked = false;
  const { execute } = harness({
    computerTools: async () => {
      computerAsked = true;
      throw new Error("shared computer blocked");
    },
    hostTools: () =>
      [
        {
          name: "host_read_file",
          execute: async () => "file contents",
        },
      ] as never,
  });
  await expect(execute(action)).resolves.toBe("file contents");
  expect(computerAsked).toBe(false);
});

test("a blocked shared computer does not stop a connector approval", async () => {
  const args = { to: "person@example.com" };
  const action = approvalAction({
    actorId: "person",
    botId: "general",
    toolRef: "gmail_send_email",
    effect: "execute",
    scope: "gmail",
    args,
    target: { to: args.to },
    continuation: continuation("gmail_send_email", args),
  });
  let computerAsked = false;
  const { execute } = harness({
    computerTools: async () => {
      computerAsked = true;
      throw new Error("shared computer blocked");
    },
  });
  await expect(execute(action)).resolves.toBe("sent");
  expect(computerAsked).toBe(false);
});

test("an approved hand-off is carried out by the coordination tool, not as a connector call", async () => {
  const args = { bot: "research-desk", task: "Define AG-UI" };
  const action = approvalAction({
    actorId: "person",
    botId: "general",
    toolRef: "bot/message_bot",
    effect: "delegate",
    scope: "research-desk",
    args,
    target: { bot: "research-desk" },
    continuation: continuation("message_bot", args),
  });
  const { execute, calls, coordination } = harness();
  await expect(execute(action)).resolves.toBe("Handed over to Research Desk.");
  expect(calls).toHaveLength(0);
  expect(coordination).toEqual([
    {
      name: "message_bot",
      args,
      run: {
        actorId: "person",
        botId: "general",
        runId: "run",
        runOrigin: "owner",
        threadId: "thread",
        depth: 0,
        initiator: PERSON,
      },
    },
  ]);
});

test("an approved vertical action is carried out by its own tool, not as a connector call", async () => {
  const args = { leadId: "L-001", message: "Olá" };
  const action = approvalAction({
    actorId: "person",
    botId: "revenda-followup",
    toolRef: "revenda/register_followup",
    effect: "send",
    scope: "Ana Ribeiro",
    args,
    target: { leadId: "L-001" },
    continuation: continuation("register_followup", args),
  });
  const vertical: unknown[] = [];
  const { execute, calls } = harness({
    verticalCall: async (input) => {
      vertical.push(input);
      return { text: "Follow-up recorded.", isError: false };
    },
  });
  await expect(execute(action)).resolves.toBe("Follow-up recorded.");
  expect(calls).toHaveLength(0);
  expect(vertical).toEqual([
    {
      ref: "revenda/register_followup",
      args,
      botId: "revenda-followup",
      actorId: "person",
      initiator: PERSON,
      threadId: "thread",
    },
  ]);
});

test("an approved connector call goes out on the account the Team Bot's credential rules choose", async () => {
  const args = { to: "a@example.test", body: "hello" };
  const action = approvalAction({
    actorId: "teammate",
    botId: "team-bot",
    toolRef: "gmail/send_email",
    effect: "write",
    scope: "gmail",
    args,
    target: { serverId: "gmail", toolName: "send_email" },
    continuation: continuation("gmail_send_email", args),
  });
  const { execute, calls } = harness();
  await execute(action);
  expect(calls).toEqual([
    expect.objectContaining({
      ref: "gmail/send_email",
      actorId: "teammate",
      credentialActorId: "owner-of-team-bot",
    }),
  ]);
});

test("an approved routine is made for the conversation it was asked in", async () => {
  // Approved later, from a sweep, the call is no longer inside the run that asked: the conversation
  // has to travel with the action, or "post it here" becomes "which conversation?".
  const args = { instruction: "Reply with the time.", cron: "*/15 * * * *" };
  const action = approvalAction({
    actorId: "person",
    botId: "general",
    toolRef: "routines/create_routine",
    effect: "write",
    scope: "routines",
    args,
    target: { serverId: "routines", toolName: "create_routine" },
    continuation: continuation("mcp__routines__create_routine", args),
  });
  const { execute, calls } = harness({
    credentialActorFor: async (actorId) => actorId,
  });
  await execute(action);
  expect(calls).toEqual([
    expect.objectContaining({
      ref: "routines/create_routine",
      threadId: "thread",
    }),
  ]);
});

test("a connector refusal during an approved action's re-check is a refusal the Bot is told, not a retryable failure", async () => {
  const { PluginRefusedError } = await import("../src/plugins/store");
  const { ApprovalRefusedError } = await import("../src/approvals/types");
  const args = { to: "a@example.test" };
  const action = approvalAction({
    actorId: "person",
    botId: "bot",
    toolRef: "gmail/send_email",
    effect: "write",
    scope: "gmail",
    args,
    continuation: continuation("gmail_send_email", args),
  });
  const { execute } = harness({
    callTool: async () => {
      throw new PluginRefusedError(
        "This Bot is not granted gmail/send_email.",
        null,
      );
    },
  });
  await expect(execute(action)).rejects.toBeInstanceOf(ApprovalRefusedError);
});

test("re-checking an approved Team Bot call does not spend the teammate's one-time consent", async () => {
  const service = createApprovalService({} as never);
  const args = { to: "a@example.test", body: "hello" };
  const candidate = {
    actorId: "teammate",
    botId: "team-bot",
    toolRef: "gmail/send_email",
    effect: "write" as const,
    scope: "gmail",
    args,
    target: { serverId: "gmail", toolName: "send_email" },
    continuation: continuation("gmail_send_email", args),
  };
  const action = approvalAction(candidate);
  // A one-time consent: the first resolution spends it, any later one is refused.
  let consents = 1;
  const { execute, calls } = harness({
    credentialActorFor: async () => {
      if (consents-- <= 0)
        throw new Error("This Team Bot wants to use your own gmail account.");
      return "teammate";
    },
    // As the plugin store does: the approval gate first, then the call. Under the re-check the gate
    // reports the action instead of letting it act.
    callTool: async (input: unknown) => {
      await service.gate(candidate).catch((error: Error) => {
        if (error.constructor.name === "ApprovalValidated") throw error;
      });
      calls.push(input);
      return { text: "sent", isError: false };
    },
  });
  await service.validateReentry(action, () => execute(action));
  await execute(action);
  // One call went out, on the teammate's own account, and the consent was spent by it alone.
  expect(calls).toEqual([
    expect.objectContaining({ ref: "gmail/send_email", actorId: "teammate" }),
  ]);
  expect(consents).toBe(0);
});

test("a hand-off approved after its run's assertion expired keeps the run's depth and hand-off", async () => {
  const KEY = "k".repeat(32);
  const minted = Date.now() - 11 * 60 * 1000;
  const signed = mintRunAssertion(
    {
      actorId: "person",
      botId: "general",
      runId: "run",
      threadId: "thread",
      depth: 2,
      initiator: PERSON,
      handoff: { key: "handoff:1", owner: "replica-a" },
    },
    KEY,
    minted,
  );
  const args = { bot: "research-desk", task: "Define AG-UI" };
  const action = approvalAction({
    actorId: "person",
    botId: "general",
    toolRef: "bot/message_bot",
    effect: "delegate",
    scope: "research-desk",
    args,
    target: { bot: "research-desk" },
    continuation: {
      ...continuation("message_bot", args),
      forwardedProps: { openbotRun: signed },
    },
  });
  const { execute, coordination } = harness({
    readRun: APPROVED_RUN_READER(KEY),
  });
  await execute(action);
  expect(coordination).toEqual([
    expect.objectContaining({
      run: expect.objectContaining({
        depth: 2,
        handoff: { key: "handoff:1", owner: "replica-a" },
      }),
    }),
  ]);
});
