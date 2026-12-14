/**
 * Server-side goal gap checker, persistent atomic store, and turn runner (#704).
 *
 * Enforces all 8 locks on the server (never relying on prompt discipline alone):
 * 1. Max 2 auto-continuations per human message (hard cap, atomic CAS across replicas).
 * 2. Per-goal token and cost budget cap (stops at or above budget so next turn never overshoots).
 * 3. No progress (`falta` list equal or larger than previous turn, or identical signature) -> stops.
 * 4. Human dependency (approval, secret, decision, sign-in) -> stops.
 * 5. No cascade (`cascadeDepth >= 1` or routine/handoff) -> stops.
 * 6. Never auto-marks a goal "done" (only suggests).
 * 7. Explicit pause/resume, stop button (takes effect immediately, even for queued continuations),
 *    and per-conversation toggle.
 * 8. Structured continuation audit records (reason, tokens, cost, outcome).
 */

import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { conversationGoalGapState } from "../db/schema/group";
import {
  DEFAULT_GOAL_COST_CAP_USD,
  DEFAULT_GOAL_TOKEN_BUDGET,
  DEFAULT_MAX_AUTO_CONTINUATIONS,
  type GoalContinuationRecord,
  type GoalCriterion,
  type GoalGapBlock,
  type GoalGapEvent,
  type GoalStopReason,
  type GoalSubGoal,
  hasHumanDependency,
  MAX_GOAL_CASCADE_DEPTH,
  parseGoalGapBlock,
} from "../../../shared/goal-gaps";

export type GoalGapThreadState = {
  enabled: boolean;
  paused: boolean;
  stoppedByUser: boolean;
  stoppedAt: string | null;
  continuationCount: number;
  maxContinuations: number;
  tokensSpent: number;
  tokenBudget: number;
  costSpentUsd: number;
  costCapUsd: number;
  lastFalta: string[] | null;
  lastProgressSignature: string | null;
  criteria: GoalCriterion[];
  subGoals: GoalSubGoal[];
  lastEvent: GoalGapEvent | null;
  records: GoalContinuationRecord[];
};

export type GoalGapStateSnapshot = {
  enabled: boolean;
  paused: boolean;
  stoppedByUser: boolean;
  stoppedAt: string | null;
  continuationCount: number;
  maxContinuations: number;
  tokensSpent: number;
  tokenBudget: number;
  costSpentUsd: number;
  costCapUsd: number;
  criteria: GoalCriterion[];
  subGoals: GoalSubGoal[];
  lastEvent: GoalGapEvent | null;
};

export type GoalGapEvaluationResult = {
  shouldContinue: boolean;
  stopReason: GoalStopReason | null;
  event: GoalGapEvent;
  record: GoalContinuationRecord;
};

export function progressSignatureOf(falta: readonly string[]): string {
  return falta
    .map((item) => item.trim().toLowerCase())
    .sort()
    .join("|");
}

function clampMaxContinuations(value: number | undefined): number {
  const n =
    typeof value === "number" && Number.isFinite(value)
      ? Math.floor(value)
      : DEFAULT_MAX_AUTO_CONTINUATIONS;
  return Math.max(0, Math.min(n, DEFAULT_MAX_AUTO_CONTINUATIONS));
}

