import type {
  FullAccessChatEvent,
  FullAccessMode,
  FullAccessRequestRecord,
} from "@openbot/shared/conversation-logic";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * #744 — the Full Access card's state for one conversation and one agent, as
 * GET /api/approvals/full-access/threads/:threadId?botId= answers it. The server owns every rule
 * (one open request, human-only decision, the admin's cap, the return to the previous mode); the
 * card only shows what this says and sends the person's choice.
 */
export type FullAccessState = {
  active: boolean;
  effectiveMode: FullAccessMode;
  previousMode: FullAccessMode;
  request: FullAccessRequestRecord | null;
};

export const fullAccessKeys = {
  all: ["full-access"] as const,
  conversation: (threadId: string, botId: string) =>
    ["full-access", threadId, botId] as const,
};

export const fullAccessStateOptions = (threadId: string, botId: string) =>
  queryOptions({
    queryKey: fullAccessKeys.conversation(threadId, botId),
    queryFn: async (): Promise<FullAccessState> => {
      const response = await client(
        `/api/approvals/full-access/threads/${encodeURIComponent(threadId)}?botId=${encodeURIComponent(botId)}`,
        { fallback: "Couldn't read Full Access for this conversation." },
      );
      return response.json();
    },
    // The live event patches this; the read is for opening the conversation and for a missed event.
    staleTime: 30_000,
  });

/** The person's choice on a pending request. */
export function decideFullAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      requestId: string;
      decision: "allow" | "deny";
      threadId: string;
      botId: string;
    }) => {
      const response = await client(
        `/api/approvals/full-access/${encodeURIComponent(variables.requestId)}/decision`,
        {
          method: "POST",
          body: { decision: variables.decision },
          fallback: "Your decision could not be saved.",
        },
      );
      return response.json();
    },
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: fullAccessKeys.conversation(
          variables.threadId,
          variables.botId,
        ),
      }),
  });
}

/** "End now": back to the mode the conversation had before. */
export function endFullAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { threadId: string; botId: string }) => {
      const response = await client(
        `/api/approvals/full-access/threads/${encodeURIComponent(variables.threadId)}/end`,
        {
          method: "POST",
          body: { botId: variables.botId },
          fallback: "Couldn't end Full Access.",
        },
      );
      return response.json();
    },
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: fullAccessKeys.conversation(
            variables.threadId,
            variables.botId,
          ),
        }),
        // The composer's mode chip reads the approval preferences.
        queryClient.invalidateQueries({ queryKey: ["approvals"] }),
      ]),
  });
}

/**
 * A live `conversation.full_access` event, written straight into the conversation's state so the
 * card appears the moment the agent asks, then read again to settle anything the event did not say.
 */
export function applyFullAccessEvent(
  queryClient: QueryClient,
  event: FullAccessChatEvent,
) {
  const key = fullAccessKeys.conversation(event.threadId, event.botId);
  queryClient.setQueryData(key, (held: FullAccessState | undefined) => {
    const request = event.request;
    const approved = event.state === "approved";
    return {
      active: approved,
      effectiveMode: approved ? "full" : request.effectiveMode,
      previousMode: request.previousMode ?? held?.previousMode ?? "auto",
      request,
    } satisfies FullAccessState;
  });
  void queryClient.invalidateQueries({ queryKey: key });
  if (event.state === "approved" || event.state === "ended")
    void queryClient.invalidateQueries({ queryKey: ["approvals"] });
}
