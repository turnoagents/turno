import type { AgentProfile } from "./queries";

export const PICKED_HARNESS_AGENT_ID = "picked-harness";

/**
 * The Bot the screen leads with.
 *
 * The package's guide first: it is the agent the account met first, and a marker on the profile,
 * so importing a roster, renaming that agent or moving it down the list cannot change who gives the
 * welcome or receives a message with no recipient. A deployment whose guide was deleted (or whose
 * package has none) keeps the older rule: the picked harness, then the public fallback, then the
 * first Bot.
 */
export function defaultAgentProfile(
  agents: readonly AgentProfile[] | undefined,
  fallback?: AgentProfile,
): AgentProfile | undefined {
  return (
    agents?.find((candidate) => candidate.guide === true) ??
    agents?.find((candidate) => candidate.id === PICKED_HARNESS_AGENT_ID) ??
    fallback ??
    agents?.[0]
  );
}

export function defaultAgentId(
  agents: readonly AgentProfile[] | undefined,
): string | undefined {
  return defaultAgentProfile(agents)?.id;
}
