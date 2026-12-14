import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { threadMessageSearch, threadMessageTime } from "../db/schema";

/**
 * Remove the derived search copy of one conversation, on the caller's transaction.
 *
 * A conversation is soft-deleted, so no foreign key fires and the copy would otherwise keep the
 * words for ever. The channel store's delete hook calls this; the local thread store deletes the
 * same rows in its own raw transaction. Keeping the Drizzle spelling here gives it one place to be
 * read and tested.
 */
export async function forgetThreadSearch(
  transaction: Pick<Database, "delete">,
  threadId: string,
): Promise<void> {
  await transaction
    .delete(threadMessageSearch)
    .where(eq(threadMessageSearch.threadId, threadId));
  /*
   * The clock sidecar is not searchable and has no text, but it names the same conversation; a
   * revoked person or a deleted channel must not leave a trail of when each message arrived (#490).
   */
  await transaction
    .delete(threadMessageTime)
    .where(eq(threadMessageTime.threadId, threadId));
}
