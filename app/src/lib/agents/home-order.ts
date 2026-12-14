import type { ChannelSummary } from "@/lib/channels/queries";
import { mainChannelOf } from "./main-channel";
import type { AgentProfile } from "./queries";

/**
 * One row of the home page: the Bot and the conversation its tap opens.
 *
 * The conversation is the same `mainChannelOf` the tap uses (#482). A card must never show the
 * preview of one conversation and open another.
 */
export type HomeAgent = {
  agent: AgentProfile;
  /** The Bot's main conversation, when the loaded roster already holds it. */
  channel: ChannelSummary | undefined;
  /** When that conversation was last spoken in; null for one with no message. */
  at: string | null;
};

/**
 * The home page's agents in the order the cards show them (#492, ACRESCIMO-1).
 *
 * Newest message first, using the MAIN conversation that the card opens. A Bot with no main, or a
 * main nobody has written in yet, is not a conversation to order by: it goes to the end, in the
 * roster's order, with its title and no time. Ties keep the roster's order (`sort` is stable).
 */
export function homeAgentsInOrder(
  agents: readonly AgentProfile[],
  channels: readonly ChannelSummary[] | undefined,
): HomeAgent[] {
  const rows: HomeAgent[] = agents.map((agent) => {
    const channel = mainChannelOf(channels, agent.id);
    return {
      agent,
      channel,
      at: channel?.lastMessageAt ?? null,
    };
  });
  const withMessage = rows
    .filter((row): row is HomeAgent & { at: string } => row.at !== null)
    .sort((left, right) => {
      if (left.at === right.at) return 0;
      return left.at < right.at ? 1 : -1;
    });
  const withoutMessage = rows.filter((row) => row.at === null);
  return [...withMessage, ...withoutMessage];
}
