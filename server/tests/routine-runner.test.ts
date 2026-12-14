import { describe, expect, test } from "bun:test";
import {
  DELEGATION_REVOKED,
  ROUTINE_RUN_REASON_WORDS,
} from "@openbot/shared/delegated-routine";
import { routineAgentUnreachable } from "@openbot/shared/routine-failure";
import { EmptyTurnError, type TurnRunner } from "@openbot/toolkit/run-turn";
import type { AgentActor } from "../src/agents/profile-types";
import { BotUnreachableError } from "../src/agents/unreachable";
import type {
  AgentChannel,
  ChannelActivity,
  ChannelStore,
} from "../src/channels/routes";
import {
  guardedTurnRunner,
  PROXY_RUN_FAILED_SENTENCE,
  proxyRunGuard,
} from "../src/model-accounts/proxy-runs";
import { createRoutineRunner } from "../src/routines/runner";
import type {
  RoutineRunContext,
  RoutineRunOutcome,
  RoutineStore,
} from "../src/routines/store";

/**
 * A routine's turn with nobody's browser open, asserted without a database and without a model.
 *
 * The runner is the one place a headless firing does what a browser normally does — record the
 * reply as channel activity — so what is under test is the sequence and the counts: exactly one
 * activity per successful turn, exactly one run row closed, and the fatigue rule speaking once and
 * then shutting up. `runTurn` is injected, which is why nothing here dials a model, and the store
 * halves are recording stubs, which is why nothing here needs Postgres.
 *
 * The person-facing half of RoutineStore throws on contact: the runner acts as the owner but is not
 * the owner asking a question, and reaching for `create` or `listFor` from here would be a bug that
 * a test asserting only outcomes would not see.
 */

const OWNER: AgentActor = { id: "user_owner", role: "user" };

const CONTEXT: RoutineRunContext = {
  routineId: "routine_1",
  ownerUserId: "user_owner",
  agentId: "bot_helper",
  channelId: "channel_1",
  instruction: "Post the standup summary.",
};

const CHANNEL: AgentChannel = {
  id: "channel_1",
  name: "Standup",
  agentIds: ["bot_helper"],
  threadId: "thread_owner_channel_1",
  active: true,
};

const RUN_ID = "routine_run_1";

/** The isolated conversation a firing creates for itself (#327). */
const EXECUTION: AgentChannel = {
  ...CHANNEL,
  id: "channel_execution",
  threadId: "thread_execution",
};

type Recorded = {
  finished: {
    runId: string;
    status: RoutineRunOutcome;
    error?: string;
    summary?: string;
  }[];
  activity: {
    actor: AgentActor;
    channelId: string;
    activity: ChannelActivity;
  }[];
  enabled: { ownerUserId: string; id: string; enabled: boolean }[];
  execution: { runId: string; channelId: string }[];
  /** Rooms a duplicate dispatch opened and then dropped; never one the firing ran in. */
  softDeleted: string[];
  turns: Parameters<TurnRunner>[0][];
  /** How many times the routine asked the store to refresh the run's heartbeat. */
  heartbeats: number;
  /** Each busy signal, with how many run rows had been closed when it was sent. */
  busy: { threadId: string; busy: boolean; finishedBefore: number }[];
};

function unreachable(method: string): never {
  throw new Error(`the runner must not call ${method}`);
}