export function createGoalGapController(options?: {
  defaultMaxContinuations?: number;
  defaultTokenBudget?: number;
  defaultCostCapUsd?: number;
  onEvent?: (event: GoalGapEvent) => void;
  now?: () => Date;
}) {
  // Hard server cap: never allow defaultMaxContinuations above DEFAULT_MAX_AUTO_CONTINUATIONS (2).
  const defaultMax = clampMaxContinuations(options?.defaultMaxContinuations);
  const defaultTokens =
    options?.defaultTokenBudget ?? DEFAULT_GOAL_TOKEN_BUDGET;
  const defaultCost = options?.defaultCostCapUsd ?? DEFAULT_GOAL_COST_CAP_USD;
  const now = options?.now ?? (() => new Date());

  const threads = new Map<string, GoalGapThreadState>();

  function getOrCreate(threadId: string): GoalGapThreadState {
    let state = threads.get(threadId);
    if (!state) {
      state = {
        enabled: true,
        paused: false,
        stoppedByUser: false,
        stoppedAt: null,
        continuationCount: 0,
        maxContinuations: defaultMax,
        tokensSpent: 0,
        tokenBudget: defaultTokens,
        costSpentUsd: 0,
        costCapUsd: defaultCost,
        lastFalta: null,
        lastProgressSignature: null,
        criteria: [],
        subGoals: [],
        lastEvent: null,
        records: [],
      };
      threads.set(threadId, state);
    }
    return state;
  }

  function onHumanMessage(threadId: string): GoalGapThreadState {
    const state = getOrCreate(threadId);
    state.continuationCount = 0;
    state.lastFalta = null;
    state.lastProgressSignature = null;
    state.stoppedByUser = false;
    state.stoppedAt = null;
    return state;
  }

  function pause(threadId: string): GoalGapThreadState {
    const state = getOrCreate(threadId);
    state.paused = true;
    return state;
  }

  function resume(threadId: string): GoalGapThreadState {
    const state = getOrCreate(threadId);
    state.paused = false;
    state.stoppedByUser = false;
    state.stoppedAt = null;
    return state;
  }

  function stop(threadId: string): GoalGapThreadState {
    const state = getOrCreate(threadId);
    state.stoppedByUser = true;
    state.stoppedAt = now().toISOString();
    return state;
  }

  function setEnabled(threadId: string, enabled: boolean): GoalGapThreadState {
    const state = getOrCreate(threadId);
    state.enabled = enabled;
    return state;
  }

  function setBudget(
    threadId: string,
    budget: {
      tokenBudget?: number;
      costCapUsd?: number;
      maxContinuations?: number;
    },
  ): GoalGapThreadState {
    const state = getOrCreate(threadId);
    if (typeof budget.tokenBudget === "number" && budget.tokenBudget >= 0) {
      state.tokenBudget = budget.tokenBudget;
    }
    if (typeof budget.costCapUsd === "number" && budget.costCapUsd >= 0) {
      state.costCapUsd = budget.costCapUsd;
    }
    if (
      typeof budget.maxContinuations === "number" &&
      budget.maxContinuations >= 0
    ) {
      state.maxContinuations = clampMaxContinuations(budget.maxContinuations);
    }
    return state;
  }

  function setCriteria(
    threadId: string,
    criteria: GoalCriterion[],
  ): GoalGapThreadState {
    const state = getOrCreate(threadId);
    state.criteria = criteria;
    return state;
  }

  function setSubGoals(
    threadId: string,
    subGoals: GoalSubGoal[],
  ): GoalGapThreadState {
    const state = getOrCreate(threadId);
    state.subGoals = subGoals;
    return state;
  }

  function evaluateTurn(input: {
    channelId: string;
    threadId: string;
    block: GoalGapBlock;
    tokensUsed: number;
    costUsd?: number;
    cascadeDepth?: number;
    isHandoffOrRoutine?: boolean;
  }): GoalGapEvaluationResult {
    const state = getOrCreate(input.threadId);
    const tokensUsed = Math.max(0, Math.round(input.tokensUsed));
    const costUsd = Math.max(0, input.costUsd ?? 0);

    state.tokensSpent += tokensUsed;
    state.costSpentUsd = Number((state.costSpentUsd + costUsd).toFixed(6));

    const finish = (
      shouldContinue: boolean,
      stopReason: GoalStopReason | null,
      reason: string,
    ): GoalGapEvaluationResult => {
      const record: GoalContinuationRecord = {
        attempt: state.continuationCount,
        maxAttempts: state.maxContinuations,
        reason,
        tokensUsed,
        costUsd,
        outcome: shouldContinue ? "continued" : (stopReason ?? "none_pending"),
        at: now().toISOString(),
      };
      state.records.push(record);

      const event: GoalGapEvent = {
        channelId: input.channelId,
        threadId: input.threadId,
        block: input.block,
        continuationCount: state.continuationCount,
        maxContinuations: state.maxContinuations,
        continued: shouldContinue,
        stopReason,
        tokensSpent: state.tokensSpent,
        tokenBudget: state.tokenBudget,
        costSpentUsd: state.costSpentUsd,
        costCapUsd: state.costCapUsd,
        paused: state.paused,
        enabled: state.enabled,
        ...(state.criteria.length > 0 ? { criteria: state.criteria } : {}),
        ...(state.subGoals.length > 0 ? { subGoals: state.subGoals } : {}),
      };
      state.lastEvent = event;
      options?.onEvent?.(event);
      return { shouldContinue, stopReason, event, record };
    };

    if (!state.enabled)
      return finish(false, "disabled", "Auto-continuation disabled");
    if (state.paused) return finish(false, "paused", "Goal is paused");
    if (state.stoppedByUser)
      return finish(false, "stopped_by_user", "Stopped by user");
    if (
      (input.cascadeDepth ?? 0) >= MAX_GOAL_CASCADE_DEPTH ||
      input.isHandoffOrRoutine
    ) {
      return finish(false, "cascade_blocked", "Cascade depth limit reached");
    }
    if (input.block.falta.length === 0) {
      state.lastFalta = [];
      state.lastProgressSignature = "";
      return finish(false, "none_pending", "No pending gaps");
    }
    if (input.block.dependsOnHuman || hasHumanDependency(input.block.falta)) {
      return finish(
        false,
        "depends_on_human",
        "Pending item depends on human action",
      );
    }
    const sig = progressSignatureOf(input.block.falta);
    if (
      state.lastFalta !== null &&
      (input.block.falta.length >= state.lastFalta.length ||
        state.lastProgressSignature === sig)
    ) {
      return finish(false, "no_progress", "Pending list did not shrink");
    }
    // Strict >= check: reaching the budget stops BEFORE scheduling another turn that would overshoot.
    if (
      state.tokensSpent >= state.tokenBudget ||
      state.costSpentUsd >= state.costCapUsd
    ) {
      return finish(
        false,
        "budget_exceeded",
        "Goal token or cost budget reached",
      );
    }
    if (state.continuationCount >= state.maxContinuations) {
      return finish(
        false,
        "max_continuations",
        "Max auto-continuations per human message reached",
      );
    }

    state.continuationCount += 1;
    state.lastFalta = [...input.block.falta];
    state.lastProgressSignature = sig;
    return finish(
      true,
      null,
      `Auto-continuing (${state.continuationCount}/${state.maxContinuations})`,
    );
  }

  async function runWithGoalGapLoop(params: {
    channelId: string;
    threadId: string;
    cascadeDepth?: number;
    isHandoffOrRoutine?: boolean;
    runTurn: (attempt: number) => Promise<{
      block: GoalGapBlock;
      tokensUsed: number;
      costUsd?: number;
    }>;
  }): Promise<{
    calls: number;
    lastResult: GoalGapEvaluationResult;
  }> {
    let calls = 0;
    let lastResult: GoalGapEvaluationResult;
    while (true) {
      const turn = await params.runTurn(calls);
      calls += 1;
      lastResult = evaluateTurn({
        channelId: params.channelId,
        threadId: params.threadId,
        block: turn.block,
        tokensUsed: turn.tokensUsed,
        costUsd: turn.costUsd,
        cascadeDepth: params.cascadeDepth,
        isHandoffOrRoutine: params.isHandoffOrRoutine,
      });
      if (!lastResult.shouldContinue) {
        return { calls, lastResult };
      }
    }
  }

  return {
    getState: (threadId: string) => getOrCreate(threadId),
    onHumanMessage,
    pause,
    resume,
    stop,
    setEnabled,
    setBudget,
    setCriteria,
    setSubGoals,
    evaluateTurn,
    runWithGoalGapLoop,
  };
}

