import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { mintRunAssertion } from "../src/agents/callback-token";
import {
  currentRunOrigin,
  isOwnerBrokeredConnector,
  type RunOriginInfo,
  toolsAllowedFor,
  withRunOrigin,
} from "../src/agents/run-origin";
import { createSubagents } from "../src/agents/subagent";
import type {
  NewSubagentRun,
  SubagentRunRecord,
  SubagentRunStore,
} from "../src/agents/subagent-store";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { resumePersonQuestion } from "../src/approvals/question-resume";
import {
  personQuestionSchema,
  questionContinuesInConversation,
} from "../src/approvals/questions";
import type { ApprovalService } from "../src/approvals/service";
import type { ApprovalAction, ApprovalCandidate } from "../src/approvals/types";
import { PERSON_INITIATOR } from "../src/audit";
import { callPlatformAppTool } from "../src/mcp/apps";
import { createPlatformMcp } from "../src/mcp/platform";

const TEST_KEY = Buffer.alloc(32, 7);
const TEST_TOKEN = "platform-mcp-secret-111";

function mcpRequest(
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Request {
  return new Request("http://platform.local/api/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${TEST_TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}

describe("Task 111 — external-origin fixes (#806)", () => {
  test("1. Platform MCP refuses owner tools on external calls, preserves tools/list for owner boot, and propagates runOrigin", async () => {
    const executed: string[] = [];
    const gated: ApprovalCandidate[] = [];
    let observedOrigin: RunOriginInfo | undefined;

    const fakeApprovals = {
      gate: async (candidate: ApprovalCandidate) => {
        gated.push(candidate);
        return { kind: "allowed" as const };
      },
      store: {
        get: async () => {
          throw new Error("not expected");
        },
      },
    } as unknown as ApprovalService;

    const platform = await createPlatformMcp({
      token: TEST_TOKEN,
      encryptionKey: TEST_KEY,
      approvals: fakeApprovals,
      generativeUi: false,
      verticals: {
        catalog: () => [
          {
            name: "board_create",
            ref: "board/create",
            description: "Owner board create",
            parameters: z.object({ title: z.string() }),
            execute: async () => {
              executed.push("board_create");
              return "created";
            },
          },
          {
            name: "support_lookup",
            ref: "support/lookup",
            audience: "customer" as const,
            description: "Customer support lookup",
            parameters: z.object({ query: z.string() }),
            execute: async () => {
              observedOrigin = currentRunOrigin();
              executed.push("support_lookup");
              return "found";
            },
          },
        ],
        toolsFor: () => [
          {
            name: "board_create",
            ref: "board/create",
            description: "Owner board create",
            parameters: z.object({ title: z.string() }),
            execute: async () => {
              executed.push("board_create");
              return "created";
            },
          },
          {
            name: "support_lookup",
            ref: "support/lookup",
            audience: "customer" as const,
            description: "Customer support lookup",
            parameters: z.object({ query: z.string() }),
            execute: async () => {
              observedOrigin = currentRunOrigin();
              executed.push("support_lookup");
              return "found";
            },
          },
        ],
      } as unknown as Parameters<typeof createPlatformMcp>[0]["verticals"],
    });

    // Owner boot: tools/list without openbotRun stays complete so Hermes owner Bots keep working.
    const bootListRes = await platform.handle(mcpRequest("tools/list"));
    const bootListJson = (await bootListRes.json()) as {
      result?: { tools?: { name: string }[] };
    };
    const bootNames = (bootListJson.result?.tools ?? []).map((t) => t.name);
    expect(bootNames).toContain("board_create");
    expect(bootNames).toContain("support_lookup");

    // External tools/list with openbotRun filters out owner tools.
    const externalAssertion = mintRunAssertion(
      {
        actorId: "owner-1",
        botId: "bot-1",
        runId: "run-ext-1",
        threadId: "thread-ext-1",
        depth: 0,
        runOrigin: "external",
        runOriginChannel: "WhatsApp",
      },
      TEST_KEY,
    );
    const extListRes = await platform.handle(
      mcpRequest("tools/list", { _meta: { openbotRun: externalAssertion } }),
    );
    const extListJson = (await extListRes.json()) as {
      result?: { tools?: { name: string }[] };
    };
    const extNames = (extListJson.result?.tools ?? []).map((t) => t.name);
    expect(extNames).not.toContain("board_create");
    expect(extNames).toContain("support_lookup");

    // External tools/call on owner tool is refused before execution.
    const refuseRes = await platform.handle(
      mcpRequest("tools/call", {
        name: "board_create",
        arguments: { title: "Hijacked" },
        _meta: { openbotRun: externalAssertion },
      }),
    );
    const refuseJson = (await refuseRes.json()) as {
      result?: { isError?: boolean };
    };
    expect(refuseJson.result?.isError).toBe(true);
    expect(executed).not.toContain("board_create");

    // External tools/call on customer tool executes inside withRunOrigin({ origin: "external", channel: "WhatsApp" }).
    const allowRes = await platform.handle(
      mcpRequest("tools/call", {
        name: "support_lookup",
        arguments: { query: "hours" },
        _meta: { openbotRun: externalAssertion },
      }),
    );
    const allowJson = (await allowRes.json()) as {
      result?: { isError?: boolean };
    };
    expect(allowJson.result).toBeDefined();
    expect(allowJson.result!.isError ?? false).toBe(false);
    expect(executed).toContain("support_lookup");
    expect(observedOrigin).toEqual({
      origin: "external",
      channel: "WhatsApp",
    });
    expect(gated).toEqual([]);
  });

  test("1b. callPlatformAppTool blocks owner builtins and owner app tools under external origin", async () => {
    let called = false;
    const result = await withRunOrigin(
      { origin: "external", channel: "WhatsApp" },
      () =>
        callPlatformAppTool(
          {
            database: {} as never,
            builtinFor: async () => [
              {
                name: "remember_personal_fact",
                ref: "memory/remember",
                description: "Owner memory",
                parameters: z.object({}),
                execute: async () => {
                  called = true;
                  return "saved";
                },
              },
            ],
            toolsFor: async () => [],
            call: async () => {
              called = true;
              return { text: "ok", isError: false };
            },
          },
          {
            actorId: "owner-1",
            botId: "bot-1",
            name: "remember_personal_fact",
            args: {},
          },
        ),
    );
    expect(result.isError).toBe(true);
    expect(called).toBe(false);
  });

  test("2. ask_person persists runOrigin, blocks inConversation bypass, and resumes under external origin", async () => {
    const parsed = personQuestionSchema.parse({
      actorId: "owner-1",
      botId: "bot-1",
      threadId: "thread-ext-1",
      runId: "run-1",
      question: "Can I confirm this refund?",
      mode: "completed_question",
      runOrigin: "external",
      runOriginChannel: "WhatsApp",
    });
    expect(parsed.runOrigin).toBe("external");
    expect(parsed.runOriginChannel).toBe("WhatsApp");
    expect(questionContinuesInConversation(parsed)).toBe(false);

    let observed: RunOriginInfo | undefined;
    await resumePersonQuestion({
      ownerUserId: "owner-1",
      question: parsed,
      response: "Yes, go ahead.",
      messageId: "msg-1",
      runTurn: async () => {
        observed = currentRunOrigin();
        return { replyText: "Done" };
      },
    });
    expect(observed).toEqual({ origin: "external", channel: "WhatsApp" });

    // Legacy question without runOrigin uses fallbackOrigin when resolved from an external binding.
    const legacy = personQuestionSchema.parse({
      actorId: "owner-1",
      botId: "bot-1",
      threadId: "thread-ext-legacy",
      runId: "run-legacy",
      question: "Legacy question?",
      mode: "completed_question",
    });
    let observedLegacy: RunOriginInfo | undefined;
    await resumePersonQuestion({
      ownerUserId: "owner-1",
      question: legacy,
      response: "Sure.",
      messageId: "msg-2",
      fallbackOrigin: { origin: "external", channel: "whatsapp" },
      runTurn: async () => {
        observedLegacy = currentRunOrigin();
        return { replyText: "Done" };
      },
    });
    expect(observedLegacy).toEqual({
      origin: "external",
      channel: "whatsapp",
    });
  });

  test("3. Subagent persists runOrigin on create, restores on boot recovery, and skips legacy external rows without origin", async () => {
    const created: NewSubagentRun[] = [];
    const observedOnResume: (RunOriginInfo | undefined)[] = [];

    const externalRow: SubagentRunRecord = {
      id: "sub-ext-1",
      ownerUserId: "owner-1",
      agentId: "bot-1",
      parentThreadId: "thread-ext-1",
      parentRunId: "parent-1",
      threadId: "sub-thread-1",
      workspaceDir: null,
      task: "Check order",
      answerWanted: "Status",
      status: "interrupted",
      interruptReason: "restart",
      error: null,
      lastStep: null,
      steps: 1,
      resumeCount: 0,
      maxResumes: 2,
      autoResume: true,
      runOrigin: "external",
      runOriginChannel: "WhatsApp",
      partialOutput: null,
      finalAnswer: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      finishedAt: null,
    };

    const legacyExternalRow: SubagentRunRecord = {
      ...externalRow,
      id: "sub-legacy-ext",
      parentThreadId: "thread-ext-legacy",
      threadId: "sub-thread-legacy",
      runOrigin: null,
      runOriginChannel: null,
    };

    const rows = new Map<string, SubagentRunRecord>([
      [externalRow.id, externalRow],
      [legacyExternalRow.id, legacyExternalRow],
    ]);

    const store: SubagentRunStore = {
      leaseOwner: "test-proc",
      create: async (input) => {
        created.push(input);
        const rec: SubagentRunRecord = {
          ...externalRow,
          id: input.id,
          parentThreadId: input.parentThreadId,
          threadId: input.threadId,
          task: input.task,
          answerWanted: input.answerWanted,
          status: "running",
          runOrigin: input.runOrigin ?? null,
          runOriginChannel: input.runOriginChannel ?? null,
        };
        rows.set(rec.id, rec);
        return rec;
      },
      get: async (_o, _p, id) => rows.get(id) ?? null,
      listForParent: async () => [...rows.values()],
      renewLease: async () => true,
      recordProgress: async () => undefined,
      markCompleted: async (_id, { answer, steps }) => ({
        ...externalRow,
        status: "completed",
        finalAnswer: answer,
        steps,
      }),
      markHandedBack: async () => externalRow,
      markInterrupted: async () => externalRow,
      markFailed: async () => externalRow,
      claimForResume: async (_o, _p, id) => {
        const rec = rows.get(id);
        return rec ? { ...rec, status: "running", resumeCount: 1 } : null;
      },
      markRunningInterruptedOnBoot: async () => [
        externalRow,
        legacyExternalRow,
      ],
      withBootRecoveryLock: async (fn) => fn(),
    };

    const subagents = createSubagents({
      turn: {
        admission: async () => new AbortController().signal,
        intelligence: new Proxy(
          {},
          {
            get: (_target, name) =>
              name === "getThreadMessages" || name === "readThread"
                ? async () => ({ messages: [] })
                : async () => undefined,
          },
        ) as never,
        runner: {
          run: () => {
            observedOnResume.push(currentRunOrigin());
            return Promise.resolve({
              replyText: "ok",
              steps: 1,
              finishReason: "stop",
            });
          },
        } as never,
      } as never,
      buildAgentFor: async () =>
        ({
          messages: [],
          setMessages() {},
          subscribe: () => ({ unsubscribe() {} }),
        }) as never,
      withdrawApprovals: async () => undefined,
      store,
      isExternalThread: async (_owner, parentThreadId) =>
        parentThreadId === "thread-ext-legacy",
    });

    const recovery = await subagents.recoverInterruptedOnBoot();
    expect(recovery.interrupted).toBe(2);
    expect(recovery.resumed).toBe(1);
    expect(recovery.skippedCount).toBe(1);
    expect(observedOnResume).toEqual([
      { origin: "external", channel: "WhatsApp" },
    ]);

    // Creating a new subagent under an external parent persists runOrigin and runOriginChannel.
    const tool = subagents.toolForRun({
      actorId: "owner-1",
      botId: "bot-1",
      threadId: "thread-ext-2",
      initiator: PERSON_INITIATOR,
      runOrigin: "external",
      runOriginChannel: "WhatsApp",
    });
    await tool.execute({ task: "Lookup", answer: "Price" });
    expect(created).toHaveLength(1);
    expect(created[0]?.runOrigin).toBe("external");
    expect(created[0]?.runOriginChannel).toBe("WhatsApp");
  });

  test("4. Owner-account connectors stay blocked for external runs even if marked customer", () => {
    expect(
      isOwnerBrokeredConnector({
        provenance: "brokered",
        authKind: "user-oauth",
        audience: "customer",
      }),
    ).toBe(true);
    expect(
      isOwnerBrokeredConnector({
        provenance: "custom",
        authKind: "none",
        audience: "customer",
      }),
    ).toBe(false);

    const allowed = toolsAllowedFor(
      { origin: "external", channel: "WhatsApp" },
      [
        {
          name: "gmail_search",
          ref: "gmail/search",
          audience: "customer",
          ownerConnector: true,
        },
        {
          name: "faq_lookup",
          ref: "faq/lookup",
          audience: "customer",
        },
      ],
    );
    expect(allowed.map((t) => t.name)).toEqual(["faq_lookup"]);
  });

  test("5. Approved action executor preserves external origin and refuses owner-only tool families", async () => {
    let observed: RunOriginInfo | undefined;
    const executor = createApprovedActionExecutor({
      sourceFor: async () => ({ channelId: "ch-1", botId: "bot-1" }),
      threadAgentId: async () => "bot-1",
      gate: async () => undefined,
      computerTools: async () => [],
      hostTools: () => [],
      callTool: async () => {
        observed = currentRunOrigin();
        return { text: "ok", isError: false };
      },
      credentialActorFor: async (actorId) => actorId,
      coordinationCall: async () => null,
      answer: (r) => r.text,
      privateShareToolRef: "bot/share_private",
      refusalMarker: "Refused.",
      personInitiator: PERSON_INITIATOR,
    });

    const baseAction: ApprovalAction = {
      actorId: "owner-1",
      botId: "bot-1",
      threadId: "thread-ext-1",
      runId: "run-ext-1",
      toolRef: "crm/update_ticket",
      effect: "write",
      scope: "crm",
      args: { ticketId: "123" },
      target: "ticket 123",
      actionDigest: "digest-1",
      runOrigin: "external",
      runOriginChannel: "WhatsApp",
      continuation: {
        runId: "run-ext-1",
        threadId: "thread-ext-1",
        toolCallId: "tc-1",
        toolName: "crm_update_ticket",
        args: { ticketId: "123" },
        messages: [],
        state: {},
        context: [],
      },
    };

    await executor(baseAction);
    expect(observed).toEqual({ origin: "external", channel: "WhatsApp" });

    // Owner-only tool families are refused even if an approval card somehow exists.
    await expect(
      executor({
        ...baseAction,
        toolRef: "routines/create_routine",
        continuation: {
          ...baseAction.continuation,
          toolName: "mcp__routines__create_routine",
        },
      }),
    ).rejects.toThrow("not allowed in external conversations");

    await expect(
      executor({
        ...baseAction,
        toolRef: "computer/bash",
        continuation: {
          ...baseAction.continuation,
          toolName: "computer_bash",
        },
      }),
    ).rejects.toThrow("not allowed in external conversations");
  });
});
