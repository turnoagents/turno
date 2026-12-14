import type { ChannelSummary } from "@/lib/channels/queries";

/**
 * The conversation a Bot lives in for this person, when the roster already holds it: the one the
 * server marked as the Bot's main (§ CHAT-MAIN) and that is the person's alone with it. Absent until
 * it has been asked for once, because asking for a Bot's main is what creates it.
 *
 * It lives here rather than in the sidebar because the home page opens a Bot's main too (#482), and
 * one rule read from two places is the only way they cannot disagree about where a Bot lives.
 */
export function mainChannelOf(
  channels: readonly ChannelSummary[] | undefined,
  agentId: string,
): ChannelSummary | undefined {
  return (channels ?? []).find(
    (channel) =>
      channel.mainAgentId === agentId &&
      channel.agentIds.length === 1 &&
      channel.agentIds[0] === agentId,
  );
}
