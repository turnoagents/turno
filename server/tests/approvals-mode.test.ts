import { describe, expect, test } from "bun:test";
import {
  decideAction,
  hostCommandPreference,
  legacyPreferences,
  type ReviewModel,
  reviewerCheckFor,
} from "../src/approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalConversationGrant,
  ApprovalMode,
} from "../src/approvals/types";
import { createHostAccessBroker } from "../src/host-access/broker";
import {
  classifyHostCommand,
  gitWriteRefusal,
  hostGuardFor,
  simpleRmTargets,
} from "../src/host-access/destructive";
import { createModelCompleter } from "../src/routing/model";

const base = {
  team: [],
  personal: [],
  customRulesEnabled: true,
  autoReview: false,
  askBeforeChanges: false,
};

/** A reviewer that answers, so an Auto test reaches the layer under it. */
const reviewer: ReviewModel = async () =>
  JSON.stringify({
    verdict: "proceed",
    preApproved: true,
    reason: "Nothing risky here.",
  });
const down: ReviewModel = async () => {
  throw new Error("model down");
};
/** A reviewer that records every prompt, so a test can prove it was (not) called. */
const spy =
  (calls: string[]): ReviewModel =>
  async (prompt) => {
    calls.push(prompt);
    return JSON.stringify({
      verdict: "proceed",
      preApproved: true,
      reason: "Nothing risky here.",
    });
  };
const allowRule = (over: Record<string, unknown> = {}) => ({
  id: "allow-rule",
  ownerUserId: "owner",
  botId: "*",
  toolRef: "mcp/notion/*",
  effect: "*",
  scope: "*",
  behaviour: "allow" as const,
  revokedAt: null,
  createdAt: new Date(),
  ...over,
});

const candidate = (
  over: Partial<ApprovalCandidate> = {},
): ApprovalCandidate => ({
  actorId: "owner",
  botId: "bot",
  toolRef: "mcp/gmail/create_label",
  effect: "write",
  scope: "gmail",
  args: { name: "Notes" },
  ...over,
});

/** The candidate the broker builds for a command, with the server's classifier. */
function hostCandidate(command: string): ApprovalCandidate | null {
  const destructive = classifyHostCommand(command);
  if (!destructive) return null;
  return {
    actorId: "owner",
    botId: "bot",
    toolRef: "host/run_command",
    effect: "write",
    scope: "grant-1",
    args: { command },
    target: {
      grantId: "grant-1",
      displayName: "Project",
      relativePath: ".",
      command,
    },
    hostDestructiveReason: destructive.reason,
    hostGuard: hostGuardFor(command, destructive),
  };
}

const decide = (
  action: ApprovalCandidate,
  mode: ApprovalMode,
  over: Partial<Parameters<typeof decideAction>[0]> = {},
) =>
  decideAction({
    ...base,
    candidate: action,
    mode,
    autoReview: mode === "auto",
    askBeforeChanges: mode === "manual",
    // A reviewer that answers keeps the tests about the layer below it; the reviewer's own
    // failure is the subject of its own test.
    ...(mode === "auto" ? { model: reviewer } : {}),
    ...over,
  });

const grant = (
  over: Partial<ApprovalConversationGrant> = {},
): ApprovalConversationGrant => ({
  id: "grant-conversation",
  threadId: "thread-1",
  botId: "bot",
  toolRef: "host/run_command",
  effect: "write",
  scope: "grant-1",
  kind: "deleting",
  createdAt: new Date(),
  ...over,
});

