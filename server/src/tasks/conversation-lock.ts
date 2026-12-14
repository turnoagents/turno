import { eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { botTasks, intelligenceChannelMappings } from "../db/schema";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Locks only a conversation, and only for the enclosing transaction. */
export async function lockTaskConversation(
  tx: Tx,
  channelId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`task-conv:${channelId}`}, 0))`,
  );
}

export async function lockTaskForPayload(
  tx: Tx,
  payload: Record<string, unknown>,
): Promise<void> {
  let channel =
    typeof payload.channelId === "string" ? payload.channelId : undefined;
  if (!channel && typeof payload.taskId === "string") {
    const [row] = await tx
      .select({ channel: botTasks.channelId })
      .from(botTasks)
      .where(eq(botTasks.id, payload.taskId))
      .limit(1);
    channel = row?.channel;
  }
  if (!channel && typeof payload.threadId === "string") {
    const [row] = await tx
      .select({ channel: intelligenceChannelMappings.channelId })
      .from(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.threadId, payload.threadId))
      .limit(1);
    channel = row?.channel;
  }
  if (channel) await lockTaskConversation(tx, channel);
}