function harness(options: {
  context?: RoutineRunContext | null;
  channel?: AgentChannel | null;
  failures?: number;
  runTurn?: TurnRunner;
  recordActivity?: () => Promise<void>;
  signalBusy?: () => Promise<void>;
  mayRunDelegated?: (
    owner: string,
    leader: string,
    member: string,
  ) => Promise<boolean>;
  modelNoticeForThread?: (threadId: string) => string | undefined;
  locale?: "pt-BR" | "en";
}) {
  const recorded: Recorded = {
    finished: [],
    activity: [],
    enabled: [],
    execution: [],
    softDeleted: [],
    turns: [],
    heartbeats: 0,
    busy: [],
  };

  const routineStore: RoutineStore = {
    create: () => unreachable("create"),
    conversationFor: () => unreachable("conversationFor"),
    linkGoal: () => unreachable("linkGoal"),
    startManualRun: () => unreachable("startManualRun"),
    listRuns: () => unreachable("listRuns"),
    routineForFiring: () => unreachable("routineForFiring"),
    reapAbandonedRuns: () => unreachable("reapAbandonedRuns"),
    touchRun: async () => {
      recorded.heartbeats += 1;
    },
    recordSweep: () => unreachable("recordSweep"),
    lastSweptAt: () => unreachable("lastSweptAt"),
    markUnschedulable: () => unreachable("markUnschedulable"),
    listFor: () => unreachable("listFor"),
    update: () => unreachable("update"),
    remove: () => unreachable("remove"),
    dueRoutines: () => unreachable("dueRoutines"),
    advanceNextRun: () => unreachable("advanceNextRun"),
    insertRun: () => unreachable("insertRun"),

    async runContext(runId) {
      expect(runId).toBe(RUN_ID);
      return options.context === undefined ? CONTEXT : options.context;
    },
    async finishRun(runId, status, error, _waiting, summary) {
      recorded.finished.push({
        runId,
        status,
        error,
        ...(summary === undefined ? {} : { summary }),
      });
    },
    async consecutiveFailures(routineId) {
      expect(routineId).toBe(CONTEXT.routineId);
      // Read AFTER the failure is on the row, or the tenth failure reads as the ninth: hoisting
      // this read above `finishRun` in the runner would keep every other assertion here green.
      expect(recorded.finished).toHaveLength(1);
      expect(recorded.finished[0]).toMatchObject({
        runId: RUN_ID,
        status: "failed",
      });
      return options.failures ?? 0;
    },
    async setEnabled(ownerUserId, id, enabled) {
      recorded.enabled.push({ ownerUserId, id, enabled });
    },
    async claimExecutionChannel(runId, channelId) {
      recorded.execution.push({ runId, channelId });
      /*
       * The database's compare-and-set, in miniature: only the first dispatch of this run gets the
       * firing. A second one is a retry whose answer was lost, and must not run the turn again.
       */
      if (recorded.execution.length > 1) return false;
      return true;
    },
  };

  const channelStore: ChannelStore = {
    async create() {
      return EXECUTION;
    },
    list: () => unreachable("channels.list"),
    setPinned: () => unreachable("channels.setPinned"),
    markRead: () => unreachable("channels.markRead"),
    markAllRead: () => unreachable("channels.markAllRead"),
    rename: () => unreachable("channels.rename"),
    async softDelete(actor, channelId) {
      expect(actor).toEqual(OWNER);
      recorded.softDeleted.push(channelId);
      return true;
    },
    direct: () => unreachable("channels.direct"),
    signalChannelBusy: () => unreachable("channels.signalChannelBusy"),
    signalWork: () => unreachable("channels.signalWork"),
    workIn: () => unreachable("channels.workIn"),

    async get(actor, channelId) {
      expect(actor).toEqual(OWNER);
      expect(channelId).toBe(CONTEXT.channelId);
      return options.channel === undefined ? CHANNEL : options.channel;
    },
    async recordActivity(actor, channelId, activity) {
      recorded.activity.push({ actor, channelId, activity });
      if (options.recordActivity) await options.recordActivity();
    },
    async signalBusy(threadId, busy) {
      recorded.busy.push({
        threadId,
        busy,
        finishedBefore: recorded.finished.length,
      });
      if (options.signalBusy) await options.signalBusy();
    },
  };

  const runTurn: TurnRunner = async (input) => {
    recorded.turns.push(input);
    if (options.runTurn) return await options.runTurn(input);
    return { replyText: "Three people are blocked." };
  };

  return {
    recorded,
    runner: createRoutineRunner({
      routineStore,
      channelStore,
      runTurn,
      mayRunDelegated: options.mayRunDelegated,
      modelNoticeForThread: options.modelNoticeForThread,
      locale: options.locale,
    }),
  };
}

