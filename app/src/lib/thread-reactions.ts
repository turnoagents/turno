import { useQuery } from "@tanstack/react-query";
import { client } from "@/lib/client";
import type { ReactionGroup } from "@/lib/reactions";

/**
 * The emoji on one conversation's messages (#474), by message id.
 *
 * Read ONCE per conversation and kept while the screen is open: a reaction only changes when somebody
 * presses one, and a press already answers with the chips as they now stand, so nothing here polls.
 * A conversation left open does not need a timer to stay right.
 *
 * NO REQUEST WITHOUT A THREAD. A screen that has not resolved a conversation yet asks for nothing.
 */
export function useThreadReactions(
  threadId: string | undefined,
): ReadonlyMap<string, readonly ReactionGroup[]> {
  const { data } = useQuery({
    queryKey: ["thread-reactions", threadId],
    enabled: Boolean(threadId),
    queryFn: async (): Promise<Map<string, readonly ReactionGroup[]>> => {
      const response = await client(
        `/api/threads/${encodeURIComponent(threadId ?? "")}/reactions`,
        { fallback: "The reactions could not be loaded." },
      );
      const body = (await response.json()) as {
        reactions?: { messageId: string; reactions: ReactionGroup[] }[];
      };
      return new Map(
        (body.reactions ?? []).map((entry) => [
          entry.messageId,
          entry.reactions,
        ]),
      );
    },
  });
  return data ?? NO_REACTIONS;
}

/** One shared empty map, so a screen before its first read does not get a new one per render. */
const NO_REACTIONS: ReadonlyMap<string, readonly ReactionGroup[]> = new Map();