describe("approval modes: the fixed floors", () => {
  test("a delete that cannot be undone asks in both modes, with no standing answer", async () => {
    const action = hostCandidate("rm -rf build/*");
    expect(action).not.toBeNull();
    for (const mode of ["auto", "manual"] as const) {
      const outcome = await decide(action as ApprovalCandidate, mode);
      expect(outcome).toMatchObject({
        behaviour: "ask",
        reasonCode: "delete_for_good",
        conversationGrant: false,
        closed: true,
        kind: "deleting",
      });
    }
  });

  test("a command outside the granted folder asks in both modes", async () => {
    for (const command of ["rm -rf /tmp/x", "cd /fora && rm x"]) {
      const action = hostCandidate(command);
      expect(action).not.toBeNull();
      for (const mode of ["auto", "manual"] as const) {
        const outcome = await decide(action as ApprovalCandidate, mode);
        expect(outcome).toMatchObject({
          behaviour: "ask",
          reasonCode: "outside_granted_folder",
          conversationGrant: false,
          closed: true,
        });
      }
    }
  });

  test("sending and paying ask in both modes, and may be answered for the conversation", async () => {
    const send = candidate({
      toolRef: "mcp/gmail/send_email",
      scope: "gmail",
      args: { to: "ada@example.com", subject: "Hi" },
    });
    const pay = candidate({
      toolRef: "computer_click",
      scope: "checkout",
      args: {},
      target: { element: { name: "Pay now" } },
    });
    for (const [action, code] of [
      [send, "send_or_post"],
      [pay, "payment"],
    ] as const) {
      for (const mode of ["auto", "manual"] as const) {
        const outcome = await decide(action, mode);
        expect(outcome).toMatchObject({
          behaviour: "ask",
          reasonCode: code,
          conversationGrant: true,
        });
      }
    }
  });

  test("git hooks and core.hooksPath are refused, not offered", async () => {
    const refusal = gitWriteRefusal("git config core.hooksPath /tmp/x");
    expect(refusal).toBeTruthy();
    const action = candidate({
      toolRef: "host/run_command",
      scope: "grant-1",
      args: { command: "git config core.hooksPath /tmp/x" },
      hostRefusalReason: refusal as string,
    });
    for (const mode of ["auto", "manual"] as const) {
      const outcome = await decide(action, mode);
      expect(outcome).toMatchObject({
        behaviour: "deny",
        reasonCode: "git_hooks_config",
        conversationGrant: false,
      });
    }
  });

  test("cd changes the base; the command after it is judged there (#623)", () => {
    // `git -C status` only changes the base; it is a read, not a destructive verdict.
    expect(hostCandidate("git -C /fora status")).toBeNull();
    expect(hostCandidate("git -C sub status")).toBeNull();
    expect(hostCandidate("git status")).toBeNull();
    const outside = hostCandidate("cd /fora && rm x");
    expect(outside).not.toBeNull();
    expect(outside?.hostGuard).toMatchObject({
      outsideGranted: true,
      toTrash: "none",
    });
  });

  test("commands the classifier cannot read are not destructive today (#623 follow-up)", async () => {
    // Fixed on purpose: the REPORT documents that these can delete inside the folder without a
    // floor, and proposes the honest Settings sentence. Changing the rule is Atlas' call.
    for (const command of [
      "python x.py",
      "sh x.sh",
      "npm run build",
      "find . -delete",
    ])
      expect(classifyHostCommand(command)).toBeNull();
    const unread = candidate({
      toolRef: "host/run_command",
      effect: "write",
      scope: "grant-1",
      args: { command: "find . -delete" },
      target: { grantId: "grant-1", displayName: "Project", relativePath: "." },
    });
    return expect(decide(unread, "auto")).resolves.toMatchObject({
      behaviour: "allow",
    });
  });
});

