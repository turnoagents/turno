/**
 * The agent column's arrangement: the named sections and the order of the Bots, per person and per
 * workspace.
 *
 * ONE SHAPE FOR BOTH SIDES. The server stores and reconciles it; the skin draws it. The people who
 * arrange their Bots are the people who will drag one across a section boundary, so the ids and the
 * sections are the same words on both sides.
 */

export const AGENT_LIST_WORKSPACES = ["solo", "company"] as const;
export type AgentListWorkspace = (typeof AGENT_LIST_WORKSPACES)[number];

/** The server's cap on a section name, and the app's `maxLength`. */
export const AGENT_LIST_SECTION_NAME_MAX = 40;

/**
 * One named section, in the order the person put it in.
 *
 * `collapsed` is the section's own state, not the person's screen: a folded "Comercial" is folded on
 * every device they sign in from, which is what they expect from a preference they set once.
 */
export type AgentListSection = {
  id: string;
  name: string;
  collapsed: boolean;
  /** The Bots in this section, in order. A Bot is in at most one section. */
  agentIds: string[];
};

/**
 * The whole arrangement.
 *
 * `order` holds the Bots in no section — "Sem seção" — in order. The server appends a Bot it has
 * never seen here, so a newly created Bot does not disappear because the person had saved an
 * arrangement before it existed.
 */
export type AgentListPreferences = {
  workspace: AgentListWorkspace;
  sections: AgentListSection[];
  order: string[];
  /** True when the person has never saved this workspace. */
  isDefault: boolean;
};

/** What a save sends: the same shape without the server's `isDefault`. */
export type AgentListSave = Pick<
  AgentListPreferences,
  "workspace" | "sections" | "order"
>;

export function isAgentListWorkspace(
  value: unknown,
): value is AgentListWorkspace {
  return (
    typeof value === "string" &&
    (AGENT_LIST_WORKSPACES as readonly string[]).includes(value)
  );
}