export type PersistentGoalGapStore = {
  getState: (channelId: string) => Promise<GoalGapStateSnapshot>;
  onHumanMessage: (channelId: string) => Promise<GoalGapStateSnapshot>;
  stop: (channelId: string) => Promise<GoalGapStateSnapshot>;
  pause: (channelId: string) => Promise<GoalGapStateSnapshot>;
  resume: (channelId: string) => Promise<GoalGapStateSnapshot>;
  updateSettings: (
    channelId: string,
    patch: {
      enabled?: boolean;
      paused?: boolean;
      criteria?: GoalCriterion[];
      subGoals?: GoalSubGoal[];
    },
  ) => Promise<GoalGapStateSnapshot>;
  /**
   * Atomically evaluates a completed turn and claims the next continuation slot
   * using compare-and-swap on `continuationCount` so two replicas racing on the same
   * conversation can never both advance past the cap of 2 (#704).
   */
  claimContinuation: (input: {
    channelId: string;
    threadId: string;
    block: GoalGapBlock;
    tokensUsed: number;
    costUsd?: number;
    cascadeDepth?: number;
    isHandoffOrRoutine?: boolean;
  }) => Promise<GoalGapEvaluationResult & { raceLost?: boolean }>;
};

function rowToSnapshot(
  row: typeof conversationGoalGapState.$inferSelect,
): GoalGapStateSnapshot {
  return {
    enabled: row.enabled,
    paused: row.paused,
    stoppedByUser: row.stoppedByUser,
    stoppedAt: row.stoppedAt ? row.stoppedAt.toISOString() : null,
    continuationCount: row.continuationCount,
    maxContinuations: clampMaxContinuations(row.maxContinuations),
    tokensSpent: row.tokensSpent,
    tokenBudget: row.tokenBudget,
    costSpentUsd: Number(row.costSpentUsd) || 0,
    costCapUsd: Number(row.costCapUsd) || DEFAULT_GOAL_COST_CAP_USD,
    criteria: (row.criteria ?? []) as GoalCriterion[],
    subGoals: (row.subGoals ?? []) as GoalSubGoal[],
    lastEvent: (row.lastEvent ?? null) as GoalGapEvent | null,
  };
}

