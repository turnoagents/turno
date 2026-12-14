import type { ChannelSummary } from "./queries";

/**
 * The Bot a new conversation should start with: the one from the most recent conversation this
 * person has, or undefined when they have none.
 *
 * "Most recent" is the same order the roster uses — when something was last said, and when the
 * conversation was made for one nobody has written in yet. A group names the Bot that answered
 * last; without that, its first Bot. A conversation with no Bots at all names nobody, and the
 * caller falls back to the start of the roster.
 */
export function lastUsedAgentId(
  channels: readonly ChannelSummary[] | undefined,
): string | undefined {
  let latest: ChannelSummary | undefined;
  let at = "";
  for (const channel of channels ?? []) {
    const when = channel.lastMessageAt ?? channel.createdAt;
    if (when <= at) continue;
    latest = channel;
    at = when;
  }
  if (!latest) return undefined;
  // A group names the Bot that answered last; a relay that is not in the conversation does not
  // become the next conversation's recipient.
  const answered = latest.lastMessageAgentId;
  return answered && latest.agentIds.includes(answered)
    ? answered
    : latest.agentIds[0];
}
