// Ported from CopilotKit/OpenBot, #2668 (MIT).
import { subagentThreadId } from "@openbot/shared/subagent";
import { queryOptions } from "@tanstack/react-query";
import {
  HISTORY_READ_CEILING_MS,
  readShare,
  readThreadMessages,
  type StoredThread,
} from "@/lib/copilot/thread-messages";

/**
 * A subagent's steps, read from its own thread through the same route a conversation's history is.
 *
 * The thread is its owner's, so the read needs nothing new: the person who started the conversation
 * is the person the subagent ran as. While it is still working there is no result to name the thread,
 * so it is derived from the conversation and the call, as the server derived it.
 */
/** How often a working subagent's thread is read again, at the most, however many places show it. */
export const SUBAGENT_POLL_MS = 5_000;

/** The reads on their way, shared by the row, its folded line and the opened row. */
const reads = readShare();

export const subagentKeys = {
  all: ["subagents"] as const,
  /** `settled` is its own entry, so the read after it finishes is a fresh one, not the last poll. */
  steps: (
    toolCallId: string,
    parentThreadId: string | undefined,
    settled: boolean,
  ) => ["subagents", "steps", toolCallId, { parentThreadId, settled }] as const,
};

export function subagentStepsQueryOptions(input: {
  toolCallId: string;
  /** The conversation the call is in. Enough to find the thread before the result names it. */
  parentThreadId: string | undefined;
  /** The thread the result named, once there is one. */
  threadId: string | undefined;
  agentId: string;
  /** Read again while the subagent is working. */
  live: boolean;
  /** How often to read again while it works; never more often than {@link SUBAGENT_POLL_MS}. */
  every?: number;
}) {
  const { toolCallId, parentThreadId, threadId, agentId, live } = input;
  const every = Math.max(input.every ?? SUBAGENT_POLL_MS, SUBAGENT_POLL_MS);
  return queryOptions({
    queryKey: subagentKeys.steps(toolCallId, parentThreadId, !live),
    queryFn: async ({ client, queryKey }): Promise<StoredThread> => {
      const kept = client.getQueryState<StoredThread>(queryKey);
      if (
        live &&
        kept?.status === "success" &&
        kept.data?.availability === "ready" &&
        Date.now() - kept.dataUpdatedAt < every - 500
      )
        return kept.data;
      const thread =
        threadId ?? (await subagentThreadId(parentThreadId ?? "", toolCallId));
      return readThreadMessages(thread, agentId, {
        share: reads,
        fresh: !live,
        deadlineMs: HISTORY_READ_CEILING_MS,
      });
    },
    enabled: Boolean(threadId ?? parentThreadId),
    refetchInterval: live ? every : false,
    // The steps already drawn stay while the settled read arrives, so the list never blinks empty.
    placeholderData: (previous) => previous,
  });
}