describe("approval modes: Auto and Manual", () => {
  test("Auto lets a simple rm inside the folder through with an undo; Manual asks first", async () => {
    const action = hostCandidate("rm -rf notas.txt");
    expect(action).not.toBeNull();
    expect(simpleRmTargets("rm -rf notas.txt")).toEqual(["notas.txt"]);
    expect(await decide(action as ApprovalCandidate, "auto")).toMatchObject({
      behaviour: "allow",
    });
    expect(await decide(action as ApprovalCandidate, "manual")).toMatchObject({
      behaviour: "ask",
      reasonCode: "first_time_kind",
      conversationGrant: true,
      kind: "deleting",
    });
  });

  test("a conversation grant covers the next simple rm, and a revoked one asks again", async () => {
    const action = hostCandidate("rm -rf notas.txt") as ApprovalCandidate;
    const allowed = await decide(action, "manual", {
      conversation: [grant()],
    });
    expect(allowed).toMatchObject({
      behaviour: "allow",
      source: "conversation",
    });
    expect(await decide(action, "manual", { conversation: [] })).toMatchObject({
      behaviour: "ask",
      reasonCode: "first_time_kind",
    });
  });

  test("the admin cap ask still asks in Auto, for a write and for a simple rm", async () => {
    const write = candidate({
      toolRef: "host/write_file",
      scope: "grant-1",
      args: { path: "notas.txt", content: "new" },
      hostCommandPolicy: "ask",
    });
    expect(await decide(write, "auto")).toMatchObject({
      behaviour: "ask",
      reasonCode: "admin_closed_kind",
    });
    const remove = hostCandidate("rm -rf notas.txt") as ApprovalCandidate;
    expect(
      await decide({ ...remove, hostCommandPolicy: "ask" }, "auto"),
    ).toMatchObject({
      behaviour: "ask",
      reasonCode: "admin_closed_kind",
    });
  });

  test("native Auto allows a compound delete inside the folder without a card", async () => {
    const action = hostCandidate(
      "rm -rf build && echo done",
    ) as ApprovalCandidate;
    expect(
      await decide(
        {
          ...action,
          hostNative: true,
          hostGuard: { ...action.hostGuard!, outsideGranted: false },
        },
        "auto",
      ),
    ).toMatchObject({ behaviour: "allow" });
    // The same line without native protection keeps today's floor.
    expect(await decide(action, "auto")).toMatchObject({
      behaviour: "ask",
      reasonCode: "delete_for_good",
    });
  });

  test("native Auto denies outside without a card and only escalates when asked", async () => {
    const action = hostCandidate("rm -rf /tmp/outside") as ApprovalCandidate;
    const outside = {
      ...action,
      hostNative: true as const,
      hostGuard: { ...action.hostGuard!, outsideGranted: true },
    };
    expect(await decide(outside, "auto")).toMatchObject({
      behaviour: "deny",
      reasonCode: "outside_granted_folder",
    });
    expect(
      await decide(
        { ...outside, hostEscalateReason: "Need to remove a temporary build." },
        "auto",
      ),
    ).toMatchObject({
      behaviour: "ask",
      reasonCode: "outside_granted_folder",
      reason: expect.stringContaining("Need to remove a temporary build."),
    });
  });

  test("escalate always asks a person, even for a command the classifier sees inside", async () => {
    // An escalated command runs without the system protection, so where the classifier thinks it
    // writes does not matter: `python3 x.py` may write anywhere once it is unsandboxed.
    // A plain command the classifier finds nothing in: no destructive reason, no guard.
    const inside: ApprovalCandidate = {
      actorId: "owner",
      botId: "bot",
      toolRef: "host/run_command",
      effect: "write",
      scope: "grant-1",
      args: { command: "python3 x.py" },
      target: {
        grantId: "grant-1",
        displayName: "Project",
        relativePath: ".",
        command: "python3 x.py",
      },
      hostNative: true,
      hostEscalateReason: "Need to install a tool.",
    };
    for (const mode of ["auto", "manual"] as const) {
      const outcome = await decide(inside, mode);
      expect(outcome).toMatchObject({
        behaviour: "ask",
        reasonCode: "outside_granted_folder",
        conversationGrant: false,
      });
      expect(outcome.reason).toContain("Need to install a tool.");
    }
    // Full access already runs outside the protection; escalate adds nothing to ask about.
    expect(await decide(inside, "full")).toMatchObject({ behaviour: "allow" });
  });

  test("the team's closed deleting kind survives Full access and native Auto", async () => {
    const action = hostCandidate(
      "rm -rf build && echo done",
    ) as ApprovalCandidate;
    for (const [mode, over] of [
      ["full", {}],
      [
        "auto",
        {
          hostNative: true as const,
          hostGuard: { ...action.hostGuard!, outsideGranted: false },
        },
      ],
    ] as const) {
      const outcome = await decide({ ...action, ...over }, mode, {
        actionKinds: { deleting: "ask" },
      });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        reasonCode: "admin_closed_kind",
        kind: "deleting",
      });
    }
  });

  test("Full access does not ask for a host command", async () => {
    const action = hostCandidate("rm -rf /tmp/outside") as ApprovalCandidate;
    expect(await decide(action, "full")).toMatchObject({ behaviour: "allow" });
  });

  test("Auto skips the reviewer for reads, host actions and floors", async () => {
    const calls: string[] = [];
    const model = spy(calls);
    const read = candidate({ effect: "read" });
    const write = candidate({
      toolRef: "host/write_file",
      scope: "grant-1",
      args: { path: "notas.txt", content: "new" },
    });
    const remove = hostCandidate("rm -rf notas.txt") as ApprovalCandidate;
    const send = candidate({
      toolRef: "mcp/gmail/send_email",
      scope: "gmail",
      args: { to: "ada@example.com" },
    });
    for (const [action, expected] of [
      [read, "allow"],
      [write, "allow"],
      [remove, "allow"],
      [send, "ask"],
    ] as const) {
      expect((await decide(action, "auto", { model })).behaviour).toBe(
        expected,
      );
    }
    expect(calls).toEqual([]);
  });

  test("a host command that sends is a floor and skips the reviewer", async () => {
    const push = candidate({
      toolRef: "host/run_command",
      scope: "grant-1",
      args: { command: "git push origin main" },
      target: {
        grantId: "grant-1",
        displayName: "Project",
        relativePath: ".",
        command: "git push origin main",
      },
      hostOutboundReason: "O git envia commits para um remoto.",
    });
    for (const mode of ["auto", "manual"] as const) {
      const calls: string[] = [];
      const outcome = await decide(push, mode, { model: spy(calls) });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        reasonCode: "send_or_post",
        kind: "sending",
      });
      expect(calls).toEqual([]);
    }
  });

  test("an app action with no rule reaches the reviewer, and its answer decides", async () => {
    const calls: string[] = [];
    const outcome = await decide(
      candidate({
        toolRef: "mcp/notion/update_page",
        scope: "notion",
        args: { page: "page-1", title: "Notas" },
      }),
      "auto",
      { model: spy(calls) },
    );
    expect(calls).toHaveLength(1);
    expect(outcome).toMatchObject({
      behaviour: "allow",
      source: "auto_review",
    });
  });

  test("a rule that decides skips the reviewer", async () => {
    const calls: string[] = [];
    const outcome = await decide(
      candidate({
        toolRef: "mcp/notion/update_page",
        scope: "notion",
        args: { page: "page-1", title: "Notas" },
      }),
      "auto",
      { model: spy(calls), personal: [allowRule()] },
    );
    expect(outcome).toMatchObject({
      behaviour: "allow",
      source: "personal_rule",
    });
    expect(calls).toEqual([]);
  });

  test("a reviewer timeout becomes a question", async () => {
    const hanging: ReviewModel = (_prompt, signal) =>
      new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      );
    const outcome = await decide(
      candidate({
        toolRef: "mcp/notion/update_page",
        scope: "notion",
        args: { page: "page-1" },
      }),
      "auto",
      { model: hanging, reviewTimeoutMs: 20 },
    );
    expect(outcome).toMatchObject({
      behaviour: "ask",
      source: "auto_review",
      reasonCode: "reviewer_unavailable",
      review: { failedClosed: true },
    });
  });

  test("the reviewer failing closed turns that action into a Manual ask", async () => {
    const outcome = await decide(candidate(), "auto", { model: down });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      source: "auto_review",
      reasonCode: "reviewer_unavailable",
      review: { failedClosed: true },
    });
    expect(typeof outcome.review?.latencyMs).toBe("number");
  });

  test("a read with a pre-approved rule stays allowed when the reviewer is down", async () => {
    const outcome = await decide(
      candidate({
        toolRef: "mcp/notion/get_page",
        effect: "read",
        scope: "notion",
        args: { page: "page-1" },
      }),
      "auto",
      {
        model: down,
        personal: [
          allowRule({ toolRef: "mcp/notion/*", behaviour: "pre_approved" }),
        ],
      },
    );
    expect(outcome).toMatchObject({
      behaviour: "allow",
      source: "personal_rule",
    });
    expect(outcome.reasonCode).toBeUndefined();
  });

  test("floors ask without the reviewer, in both modes", async () => {
    const calls: string[] = [];
    const model = spy(calls);
    const send = candidate({
      toolRef: "mcp/gmail/send_email",
      scope: "gmail",
      args: { to: "ada@example.com" },
    });
    const deleteForGood = hostCandidate("rm -rf build/*") as ApprovalCandidate;
    for (const mode of ["auto", "manual"] as const) {
      expect(await decide(send, mode, { model })).toMatchObject({
        behaviour: "ask",
        reasonCode: "send_or_post",
      });
      expect(await decide(deleteForGood, mode, { model })).toMatchObject({
        behaviour: "ask",
        reasonCode: "delete_for_good",
      });
    }
    expect(calls).toEqual([]);
  });
});

