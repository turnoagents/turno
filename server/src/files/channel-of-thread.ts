import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  channelMemberships,
  channels,
  intelligenceChannelMappings,
} from "../db/schema";

/**
 * Which conversation a run's thread belongs to, from the point of view of one person.
 *
 * A thread is one person's view of a channel: in a shared conversation each member has their own
 * `threadId` mapping to the same `channelId`, which is why this is looked up per actor rather than
 * per conversation. The person is the one the run is for, so a Bot answering in a channel uses the
 * mapping of the member whose turn it is.
 *
 * Returns null when the thread is not in a channel at all, which is the honest answer for a run
 * started from somewhere else — a routine, a task, a handoff with no channel behind it. A caller
 * that cannot deliver a file there says so rather than guessing a channel.
 */
export async function channelOfThread(input: {
  database: Database;
  actorId: string;
  threadId: string;
}): Promise<string | null> {
  const { database, actorId, threadId } = input;
  const rows = await database
    .select({ channelId: intelligenceChannelMappings.channelId })
    .from(intelligenceChannelMappings)
    .innerJoin(channels, eq(channels.id, intelligenceChannelMappings.channelId))
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, actorId),
      ),
    )
    .where(
      and(
        eq(intelligenceChannelMappings.threadId, threadId),
        eq(intelligenceChannelMappings.userId, actorId),
        isNull(channels.deletedAt),
      ),
    )
    .limit(1);
  return rows[0]?.channelId ?? null;
}
