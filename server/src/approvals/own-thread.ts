/**
 * Whether a person's own chat with a Bot may approve and carry out that Bot's computer actions.
 *
 * A personal chat belongs to no channel, so it has no coordination source to check. It is theirs
 * when the thread is theirs and was started with this Bot. Shared by the approval gate and by the
 * executor that carries out an approved action, so the two agree.
 */
/** The Bot a thread was started with, for its owner. Null when the thread is not theirs or has none. */
export type ThreadAgentLookup = (
  ownerUserId: string,
  threadId: string,
) => Promise<string | null>;

/**
 * Whether a thread is this person's own conversation with this Bot. Ownership and the Bot are both
 * read from the thread itself, never from the request, so a thread of another person or another Bot
 * is refused. A lookup that throws counts as not theirs.
 */
export async function isOwnThreadOfBot(
  lookup: ThreadAgentLookup,
  ownerUserId: string,
  botId: string,
  threadId: string,
): Promise<boolean> {
  try {
    return (await lookup(ownerUserId, threadId)) === botId;
  } catch {
    return false;
  }
}
