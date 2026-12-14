import type { ChannelSummary } from "@/lib/channels/queries";
import type { AgentProfile } from "./queries";

/**
 * Whether a Bot sits in the sidebar's pinned block: its own pin, and a Team Bot an administrator
 * assigned to the person. One rule, read by the roster's sections and by the sidebar's order
 * (#679), so the two never disagree about which rows lead.
 */
export function isPinnedAgent(agent: AgentProfile): boolean {
  return agent.pinned || agent.assignedToMe === true;
}

/**
 * The sections of the Bots roster, from the visible list (`agentListQueryOptions()`).
 *
 * A Bot appears in exactly one section. A Bot with something waiting on the person — a question, an
 * approval, a stalled hand-off — comes first, under Needs you: that is where the sidebar's badge
 * leads. Then Pinned, where a Team Bot an administrator assigned to the person also sits: it used to
 * be in their sidebar where they could not hide it, and the top of the roster is where that promise
 * now lives. The rest split on `mine`, never on `canManage`, which is true for an administrator on
 * everybody's Bots.
 */
export function groupRoster(
  agents: readonly AgentProfile[],
  /** How many things this Bot has waiting on the person. */
  waiting: (agentId: string) => number = () => 0,
): {
  needsYou: AgentProfile[];
  pinned: AgentProfile[];
  yours: AgentProfile[];
  shared: AgentProfile[];
} {
  const needsYou = agents.filter((agent) => waiting(agent.id) > 0);
  const quiet = agents.filter((agent) => waiting(agent.id) === 0);
  const rest = quiet.filter((agent) => !isPinnedAgent(agent));
  return {
    needsYou,
    pinned: quiet.filter(isPinnedAgent),
    yours: rest.filter((agent) => agent.mine),
    shared: rest.filter((agent) => !agent.mine),
  };
}

/**
 * When a Bot was last answered (#679): the newest message in a conversation of its own — the one
 * its row is about, not a room it shares.
 *
 * THE SAME CLOCK THE ROW PRINTS at its end, so a list sorted by this reads as sorted. A group
 * conversation counts for nobody here for the same reason: a row's time is its own conversation's,
 * and a row must not sort by a time it does not show.
 */
export function lastAnsweredAt(
  agentId: string,
  channels: readonly ChannelSummary[] | undefined,
): string | null {
  let latest: string | null = null;
  for (const channel of channels ?? []) {
    if (channel.agentIds.length !== 1 || channel.agentIds[0] !== agentId)
      continue;
    const at = channel.lastMessageAt;
    if (at === null) continue;
    if (latest === null || at > latest) latest = at;
  }
  return latest;
}

/**
 * The sidebar's rows (#679): the pinned ones first, in the order they already have, then everyone
 * else by when it was last answered, newest on top.
 *
 * THE ORDER MOVES TWICE IN A TURN AT MOST. A person's message is reported to the roster as it is
 * sent and a Bot's answer when its turn ends (`report` in channel-chat), never while the text
 * streams, so the list holds still while a Bot writes: the row of the Bot being written to has
 * already risen when the person wrote to it, and its answer keeps it there. Nothing here reads
 * `busy` — a run is a moment, and a turn that is running is not a reply.
 *
 * A Bot nobody has written to yet has no answer: it sits below the ones that have one. Ties, and
 * those without an answer, keep the roster's order — `sort` is stable here.
 */
export function agentsInSidebarOrder(
  agents: readonly AgentProfile[],
  channels: readonly ChannelSummary[] | undefined,
): AgentProfile[] {
  const pinned = agents.filter(isPinnedAgent);
  const rest = agents.filter((agent) => !isPinnedAgent(agent));
  const answered = rest
    .map((agent) => ({ agent, at: lastAnsweredAt(agent.id, channels) }))
    .filter(
      (row): row is { agent: AgentProfile; at: string } => row.at !== null,
    )
    .sort((left, right) =>
      left.at === right.at ? 0 : left.at < right.at ? 1 : -1,
    );
  const answeredIds = new Set(answered.map((row) => row.agent.id));
  return [
    ...pinned,
    ...answered.map((row) => row.agent),
    ...rest.filter((agent) => !answeredIds.has(agent.id)),
  ];
}
