import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  setChannelGoalMutationOptions,
  setChannelGoalStateMutationOptions,
} from "@/lib/channels/mutations";
import { channelQueryOptions } from "@/lib/channels/queries";

export const GOAL_MAX_LENGTH = 500;

export type GoalFailure = { text: string; message: string };

/**
 * THE ONLY DOOR TO THE CONVERSATION'S GOAL. It lives on the conversation (`channel.goal`), so it is
 * the same on every device and the agent receives it with each message. The chip changes at once
 * (optimistic); a refusal puts the old value back and `failure` carries the text the person typed,
 * so the popover can show why and keep their words.
 */
export function useConversationGoal(channelId: string) {
  const queryClient = useQueryClient();
  const channel = useQuery(channelQueryOptions(channelId));
  const mutation = useMutation(setChannelGoalMutationOptions(queryClient));
  const stateMutation = useMutation(
    setChannelGoalStateMutationOptions(queryClient),
  );
  const [failure, setFailure] = useState<GoalFailure | null>(null);

  const save = (next: string) => {
    const clean = next.trim().slice(0, GOAL_MAX_LENGTH);
    setFailure(null);
    mutation.mutate(
      { channelId, goal: clean || null },
      {
        onError: (error) =>
          setFailure({
            text: clean,
            message: error instanceof Error ? error.message : String(error),
          }),
      },
    );
  };

  const goal = channel.data?.goal ?? "";
  const setState = (status: "open" | "done", text?: string) => {
    const words = (text ?? goal).trim().slice(0, GOAL_MAX_LENGTH);
    if (!words) return;
    setFailure(null);
    stateMutation.mutate(
      { channelId, goal: words, status },
      {
        onError: (error) =>
          setFailure({
            text: words,
            message: error instanceof Error ? error.message : String(error),
          }),
      },
    );
  };

  return {
    goal,
    done: channel.data?.goalStatus === "done",
    completedAt: channel.data?.goalCompletedAt ?? null,
    completedByName: channel.data?.goalCompletedByName ?? null,
    conclude: (text?: string) => setState("done", text),
    reopen: () => setState("open"),
    save,
    saving: mutation.isPending || stateMutation.isPending,
    failure,
    clearFailure: () => setFailure(null),
  };
}
