import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * What a conversation's runs taught the Bot, as the server records it.
 *
 * The feed is ordered by `seq` and paged. The chat asks for the whole feed it can read in one go:
 * a conversation's learning is small, and the blocks are placed by the message the run answered,
 * so a page boundary in the middle of a turn would place one run's memories in two places.
 */
export type LearningEventKind =
  | "memory.saved"
  | "memory.updated"
  | "skill.proposed"
  | "skill.created";

export type LearningEvent = {
  seq: number;
  eventId: string;
  threadId: string;
  runId: string;
  afterMessageId: string | null;
  type: LearningEventKind | string;
  version: number;
  createdAt: string;
  payload: Record<string, unknown>;
};

export const learningEventsKey = (threadId: string) =>
  ["learning-events", threadId] as const;

const PAGE = 200;
const MAX_PAGES = 5;

export function learningEventsQueryOptions(
  threadId: string,
  previous: readonly LearningEvent[] = [],
) {
  return queryOptions({
    queryKey: learningEventsKey(threadId),
    enabled: threadId.length > 0,
    /*
     * The read is driven by the turn, not by a clock: the chat asks again while a run is active and
     * once when it ends. An idle conversation, or a tab in the background, sends nothing. A remount
     * inside the stale window is already current; a later read asks only for what came after the
     * last event already in the cache and appends it, instead of downloading the feed again.
     */
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async (): Promise<LearningEvent[]> => {
      const events: LearningEvent[] = [...previous];
      let after = previous.at(-1)?.seq ?? 0;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const response = await client(
          `/api/conversations/${encodeURIComponent(threadId)}/learning-events?after=${after}&limit=${PAGE}`,
          { fallback: "Couldn't load what this conversation taught." },
        );
        const body = (await response.json()) as {
          events?: LearningEvent[];
          nextAfter?: number | null;
        };
        events.push(...(body.events ?? []));
        const next = body.nextAfter;
        if (typeof next !== "number" || next <= after) break;
        after = next;
      }
      return events;
    },
  });
}

/** A memory event's new text, or null for a skill row or a malformed payload. */
export function memoryText(event: LearningEvent): string | null {
  if (event.type !== "memory.saved" && event.type !== "memory.updated")
    return null;
  const text = event.payload.text;
  return typeof text === "string" ? text : null;
}

/** The text a memory had before the run, for the struck-through line of an update. */
export function memoryPrevious(event: LearningEvent): string | null {
  if (event.type !== "memory.updated") return null;
  const previous = event.payload.previous;
  return typeof previous === "string" ? previous : null;
}

/** The name a created skill opens by: the last segment of its key. */
export function skillName(event: LearningEvent): string | null {
  if (event.type !== "skill.created") return null;
  const name = event.payload.name;
  if (typeof name === "string" && name.trim()) return name.trim();
  const key = event.payload.skillId ?? event.payload.key;
  return typeof key === "string" && key.trim()
    ? (key.split("/").at(-1) ?? key)
    : null;
}