/**
 * Persistent goal-gap state store backed by `conversation_goal_gap_state` in PostgreSQL
 * (or an atomic CAS in-memory store when `database` is omitted in unit tests).
 */
export function createPersistentGoalGapStore(options?: {
  database?: Database;
  defaultTokenBudget?: number;
  defaultCostCapUsd?: number;
  onEvent?: (event: GoalGapEvent) => void;
  now?: () => Date;
}): PersistentGoalGapStore {
  const database = options?.database;
  const now = options?.now ?? (() => new Date());
  const defaultTokens =
    options?.defaultTokenBudget ?? DEFAULT_GOAL_TOKEN_BUDGET;
  const defaultCost = options?.defaultCostCapUsd ?? DEFAULT_GOAL_COST_CAP_USD;

  if (!database) {
    // In-memory store with atomic single-slot CAS lock for concurrent race tests without Postgres.
    type MemRow = {
      enabled: boolean;
      paused: boolean;
      stoppedByUser: boolean;
      stoppedAt: Date | null;
      continuationCount: number;
      maxContinuations: number;
      tokensSpent: number;
      tokenBudget: number;
      costSpentUsd: number;
      costCapUsd: number;
      lastProgressSignature: string | null;
      lastFaltaCount: number | null;
      criteria: GoalCriterion[];
      subGoals: GoalSubGoal[];
      lastEvent: GoalGapEvent | null;
      version: number;
    };
    const rows = new Map<string, MemRow>();
    const ensure = (channelId: string): MemRow => {
      let row = rows.get(channelId);
      if (!row) {
        row = {
          enabled: true,
          paused: false,
          stoppedByUser: false,
          stoppedAt: null,
          continuationCount: 0,
          maxContinuations: DEFAULT_MAX_AUTO_CONTINUATIONS,
          tokensSpent: 0,
          tokenBudget: defaultTokens,
          costSpentUsd: 0,
          costCapUsd: defaultCost,
          lastProgressSignature: null,
          lastFaltaCount: null,
          criteria: [],
          subGoals: [],
          lastEvent: null,
          version: 0,
        };
        rows.set(channelId, row);
      }
      return row;
    };
    const snap = (row: MemRow): GoalGapStateSnapshot => ({
      enabled: row.enabled,
      paused: row.paused,
      stoppedByUser: row.stoppedByUser,
      stoppedAt: row.stoppedAt ? row.stoppedAt.toISOString() : null,
      continuationCount: row.continuationCount,
      maxContinuations: row.maxContinuations,
      tokensSpent: row.tokensSpent,
      tokenBudget: row.tokenBudget,
      costSpentUsd: row.costSpentUsd,
      costCapUsd: row.costCapUsd,
      criteria: row.criteria,
      subGoals: row.subGoals,
      lastEvent: row.lastEvent,
    });

    return {
      async getState(channelId) {
        return snap(ensure(channelId));
      },
      async onHumanMessage(channelId) {
        const row = ensure(channelId);
        row.continuationCount = 0;
        row.lastFaltaCount = null;
        row.lastProgressSignature = null;
        row.stoppedByUser = false;
        row.stoppedAt = null;
        row.version += 1;
        return snap(row);
      },
      async stop(channelId) {
        const row = ensure(channelId);
        row.stoppedByUser = true;
        row.stoppedAt = now();
        row.version += 1;
        return snap(row);
      },
      async pause(channelId) {
        const row = ensure(channelId);
        row.paused = true;
        row.version += 1;
        return snap(row);
      },
      async resume(channelId) {
        const row = ensure(channelId);
        row.paused = false;
        row.stoppedByUser = false;
        row.stoppedAt = null;
        row.version += 1;
        return snap(row);
      },
      async updateSettings(channelId, patch) {
        const row = ensure(channelId);
        if (typeof patch.enabled === "boolean") row.enabled = patch.enabled;
        if (typeof patch.paused === "boolean") {
          row.paused = patch.paused;
          if (!patch.paused) {
            row.stoppedByUser = false;
            row.stoppedAt = null;
          }
        }
        if (Array.isArray(patch.criteria)) row.criteria = patch.criteria;
        if (Array.isArray(patch.subGoals)) row.subGoals = patch.subGoals;
        row.version += 1;
        return snap(row);
      },
      async claimContinuation(input) {
        const row = ensure(input.channelId);
        const expectedCount = row.continuationCount;
        const expectedVersion = row.version;
        const tokensUsed = Math.max(0, Math.round(input.tokensUsed));
        const costUsd = Math.max(0, input.costUsd ?? 0);

        // Simulate async boundary to expose real races between concurrent callers.
        await Promise.resolve();

        const nextTokens = row.tokensSpent + tokensUsed;
        const nextCost = Number((row.costSpentUsd + costUsd).toFixed(6));

        const buildResult = (
          shouldContinue: boolean,
          stopReason: GoalStopReason | null,
          reason: string,
          raceLost = false,
        ) => {
          const record: GoalContinuationRecord = {
            attempt: row.continuationCount,
            maxAttempts: row.maxContinuations,
            reason,
            tokensUsed,
            costUsd,
            outcome: shouldContinue
              ? "continued"
              : (stopReason ?? "none_pending"),
            at: now().toISOString(),
          };
          const event: GoalGapEvent = {
            channelId: input.channelId,
            threadId: input.threadId,
            block: input.block,
            continuationCount: row.continuationCount,
            maxContinuations: row.maxContinuations,
            continued: shouldContinue,
            stopReason,
            tokensSpent: row.tokensSpent,
            tokenBudget: row.tokenBudget,
            costSpentUsd: row.costSpentUsd,
            costCapUsd: row.costCapUsd,
            paused: row.paused,
            enabled: row.enabled,
            ...(row.criteria.length > 0 ? { criteria: row.criteria } : {}),
            ...(row.subGoals.length > 0 ? { subGoals: row.subGoals } : {}),
          };
          row.lastEvent = event;
          options?.onEvent?.(event);
          return {
            shouldContinue,
            stopReason,
            event,
            record,
            ...(raceLost ? { raceLost: true } : {}),
          };
        };

        // Atomic CAS check: if another concurrent call already mutated this row, refuse cleanly.
        if (
          row.version !== expectedVersion ||
          row.continuationCount !== expectedCount
        ) {
          return buildResult(
            false,
            "max_continuations",
            "Concurrent continuation already claimed",
            true,
          );
        }

        row.tokensSpent = nextTokens;
        row.costSpentUsd = nextCost;

        if (!row.enabled)
          return buildResult(false, "disabled", "Auto-continuation disabled");
        if (row.paused) return buildResult(false, "paused", "Goal is paused");
        if (row.stoppedByUser)
          return buildResult(false, "stopped_by_user", "Stopped by user");
        if (
          (input.cascadeDepth ?? 0) >= MAX_GOAL_CASCADE_DEPTH ||
          input.isHandoffOrRoutine
        ) {
          return buildResult(
            false,
            "cascade_blocked",
            "Cascade depth limit reached",
          );
        }
        if (input.block.falta.length === 0) {
          row.lastFaltaCount = 0;
          row.lastProgressSignature = "";
          return buildResult(false, "none_pending", "No pending gaps");
        }
        if (
          input.block.dependsOnHuman ||
          hasHumanDependency(input.block.falta)
        ) {
          return buildResult(
            false,
            "depends_on_human",
            "Pending item depends on human action",
          );
        }
        const sig = progressSignatureOf(input.block.falta);
        if (
          row.lastFaltaCount !== null &&
          (input.block.falta.length >= row.lastFaltaCount ||
            row.lastProgressSignature === sig)
        ) {
          return buildResult(
            false,
            "no_progress",
            "Pending list did not shrink",
          );
        }
        if (
          row.tokensSpent >= row.tokenBudget ||
          row.costSpentUsd >= row.costCapUsd
        ) {
          return buildResult(
            false,
            "budget_exceeded",
            "Goal token or cost budget reached",
          );
        }
        if (row.continuationCount >= row.maxContinuations) {
          return buildResult(
            false,
            "max_continuations",
            "Max auto-continuations per human message reached",
          );
        }

        row.continuationCount += 1;
        row.lastFaltaCount = input.block.falta.length;
        row.lastProgressSignature = sig;
        row.version += 1;
        return buildResult(
          true,
          null,
          `Auto-continuing (${row.continuationCount}/${row.maxContinuations})`,
        );
      },
    };
  }

  // PostgreSQL-backed store with atomic UPDATE ... WHERE continuation_count = expectedCount.
  async function ensureRow(channelId: string) {
    await database!
      .insert(conversationGoalGapState)
      .values({
        channelId,
        tokenBudget: defaultTokens,
        costCapUsd: String(defaultCost),
      })
      .onConflictDoNothing();
    const [row] = await database!
      .select()
      .from(conversationGoalGapState)
      .where(eq(conversationGoalGapState.channelId, channelId))
      .limit(1);
    return row!;
  }

  return {
    async getState(channelId) {
      return rowToSnapshot(await ensureRow(channelId));
    },
    async onHumanMessage(channelId) {
      await ensureRow(channelId);
      const [updated] = await database
        .update(conversationGoalGapState)
        .set({
          continuationCount: 0,
          lastFaltaCount: null,
          lastProgressSignature: null,
          stoppedByUser: false,
          stoppedAt: null,
          updatedAt: now(),
        })
        .where(eq(conversationGoalGapState.channelId, channelId))
        .returning();
      return rowToSnapshot(updated!);
    },
    async stop(channelId) {
      await ensureRow(channelId);
      const ts = now();
      const [updated] = await database
        .update(conversationGoalGapState)
        .set({
          stoppedByUser: true,
          stoppedAt: ts,
          updatedAt: ts,
        })
        .where(eq(conversationGoalGapState.channelId, channelId))
        .returning();
      return rowToSnapshot(updated!);
    },
    async pause(channelId) {
      await ensureRow(channelId);
      const [updated] = await database
        .update(conversationGoalGapState)
        .set({ paused: true, updatedAt: now() })
        .where(eq(conversationGoalGapState.channelId, channelId))
        .returning();
      return rowToSnapshot(updated!);
    },
    async resume(channelId) {
      await ensureRow(channelId);
      const [updated] = await database
        .update(conversationGoalGapState)
        .set({
          paused: false,
          stoppedByUser: false,
          stoppedAt: null,
          updatedAt: now(),
        })
        .where(eq(conversationGoalGapState.channelId, channelId))
        .returning();
      return rowToSnapshot(updated!);
    },
    async updateSettings(channelId, patch) {
      await ensureRow(channelId);
      const [updated] = await database
        .update(conversationGoalGapState)
        .set({
          ...(typeof patch.enabled === "boolean"
            ? { enabled: patch.enabled }
            : {}),
          ...(typeof patch.paused === "boolean"
            ? {
                paused: patch.paused,
                ...(!patch.paused
                  ? { stoppedByUser: false, stoppedAt: null }
                  : {}),
              }
            : {}),
          ...(Array.isArray(patch.criteria)
            ? { criteria: patch.criteria }
            : {}),
          ...(Array.isArray(patch.subGoals)
            ? { subGoals: patch.subGoals }
            : {}),
          updatedAt: now(),
        })
        .where(eq(conversationGoalGapState.channelId, channelId))
        .returning();
      return rowToSnapshot(updated!);
    },
    async claimContinuation(input) {
      const current = await ensureRow(input.channelId);
      const tokensUsed = Math.max(0, Math.round(input.tokensUsed));
      const costUsd = Math.max(0, input.costUsd ?? 0);
      const nextTokens = current.tokensSpent + tokensUsed;
      const nextCost = Number(
        ((Number(current.costSpentUsd) || 0) + costUsd).toFixed(6),
      );
      const maxCont = clampMaxContinuations(current.maxContinuations);

      const finish = async (
        shouldContinue: boolean,
        stopReason: GoalStopReason | null,
        reason: string,
        nextCount: number,
        raceLost = false,
      ) => {
        const record: GoalContinuationRecord = {
          attempt: nextCount,
          maxAttempts: maxCont,
          reason,
          tokensUsed,
          costUsd,
          outcome: shouldContinue
            ? "continued"
            : (stopReason ?? "none_pending"),
          at: now().toISOString(),
        };
        const event: GoalGapEvent = {
          channelId: input.channelId,
          threadId: input.threadId,
          block: input.block,
          continuationCount: nextCount,
          maxContinuations: maxCont,
          continued: shouldContinue,
          stopReason,
          tokensSpent: nextTokens,
          tokenBudget: current.tokenBudget,
          costSpentUsd: nextCost,
          costCapUsd: Number(current.costCapUsd) || defaultCost,
          paused: current.paused,
          enabled: current.enabled,
          criteria: (current.criteria ?? []) as GoalCriterion[],
          subGoals: (current.subGoals ?? []) as GoalSubGoal[],
        };
        if (!shouldContinue && !raceLost) {
          await database
            .update(conversationGoalGapState)
            .set({
              tokensSpent: nextTokens,
              costSpentUsd: String(nextCost),
              lastEvent: event as unknown as Record<string, unknown>,
              updatedAt: now(),
            })
            .where(eq(conversationGoalGapState.channelId, input.channelId));
        }
        options?.onEvent?.(event);
        return {
          shouldContinue,
          stopReason,
          event,
          record,
          ...(raceLost ? { raceLost: true } : {}),
        };
      };

      if (!current.enabled)
        return finish(
          false,
          "disabled",
          "Auto-continuation disabled",
          current.continuationCount,
        );
      if (current.paused)
        return finish(
          false,
          "paused",
          "Goal is paused",
          current.continuationCount,
        );
      if (current.stoppedByUser)
        return finish(
          false,
          "stopped_by_user",
          "Stopped by user",
          current.continuationCount,
        );
      if (
        (input.cascadeDepth ?? 0) >= MAX_GOAL_CASCADE_DEPTH ||
        input.isHandoffOrRoutine
      ) {
        return finish(
          false,
          "cascade_blocked",
          "Cascade depth limit reached",
          current.continuationCount,
        );
      }
      if (input.block.falta.length === 0) {
        return finish(
          false,
          "none_pending",
          "No pending gaps",
          current.continuationCount,
        );
      }
      if (input.block.dependsOnHuman || hasHumanDependency(input.block.falta)) {
        return finish(
          false,
          "depends_on_human",
          "Pending item depends on human action",
          current.continuationCount,
        );
      }
      const sig = progressSignatureOf(input.block.falta);
      if (
        current.lastFaltaCount !== null &&
        (input.block.falta.length >= current.lastFaltaCount ||
          current.lastProgressSignature === sig)
      ) {
        return finish(
          false,
          "no_progress",
          "Pending list did not shrink",
          current.continuationCount,
        );
      }
      if (
        nextTokens >= current.tokenBudget ||
        nextCost >= (Number(current.costCapUsd) || defaultCost)
      ) {
        return finish(
          false,
          "budget_exceeded",
          "Goal token or cost budget reached",
          current.continuationCount,
        );
      }
      if (current.continuationCount >= maxCont) {
        return finish(
          false,
          "max_continuations",
          "Max auto-continuations per human message reached",
          current.continuationCount,
        );
      }

      // Atomic compare-and-swap across replicas: only ONE replica wins continuationCount -> +1.
      const nextCount = current.continuationCount + 1;
      const [claimed] = await database
        .update(conversationGoalGapState)
        .set({
          continuationCount: nextCount,
          tokensSpent: nextTokens,
          costSpentUsd: String(nextCost),
          lastFaltaCount: input.block.falta.length,
          lastProgressSignature: sig,
          updatedAt: now(),
        })
        .where(
          and(
            eq(conversationGoalGapState.channelId, input.channelId),
            eq(
              conversationGoalGapState.continuationCount,
              current.continuationCount,
            ),
            eq(conversationGoalGapState.enabled, true),
            eq(conversationGoalGapState.paused, false),
            eq(conversationGoalGapState.stoppedByUser, false),
          ),
        )
        .returning();

      if (!claimed) {
        return finish(
          false,
          "max_continuations",
          "Concurrent continuation already claimed or stopped",
          current.continuationCount,
          true,
        );
      }
      return finish(
        true,
        null,
        `Auto-continuing (${nextCount}/${maxCont})`,
        nextCount,
      );
    },
  };
}

