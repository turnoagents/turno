import { describe, expect, test } from "bun:test";
import { currentRunOrigin } from "../src/agents/run-origin";
import { createSubagents } from "../src/agents/subagent";
import type {
  SubagentRunRecord,
  SubagentStore,
} from "../src/agents/subagent-store";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { approvalAction } from "../src/approvals/types";

/**
 * Sentinel attack — task 105 (#806), findings 2 and 5.
 *
 * Two paths that lose the external origin after the card or the run is put down:
 *
 * 1. A subagent interrupted by a server restart is resumed by `recoverInterruptedOnBoot` without
 *    its `runOrigin`; the store has no column for it. The customer's subagent wakes as the owner,
 *    with every tool the strict allowlist removed.
 * 2. An approved action is carried out by `approval-execute` outside any `withRunOrigin`; the
 *    live call's `currentRunOrigin()` is `owner`, so the MCP/connector defense-in-depth checks
 *    (`audience`, personal Vault, owner connector, private server) are evaluated as the owner.
 *
 * Both tests assert the origin the closed list promises. They fail while the origin is lost.
 */

function baseRun(
  overrides: Partial<SubagentRunRecord> = {},
): SubagentRunRecord {
  return {
    id: "s105-subagent-external",
    ownerUserId: "s105-owner",
    parentThreadId: "s105-thread",
    agentId: "s105-bot",
    threadId: "s105-sub-thread",
    task: "Check the customer's order",
    answerWanted: "Order status",
    status: "running",
    autoResume: true,
    resumeCount: 0,
    maxResumes: 2,
    steps: 1,
    error: null,
    interruptReason: null,
    leaseOwner: "process-that-died",
    leaseExpiresAt: new Date(0),
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  } as SubagentRunRecord;
}

function fakeStore(run: SubagentRunRecord) {
  const store = {
    async withBootRecoveryLock<T>(work: () => Promise<T>): Promise<T | null> {
      return await work();
    },
    async markRunningInterruptedOnBoot(): Promise<SubagentRunRecord[]> {
      if (run.status !== "running") return [];
      run.status = "interrupted";
      run.interruptReason = "restart";
      run.leaseOwner = null;
      run.leaseExpiresAt = null;
      return [{ ...run }];
    },
    async claimForResume(
      ownerUserId: string,
      parentThreadId: string,
      id: string,
    ): Promise<SubagentRunRecord | null> {
      if (
        run.id === id &&
        run.ownerUserId === ownerUserId &&
        run.parentThreadId === parentThreadId &&
        run.status === "interrupted" &&
        run.resumeCount < run.maxResumes
      ) {
        run.status = "running";
        run.resumeCount += 1;
        return { ...run };
      }
      return null;
    },
    async get(): Promise<SubagentRunRecord | null> {
      return { ...run };
    },
    async renewLease(): Promise<boolean> {
      return true;
    },
    async recordProgress(): Promise<boolean> {
      return true;
    },
    async markCompleted(): Promise<void> {
      run.status = "completed";
    },
    async markInterrupted(): Promise<void> {
      run.status = "interrupted";
    },
    async markFailed(): Promise<void> {
      run.status = "failed";
    },
  } as unknown as SubagentStore;
  return store;
}

function subagentsFor(store: SubagentStore, onRun: () => void) {
  return createSubagents({
    store,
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
          onRun();
          throw new Error("stop-after-observing-origin");
        },
      } as never,
    },
    buildAgentFor: async () =>
      ({
        messages: [],
        setMessages() {},
        subscribe: () => ({ unsubscribe() {} }),
      }) as never,
    withdrawApprovals: async () => undefined,
    asksEveryStep: async () => false,
  });
}

describe("SENTINEL 105 — origin after a resume", () => {
  test("P1: a subagent interrupted by a restart resumes with external origin", async () => {
    // The row an external run writes since #806 t111: subagent_runs keeps the origin.
    const run = baseRun({
      runOrigin: "external",
      runOriginChannel: "WhatsApp",
    });
    const store = fakeStore(run);
    let observed: ReturnType<typeof currentRunOrigin> | undefined;
    const subagents = subagentsFor(store, () => {
      observed = currentRunOrigin();
    });

    /*
     * The row is the one an external run created before the restart. The store's `subagent_runs`
     * has no origin column (the live table is the same), so the recovery has nothing to restore
     * from and does not pass one either.
     */
    await subagents.recoverInterruptedOnBoot({ reason: "restart" });

    expect(
      observed,
      "the customer's subagent woke as the owner and now holds every owner tool",
    ).toEqual({ origin: "external", channel: "WhatsApp" });
  });

  test("P3: an approved action runs under the external origin it was approved in", async () => {
    const continuation = {
      runId: "s105-approved-run",
      threadId: "s105-approved-thread",
      toolCallId: "s105-approved-call",
      toolName: "GMAIL_FETCH_EMAILS",
      args: {},
      messages: [{ id: "m1", role: "user" as const, content: "oi" }],
      state: {},
      context: [],
      forwardedProps: {},
    };
    const action = approvalAction({
      actorId: "s105-owner",
      botId: "s105-bot",
      toolRef: "composio-s105-gmail/GMAIL_FETCH_EMAILS",
      effect: "read",
      scope: "s105-scope",
      args: {},
      target: {},
      continuation,
      runOrigin: "external",
      runOriginChannel: "WhatsApp",
    });

    let observed: ReturnType<typeof currentRunOrigin> | undefined;
    const execute = createApprovedActionExecutor({
      sourceFor: async () => ({ id: "source" }),
      threadAgentId: async () => "s105-bot",
      gate: async () => undefined,
      computerTools: async () => [],
      hostTools: () => [],
      callTool: async () => {
        observed = currentRunOrigin();
        return { text: "ok", isError: false };
      },
      credentialActorFor: async (actorId) => actorId,
      coordinationCall: async () => null,
      answer: (result) => result.text,
      privateShareToolRef: "openbot/share_file",
      refusalMarker: "Refused.",
      personInitiator: { kind: "person" },
    });

    await execute(action);

    expect(
      observed,
      "the approved connector call was checked as the owner, not as the external request",
    ).toEqual({ origin: "external", channel: "WhatsApp" });
  });
});