describe("the reviewer cache signature", () => {
  const continuation = {
    runId: "run",
    threadId: "thread",
    toolCallId: "call",
    toolName: "mcp/notion/update_page",
    args: {},
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
  const check = (over: Partial<ApprovalCandidate> = {}) =>
    reviewerCheckFor(
      candidate({
        toolRef: "mcp/notion/update_page",
        scope: "notion",
        args: { database_id: "d1", title: "Notas" },
        continuation,
        ...over,
      }),
      undefined,
    );

  test("free text does not change the class; a different tool or container does", () => {
    const first = check();
    expect(first).toBeDefined();
    expect(
      check({ args: { database_id: "d1", title: "Outro texto" } })?.signature,
    ).toBe(first?.signature);
    expect(
      check({ args: { database_id: "d2", title: "Notas" } })?.signature,
    ).not.toBe(first?.signature);
    expect(check({ toolRef: "mcp/notion/create_page" })?.signature).not.toBe(
      first?.signature,
    );
  });

  test("free-form tools have no cache signature", () => {
    for (const toolRef of [
      "computer_click",
      "computer_type",
      "browser_click",
      "mcp/run",
      "http/request",
      "fetch/webhook",
    ])
      expect(check({ toolRef })).toBeUndefined();
  });
});

describe("the mode migration", () => {
  test("old host preferences become follow, and never stays never", () => {
    expect(hostCommandPreference("ask")).toBe("follow");
    expect(hostCommandPreference("allow")).toBe("follow");
    expect(hostCommandPreference("never")).toBe("never");
    expect(hostCommandPreference("follow")).toBe("follow");
    expect(hostCommandPreference(null)).toBe("follow");
  });

  test("the legacy mirrors follow the mode, not the other way round", () => {
    expect(legacyPreferences("auto")).toEqual({
      enabled: false,
      autoReview: true,
    });
    expect(legacyPreferences("manual")).toEqual({
      enabled: true,
      autoReview: false,
    });
  });
});

describe("the reviewer's model call", () => {
  test("asks the provider for low reasoning effort, and only when configured", async () => {
    let body: Record<string, unknown> | null = null;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        body = (await request.json()) as Record<string, unknown>;
        return Response.json({
          choices: [{ message: { content: "{}" } }],
        });
      },
    });
    const previous = process.env.OPENAI_BASE_URL;
    process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.port}/v1`;
    try {
      const complete = createModelCompleter({
        model: { provider: "openai", defaultModel: "bench-model" },
        resolveApiKey: async () => "test-key",
        reasoningEffort: "low",
      });
      expect(await complete("Say nothing.")).toBe("{}");
      expect(body).toMatchObject({ reasoning_effort: "low" });

      body = null;
      const plain = createModelCompleter({
        model: { provider: "openai", defaultModel: "bench-model" },
        resolveApiKey: async () => "test-key",
      });
      await plain("Say nothing.");
      expect(body).not.toHaveProperty("reasoning_effort");
    } finally {
      if (previous === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = previous;
      server.stop(true);
    }
  });
});

describe("the undo of an Auto deletion", () => {
  function brokerForUndo() {
    const broker = createHostAccessBroker(Date.now, {
      // The gate is the server's policy store in production; here it allows, which is the answer
      // the policy gives an Auto simple rm.
      approvalGate: async () => undefined,
      commandPolicyDetail: async () => ({
        policy: "allow" as const,
        blockedBy: null,
        mode: "auto" as const,
      }),
      policyDecides: true,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot",
      actorId: "owner",
      displayName: "Project",
      revoked: false,
    });
    return broker;
  }

  async function nextOperation(
    broker: ReturnType<typeof createHostAccessBroker>,
  ) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const operation = broker.nextDesktopOperation("owner")?.operations[0];
      if (operation) return operation;
      await Bun.sleep(1);
    }
    throw new Error("missing operation");
  }

  async function trashOne(broker: ReturnType<typeof createHostAccessBroker>) {
    const call = broker.callHost({
      kind: "run_command",
      botId: "bot",
      actorId: "owner",
      grantId: "grant-1",
      command: "rm -rf notas.txt",
    });
    const operation = await nextOperation(broker);
    expect(operation).toMatchObject({
      kind: "run_command",
      approvalMode: "auto",
      skipConfirmation: true,
    });
    expect(operation.undoId).toBeString();
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: {
        output: "Movido para a Lixeira: notas.txt",
        undoFiles: [
          {
            origin: "/tmp/notas.txt",
            trashed: "/tmp/.Trash/notas.txt",
          },
        ],
      },
    });
    await expect(call).resolves.toBe("Movido para a Lixeira: notas.txt");
    const [undo] = await broker.listUndos("owner");
    if (!undo) throw new Error("missing undo");
    expect(undo).toMatchObject({
      behaviour: "allow",
      allowedWithUndo: { label: "notas.txt" },
      state: "available",
    });
    return undo.allowedWithUndo.undoId;
  }

  test("one undo restores; a second answer is refused", async () => {
    const broker = brokerForUndo();
    const undoId = await trashOne(broker);
    const running = broker.undo("owner", undoId);
    const restore = await nextOperation(broker);
    expect(restore).toMatchObject({ kind: "restore", undoId });
    broker.resolveDesktopOperation({
      operationId: restore.operationId,
      ok: true,
      result: "Restaurado: notas.txt",
    });
    await expect(running).resolves.toEqual({ restored: true });
    await expect(broker.undo("owner", undoId)).rejects.toThrow(
      "already put back",
    );
  });

  test("a file that is no longer in the Trash cannot be undone twice", async () => {
    const broker = brokerForUndo();
    const undoId = await trashOne(broker);
    const running = broker.undo("owner", undoId);
    const restore = await nextOperation(broker);
    broker.resolveDesktopOperation({
      operationId: restore.operationId,
      ok: false,
      error: "notas.txt não está mais na Lixeira, então não dá para restaurar.",
    });
    await expect(running).rejects.toThrow("Lixeira");
    expect((await broker.listUndos("owner"))[0]?.state).toBe("gone");
    await expect(broker.undo("owner", undoId)).rejects.toThrow(
      "no longer in the Trash",
    );
  });

  test("a manual deletion has no undo id", async () => {
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async () => undefined,
      commandPolicyDetail: async () => ({
        policy: "allow" as const,
        blockedBy: null,
        mode: "manual" as const,
      }),
      policyDecides: true,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot",
      actorId: "owner",
      displayName: "Project",
      revoked: false,
    });
    const call = broker.callHost({
      kind: "run_command",
      botId: "bot",
      actorId: "owner",
      grantId: "grant-1",
      command: "rm -rf notas.txt",
    });
    const operation = await nextOperation(broker);
    expect(operation.undoId).toBeUndefined();
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "Movido para a Lixeira: notas.txt",
    });
    await expect(call).resolves.toBeString();
    expect(await broker.listUndos("owner")).toEqual([]);
  });
});