const throwingTurn: TurnRunner = async () => {
  throw new Error("the model refused");
};

describe("createRoutineRunner", () => {
  test("a routine after the proxy sweep gates before the model and runs", async () => {
    const previous = proxyRunGuard.current;
    let gated = 0;
    proxyRunGuard.current = {
      gate: async () => {
        gated += 1;
        return null;
      },
      mapStream: (stream) => stream,
    } as never;
    try {
      const { runner, recorded } = harness({
        runTurn: guardedTurnRunner(async () => {
          expect(gated).toBe(1);
          return { replyText: "Three people are blocked." };
        }),
      });
      await runner.run(RUN_ID);
      expect(gated).toBe(1);
      expect(recorded.turns).toHaveLength(1);
      expect(recorded.finished[0]?.status).toBe("succeeded");
    } finally {
      proxyRunGuard.current = previous;
    }
  });

  test("a loop is reported as a success with the repeating tool, not a silent success", async () => {
    const { runner, recorded } = harness({
      runTurn: async () => ({
        replyText: "I kept getting the same issue.",
        loop: { tool: "lookup_issue", times: 3 },
      }),
    });
    await runner.run(RUN_ID);
    expect(recorded.finished[0]).toMatchObject({ status: "succeeded" });
    expect(recorded.finished[0]?.summary).toContain(
      "stopped: repeating lookup_issue",
    );
    expect(
      recorded.activity.some(({ activity }) =>
        activity.text.includes("stopped: repeating lookup_issue"),
      ),
    ).toBe(true);
  });

  test("a routine with an irrecoverable proxy ends with the sentence and no model", async () => {
    const previous = proxyRunGuard.current;
    proxyRunGuard.current = {
      gate: async () => PROXY_RUN_FAILED_SENTENCE,
      mapStream: (stream) => stream,
    } as never;
    try {
      let modelRan = false;
      const { runner, recorded } = harness({
        failures: 1,
        runTurn: guardedTurnRunner(async () => {
          modelRan = true;
          throw new Error("the model must not run");
        }),
      });
      await runner.run(RUN_ID);
      expect(modelRan).toBe(false);
      expect(recorded.finished[0]).toMatchObject({
        status: "failed",
        error: PROXY_RUN_FAILED_SENTENCE,
      });
      expect(recorded.activity[0]?.activity.text).toContain(
        PROXY_RUN_FAILED_SENTENCE,
      );
    } finally {
      proxyRunGuard.current = previous;
    }
  });

  test("a revoked delegation is stopped, disabled, and reported before a model turn", async () => {
    const { runner, recorded } = harness({
      context: { ...CONTEXT, createdByAgentId: "leader" },
      mayRunDelegated: async () => false,
    });
    await runner.run(RUN_ID);
    expect(recorded.turns).toHaveLength(0);
    expect(recorded.finished[0]?.status).toBe("skipped");
    expect(recorded.enabled[0]?.enabled).toBe(false);
    /*
     * A CODE, in both places, so the app decides what language the person reads it in. The sentence
     * itself lives in `ROUTINE_RUN_REASON_WORDS` (`shared/delegated-routine.ts`) and is translated by
     * the app; a server sentence here would be the one thing the app could not translate.
     */
    expect(recorded.finished[0]?.error).toBe(DELEGATION_REVOKED);
    expect(recorded.activity[0]?.activity.text).toBe(DELEGATION_REVOKED);
    // And that code does have words a person can read, which the app draws.
    expect(ROUTINE_RUN_REASON_WORDS[DELEGATION_REVOKED]).toContain(
      "no longer a member",
    );
  });
  test("a valid delegation runs as the member", async () => {
    const { runner, recorded } = harness({
      context: { ...CONTEXT, createdByAgentId: "leader" },
      mayRunDelegated: async (owner, leader, member) =>
        owner === CONTEXT.ownerUserId &&
        leader === "leader" &&
        member === CONTEXT.agentId,
    });
    await runner.run(RUN_ID);
    expect(recorded.turns[0]?.agentId).toBe(CONTEXT.agentId);
    expect(recorded.finished[0]?.status).toBe("succeeded");
  });
  test("runs the owner's thread and records the reply exactly once", async () => {
    const { runner, recorded } = harness({});

    await runner.run(RUN_ID);

    expect(recorded.turns).toEqual([
      {
        ownerUserId: CONTEXT.ownerUserId,
        // Carried so the turn's audit rows say a routine ran this, not that the owner did.
        routineId: CONTEXT.routineId,
        telemetry: {
          trigger: "routine",
          surface: "unknown",
          rootTaskId: RUN_ID,
        },
        agentId: CONTEXT.agentId,
        threadId: EXECUTION.threadId,
        instruction: CONTEXT.instruction,
        onHeartbeat: expect.any(Function),
      },
    ]);
    // The count, not merely that one happened: a second record would ring a second unread dot.
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.actor).toEqual(OWNER);
    expect(recorded.activity[0]?.channelId).toBe(EXECUTION.id);
    expect(recorded.activity[0]?.activity.text).toBe(
      "Three people are blocked.",
    );
    expect(recorded.activity[0]?.activity.agentId).toBe(CONTEXT.agentId);
    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "succeeded",
        error: undefined,
        summary: "Three people are blocked.",
      },
    ]);
    expect(recorded.enabled).toEqual([]);
  });

  test("a long turn refreshes the run heartbeat at most once per window", async () => {
    const { runner, recorded } = harness({
      runTurn: async (input) => {
        await input.onHeartbeat?.();
        await input.onHeartbeat?.();
        return { replyText: "ok" };
      },
    });
    await runner.run(RUN_ID);
    expect(recorded.heartbeats).toBe(1);
  });

  test("a substituted model says so before the reply and in the run's summary", async () => {
    const notice =
      "Rodou com deepseek/deepseek-v4.1-flash porque gpt-6-astra não está em nenhuma conta conectada.";
    const { runner, recorded } = harness({
      modelNoticeForThread: (threadId) => {
        expect(threadId).toBe(EXECUTION.threadId);
        return notice;
      },
      runTurn: async () => ({ replyText: "BETA11-ROTINA-OK" }),
    });

    await runner.run(RUN_ID);

    expect(recorded.activity[0]?.activity.text).toBe(
      `${notice}\n\nBETA11-ROTINA-OK`,
    );
    expect(recorded.finished[0]?.summary).toBe(notice);
  });

  test("stores one short, scrubbed paragraph from the agent's reply", async () => {
    const secret = `ghp_${"A".repeat(36)}`;
    const { runner, recorded } = harness({
      runTurn: async () => ({
        replyText: `Use ${secret} now. Then wait for the next window.`,
      }),
    });

    await runner.run(RUN_ID);

    expect(recorded.finished[0]?.summary).toBe("Use [REDACTED] now.");
    expect(recorded.finished[0]?.summary).not.toContain(secret);
  });

  test("caps the summary in code points and keeps the first sentence", async () => {
    const { runner, recorded } = harness({
      runTurn: async () => ({
        replyText: `${"a".repeat(400)}. Second sentence.`,
      }),
    });

    await runner.run(RUN_ID);

    const summary = recorded.finished[0]?.summary ?? "";
    expect(Array.from(summary)).toHaveLength(280);
    expect(summary.endsWith("…")).toBe(true);
    expect(summary).not.toContain("Second sentence");
  });

  test("records a thrown turn as a failure carrying its message", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "failed",
        error: "the model refused",
        summary: "the model refused",
      },
    ]);
  });

  test("says so once on the first failure after a success", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.activity.text).toBe(
      "This routine failed: the model refused",
    );
    expect(recorded.activity[0]?.activity.agentId).toBe(CONTEXT.agentId);
    expect(recorded.enabled).toEqual([]);
  });

  test("a Bot that cannot be reached is a code on the run and a sentence in the person's language (#603)", async () => {
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw new BotUnreachableError("QA b13 Prisma — falha", {
          cause: new Error("ENOTFOUND"),
        });
      },
      failures: 1,
      locale: "pt-BR",
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "failed",
        error: "agent_unreachable",
        summary: "agent_unreachable",
      },
    ]);
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.activity.text).toBe(
      routineAgentUnreachable("pt-BR"),
    );
    expect(recorded.activity[0]?.activity.text).not.toContain(
      "Check that it's running",
    );
  });

  test("a plan refusal is said in the origin conversation, even on a later failure (#553)", async () => {
    const refusal = new Error(
      "Claude refused this model because it isn't in this account's plan.",
    );
    Object.assign(refusal, { errorCode: "provider_model_not_in_plan" });
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw refusal;
      },
      failures: 2,
      locale: "pt-BR",
    });

    await runner.run(RUN_ID);

    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.channelId).toBe(CONTEXT.channelId);
    expect(recorded.activity[0]?.activity.text).toContain(
      "Esta rotina não rodou",
    );
    expect(recorded.activity[0]?.activity.text).toContain("plano");
  });

  test("says nothing on the second consecutive failure", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 2,
    });

    await runner.run(RUN_ID);

    expect(recorded.activity).toEqual([]);
    expect(recorded.enabled).toEqual([]);
    expect(recorded.finished).toHaveLength(1);
  });

  test("switches the routine off after ten consecutive failures", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 10,
    });

    await runner.run(RUN_ID);

    expect(recorded.enabled).toEqual([
      {
        ownerUserId: CONTEXT.ownerUserId,
        id: CONTEXT.routineId,
        enabled: false,
      },
    ]);
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.activity.text).toBe(
      "This routine has failed ten times in a row, so I have switched it off. Ask me to turn it back on when whatever it needs is working.",
    );
  });

  test("runs in a new execution conversation when the routine's old channel is gone", async () => {
    /*
     * #327: a firing no longer writes into the routine's original conversation. It creates an
     * isolated one, archived, and the run row keeps its id. A routine whose old channel was deleted
     * therefore still has somewhere to run, and does not need to be skipped.
     */
    const { runner, recorded } = harness({ channel: null });

    await runner.run(RUN_ID);

    expect(recorded.turns).toHaveLength(1);
    expect(recorded.execution).toEqual([
      { runId: RUN_ID, channelId: EXECUTION.id },
    ]);
    expect(recorded.activity[0]?.channelId).toBe(EXECUTION.id);
    expect(recorded.finished[0]?.status).toBe("succeeded");
  });

  test("does nothing at all for a run row that is gone", async () => {
    const { runner, recorded } = harness({ context: null });

    await runner.run(RUN_ID);

    expect(recorded).toEqual({
      finished: [],
      activity: [],
      enabled: [],
      execution: [],
      softDeleted: [],
      turns: [],
      heartbeats: 0,
      busy: [],
    });
  });

  test("a firing dispatched twice runs once and says one result", async () => {
    /*
     * The queue is at-least-once: a runner that died after starting, or a 202 whose answer was
     * lost, delivers the same run id again. The run row is the claim, so the second delivery must
     * not open a turn, must not write a second reply, and must not close the row again.
     */
    const { runner, recorded } = harness({});

    await runner.run(RUN_ID);
    await runner.run(RUN_ID);

    expect(recorded.turns).toHaveLength(1);
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.finished).toHaveLength(1);
    // The second delivery opened a room and dropped it; it never got as far as the turn.
    expect(recorded.execution).toHaveLength(2);
    expect(recorded.softDeleted).toEqual([EXECUTION.id]);
  });

  test("a turn that ends without a word is a success that does not pause the routine", async () => {
    /*
     * "I read it and there was nothing to report" ends as `EmptyTurnError` in the runtime, because
     * a person waiting for an answer would be owed one. A routine is the documented exception: the
     * firing ran, the ledger says succeeded, nothing is said, and the fatigue rule is not fed —
     * ten quiet mornings must not switch it off (#633, #20970).
     */
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw new EmptyTurnError();
      },
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toHaveLength(1);
    expect(recorded.finished[0]).toMatchObject({
      runId: RUN_ID,
      status: "succeeded",
    });
    const finished = recorded.finished[0]!;
    expect(finished.error).toBeUndefined();
    expect(finished.summary).toBeUndefined();
    expect(recorded.activity).toEqual([]);
    expect(recorded.enabled).toEqual([]);
  });

  test("keeps a succeeded run recorded when the channel cannot be written to", async () => {
    const { runner, recorded } = harness({
      recordActivity: async () => {
        throw new Error("that channel is gone");
      },
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "succeeded",
        error: undefined,
        summary: "Three people are blocked.",
      },
    ]);
  });

  test("keeps a failed run recorded when the notification cannot be posted", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 1,
      recordActivity: async () => {
        throw new Error("that channel is gone");
      },
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "failed",
        error: "the model refused",
        summary: "the model refused",
      },
    ]);
  });

  test("truncates a failure reason at the code-point cap without splitting an emoji", async () => {
    // 170 code points: an ASCII run long enough to push the cut (at code point 159) into the
    // middle of the run of astral emoji that follows, so the cut has to land between code points,
    // never inside one of their surrogate pairs.
    const longReason = `${"a".repeat(150)}${"\u{1F600}".repeat(20)}`;
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw new Error(longReason);
      },
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(recorded.activity).toHaveLength(1);
    const posted = recorded.activity[0]?.activity.text ?? "";
    expect(posted.startsWith("This routine failed: ")).toBe(true);
    const reasonPart = posted.slice("This routine failed: ".length);

    // Capped at MAX_NOTIFIED_REASON (160) code points: 159 kept, plus the implementation's own
    // ellipsis character — read runner.ts's `shorten` rather than assume a format here.
    expect(Array.from(reasonPart)).toHaveLength(160);
    expect(reasonPart).toBe(`${"a".repeat(150)}${"\u{1F600}".repeat(9)}…`);

    // The cut is measured in code points, not UTF-16 units, so no emoji is split into a lone
    // surrogate: the string stays well-formed and a code-point split round-trips cleanly.
    expect(reasonPart.isWellFormed()).toBe(true);
    expect(Array.from(reasonPart).join("")).toBe(reasonPart);
  });

  test("posts a thrown non-Error value with String(error)", async () => {
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw "not an Error object";
      },
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "failed",
        error: "not an Error object",
        summary: "not an Error object",
      },
    ]);
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.activity.text).toBe(
      "This routine failed: not an Error object",
    );
  });
  /*
   * The conversation reads "a routine is running" from the open run row, so the signal that says
   * it is over has to come after the row is closed. Sent before, the event would still list the
   * routine and the row would stay on screen until something else happened in the conversation.
   */
  test("shows the conversation working while it fires, and clears it after the run is closed", async () => {
    const { runner, recorded } = harness({});

    await runner.run(RUN_ID);

    expect(recorded.busy).toEqual([
      { threadId: EXECUTION.threadId, busy: true, finishedBefore: 0 },
      { threadId: EXECUTION.threadId, busy: false, finishedBefore: 1 },
    ]);
  });

  test("clears the working signal when the turn fails", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 2,
    });

    await runner.run(RUN_ID);

    expect(recorded.busy.map((signal) => signal.busy)).toEqual([true, false]);
    expect(recorded.busy.at(-1)?.finishedBefore).toBe(1);
  });

  test("still runs and records the firing when the working signal cannot be sent", async () => {
    const { runner, recorded } = harness({
      signalBusy: async () => {
        throw new Error("the socket is down");
      },
    });

    await runner.run(RUN_ID);

    expect(recorded.turns).toHaveLength(1);
    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "succeeded",
        error: undefined,
        summary: "Three people are blocked.",
      },
    ]);
  });

  test("signals the execution conversation on both ends of the firing", async () => {
    const { runner, recorded } = harness({ channel: null });

    await runner.run(RUN_ID);

    expect(recorded.busy).toEqual([
      { threadId: EXECUTION.threadId, busy: true, finishedBefore: 0 },
      { threadId: EXECUTION.threadId, busy: false, finishedBefore: 1 },
    ]);
  });
});
