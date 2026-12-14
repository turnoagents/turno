import {
  type AbstractAgent,
  type BaseEvent,
  Middleware,
  type RunAgentInput,
} from "@ag-ui/client";
import { and, eq, isNull } from "drizzle-orm";
import { defer, from, type Observable, switchMap } from "rxjs";
import type { Database } from "../db/client";
import {
  channelMemberships,
  channels,
  conversationGoalGapState,
  intelligenceChannelMappings,
  users,
} from "../db/schema";

import type { GoalCriterion, GoalSubGoal } from "../../../shared/goal-gaps";

export type ConversationGoal = {
  goal: string;
  status: "open" | "done";
  completedAt: Date | null;
  /** The person's name (or e-mail), or null if they were deleted. */
  completedBy: string | null;
  /** True when the person paused auto-continuation on this goal (#704). */
  paused?: boolean;
  /** Optional acceptance criteria (#704, ported from Hermes /goal). */
  criteria?: GoalCriterion[];
  /** Optional sub-goals (#704, ported from Hermes /goal). */
  subGoals?: GoalSubGoal[];
};

export function loadConversationGoal(database: Database, actorId: string) {
  return async (threadId: string): Promise<ConversationGoal | null> => {
    const [row] = await database
      .select({
        goal: channels.goal,
        status: channels.goalStatus,
        completedAt: channels.goalCompletedAt,
        completedByName: users.name,
        completedByEmail: users.email,
        paused: conversationGoalGapState.paused,
        criteria: conversationGoalGapState.criteria,
        subGoals: conversationGoalGapState.subGoals,
      })
      .from(intelligenceChannelMappings)
      .innerJoin(
        channels,
        eq(channels.id, intelligenceChannelMappings.channelId),
      )
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, actorId),
        ),
      )
      .leftJoin(users, eq(users.id, channels.goalCompletedBy))
      .leftJoin(
        conversationGoalGapState,
        eq(conversationGoalGapState.channelId, channels.id),
      )
      .where(
        and(
          eq(intelligenceChannelMappings.threadId, threadId),
          eq(intelligenceChannelMappings.userId, actorId),
          isNull(channels.deletedAt),
        ),
      )
      .limit(1);
    if (!row?.goal) return null;
    const criteria = Array.isArray(row.criteria)
      ? (row.criteria as GoalCriterion[])
      : undefined;
    const subGoals = Array.isArray(row.subGoals)
      ? (row.subGoals as GoalSubGoal[])
      : undefined;
    return {
      goal: row.goal,
      status: row.status,
      completedAt: row.completedAt,
      completedBy: row.completedByName ?? row.completedByEmail ?? null,
      ...(row.paused ? { paused: true } : {}),
      ...(criteria && criteria.length > 0 ? { criteria } : {}),
      ...(subGoals && subGoals.length > 0 ? { subGoals } : {}),
    };
  };
}

/** The one line added to the request, with the goal's state. */
export function conversationGoalLine(goal: ConversationGoal): string {
  /*
   * The state goes with the goal so the agent does not restart work already concluded. The date is
   * the UTC day of the completion: a conversation has no timezone of its own, and an ISO day is
   * honest where a local date would be a guess.
   */
  const state =
    goal.status === "done"
      ? `concluído${goal.completedBy ? ` por ${goal.completedBy}` : ""}${
          goal.completedAt
            ? ` em ${goal.completedAt.toISOString().slice(0, 10)}`
            : ""
        }`
      : goal.paused
        ? "pausado"
        : "em andamento";
  const parts = [`Objetivo desta conversa: ${goal.goal} (${state})`];
  if (goal.criteria && goal.criteria.length > 0) {
    parts.push(
      `Critérios: ${goal.criteria.map((c) => `[${c.met ? "x" : " "}] ${c.text}`).join("; ")}`,
    );
  }
  if (goal.subGoals && goal.subGoals.length > 0) {
    parts.push(
      `Sub-objetivos: ${goal.subGoals.map((s) => `${s.title} (${s.status})`).join("; ")}`,
    );
  }
  if (goal.status === "open" && !goal.paused) {
    parts.push(
      "Ao final da resposta, inclua um bloco estruturado com `falta`, `falhou` e `assumiSemChecar`. Nunca marque o objetivo como concluído sozinho; apenas sugira.",
    );
  }
  return parts.join("\n");
}

/** Adds the goal only to the run sent to the agent, not to persisted conversation history. */
export class ConversationGoalMiddleware extends Middleware {
  constructor(
    private readonly load: (
      threadId: string,
    ) => Promise<ConversationGoal | null>,
  ) {
    super();
  }
  run(input: RunAgentInput, next: AbstractAgent): Observable<BaseEvent> {
    return defer(() => from(this.load(input.threadId))).pipe(
      switchMap((goal) => {
        if (!goal) return this.runNext(input, next);
        const messages = [...input.messages];
        const index = messages.findLastIndex(
          (message) => message.role === "user",
        );
        if (index < 0) return this.runNext(input, next);
        const message = messages[index];
        if (message?.role !== "user") return this.runNext(input, next);
        const line = conversationGoalLine(goal);
        messages[index] = {
          ...message,
          content:
            typeof message.content === "string"
              ? `${message.content}\n\n${line}`
              : [...message.content, { type: "text", text: line }],
        };
        return this.runNext({ ...input, messages }, next);
      }),
    );
  }
}