/**
 * Real-turn runner hook that runs AFTER an agent turn completes in a conversation with an open goal (#704).
 * Reuses the same turn runner (no second scheduler), respects atomic persisted state,
 * checks `stop()` immediately even before firing an already-queued continuation, and resets on human messages.
 */
export function createGoalGapTurnRunner(deps: {
  store: PersistentGoalGapStore;
  hasOpenGoal: (channelId: string) => Promise<boolean>;
}) {
  return {
    async onHumanMessage(channelId: string) {
      return deps.store.onHumanMessage(channelId);
    },
    async runTurnWithGoalContinuation(params: {
      channelId: string;
      threadId: string;
      cascadeDepth?: number;
      isHandoffOrRoutine?: boolean;
      runAgentTurn: (attempt: number) => Promise<{
        assistantText: string;
        tokensUsed: number;
        costUsd?: number;
      }>;
    }) {
      let calls = 0;
      let lastResult: GoalGapEvaluationResult | null = null;

      while (true) {
        // Re-check goal open status and stop/pause/enabled on every iteration (#704 P2.3).
        if (calls > 0) {
          const [stillOpen, fresh] = await Promise.all([
            deps.hasOpenGoal(params.channelId),
            deps.store.getState(params.channelId),
          ]);
          if (
            !stillOpen ||
            fresh.stoppedByUser ||
            fresh.paused ||
            !fresh.enabled
          ) {
            return { calls, lastResult };
          }
        }

        const turn = await params.runAgentTurn(calls);
        calls += 1;

        const stillOpen = await deps.hasOpenGoal(params.channelId);
        if (!stillOpen) {
          return { calls, lastResult: null };
        }

        const parsed = parseGoalGapBlock(turn.assistantText);
        if (!parsed) {
          return { calls, lastResult: null };
        }

        lastResult = await deps.store.claimContinuation({
          channelId: params.channelId,
          threadId: params.threadId,
          block: parsed,
          tokensUsed: turn.tokensUsed,
          costUsd: turn.costUsd,
          cascadeDepth: params.cascadeDepth,
          isHandoffOrRoutine: params.isHandoffOrRoutine,
        });

        if (!lastResult.shouldContinue) {
          return { calls, lastResult };
        }
      }
    },
  };
}
