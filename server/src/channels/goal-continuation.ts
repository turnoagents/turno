import { parseGoalGapBlock } from "../../../shared/goal-gaps";
import type { AgentActor } from "../agents/profile-types";
import {
  createGoalGapTurnRunner,
  type PersistentGoalGapStore,
} from "./goal-gaps";

/** Marks the activities a goal continuation writes, so the hook never continues itself. */
export const GOAL_CONTINUATION_SOURCE_PREFIX = "goal-continuation:";

export type GoalActivity = {
  text: string;
  agentId: string | null;
  at: Date;
};

export type GoalContinuationChannel = {
  goal?: string | null;
  goalStatus?: "open" | "done";
  threadId: string;
};

/**
 * Runs the goal-gap loop after the real channel activity the app reports (#704).
 *
 * The app streams a Bot's turn and then posts that turn's text to
 * `POST /api/channels/:channelId/activity`. That report is the one place the server sees the final
 * text of a person's channel turn, so it is where the continuation starts: the initial turn is
 * replayed from the report, and every automatic continuation is a headless turn recorded back as
 * channel activity. A source other than the app's own report (a delivery, a routine, a handoff) is
 * never continued, and a continuation's own activity is marked so the hook cannot recurse.
 */
export function createGoalActivityContinuation(deps: {
  goalGaps: PersistentGoalGapStore;
  channelOf: (
    actor: AgentActor,
    channelId: string,
  ) => Promise<GoalContinuationChannel | null>;
  recordActivity: (
    actor: AgentActor,
    channelId: string,
    activity: GoalActivity,
    source: { id: string },
  ) => Promise<unknown>;
  runContinuationTurn: (input: {
    actor: AgentActor;
    channelId: string;
    threadId: string;
    agentId: string;
    attempt: number;
  }) => Promise<{
    assistantText: string;
    tokensUsed?: number;
    costUsd?: number;
  }>;
}) {
  /** One loop per conversation in this process; the store's CAS covers the other replicas. */
  const running = new Map<string, Promise<unknown>>();

  return async function continueGoalAfterActivity(
    actor: AgentActor,
    channelId: string,
    activity: GoalActivity,
    source?: { id?: string },
  ): Promise<void> {
    if (activity.agentId === null) return;
    const agentId = activity.agentId;
    // Only the app's own report of a channel turn; deliveries, routines and handoffs are not
    // personal turns and must not auto-continue.
    if (source !== undefined) return;
    if (!parseGoalGapBlock(activity.text)) return;
    const channel = await deps.channelOf(actor, channelId);
    if (!channel?.goal || channel.goalStatus === "done") return;

    const previous = running.get(channelId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const runner = createGoalGapTurnRunner({
          store: deps.goalGaps,
          hasOpenGoal: async () => {
            const fresh = await deps.channelOf(actor, channelId);
            return Boolean(fresh?.goal && fresh.goalStatus !== "done");
          },
        });
        await runner.runTurnWithGoalContinuation({
          channelId,
          threadId: channel.threadId,
          runAgentTurn: async (attempt) => {
            if (attempt === 0)
              return { assistantText: activity.text, tokensUsed: 0 };
            const reply = await deps.runContinuationTurn({
              actor,
              channelId,
              threadId: channel.threadId,
              agentId,
              attempt,
            });
            await deps.recordActivity(
              actor,
              channelId,
              {
                text: reply.assistantText,
                agentId,
                at: new Date(),
              },
              {
                id: `${GOAL_CONTINUATION_SOURCE_PREFIX}${channelId}:${attempt}`,
              },
            );
            return {
              assistantText: reply.assistantText,
              tokensUsed: reply.tokensUsed ?? 0,
              costUsd: reply.costUsd ?? 0,
            };
          },
        });
      });
    running.set(channelId, next);
    try {
      await next;
    } finally {
      if (running.get(channelId) === next) running.delete(channelId);
    }
  };
}
