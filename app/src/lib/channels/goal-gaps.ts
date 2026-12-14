import { queryOptions } from "@tanstack/react-query";
import type {
  GoalCriterion,
  GoalGapEvent,
  GoalSubGoal,
} from "../../../../shared/goal-gaps";
import { ClientError, tryClient } from "@/lib/client";

export const goalGapKeys = {
  state: (channelId: string) => ["channels", channelId, "goal-gaps"] as const,
};

export type GoalGapStateResponse = {
  enabled: boolean;
  paused: boolean;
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

export function goalGapStateQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: goalGapKeys.state(channelId),
    queryFn: async (): Promise<GoalGapStateResponse> => {
      const response = await tryClient(
        `/api/channels/${encodeURIComponent(channelId)}/goal/state`,
      );
      if (!response.ok)
        throw new ClientError(response.status, "goal_gap_state");
      return (await response.json()) as GoalGapStateResponse;
    },
  });
}

export async function stopGoalAutoContinuation(
  channelId: string,
): Promise<void> {
  const response = await tryClient(
    `/api/channels/${encodeURIComponent(channelId)}/goal/stop`,
    { method: "POST" },
  );
  if (!response.ok) throw new ClientError(response.status, "goal_gap_stop");
}

export async function updateGoalGapSettings(
  channelId: string,
  patch: {
    enabled?: boolean;
    paused?: boolean;
    criteria?: GoalCriterion[];
    subGoals?: GoalSubGoal[];
  },
): Promise<GoalGapStateResponse> {
  const response = await tryClient(
    `/api/channels/${encodeURIComponent(channelId)}/goal/state`,
    { method: "PATCH", body: patch },
  );
  if (!response.ok) throw new ClientError(response.status, "goal_gap_update");
  return (await response.json()) as GoalGapStateResponse;
}
