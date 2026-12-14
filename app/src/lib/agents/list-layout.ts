import type {
  AgentListPreferences,
  AgentListSection,
} from "@openbot/shared/agent-list-preferences";
import type { AgentProfile } from "./queries";

/** One heading in the agent column: a named section, or `id: null` for "Sem seção". */
export type AgentListGroup = {
  id: string | null;
  name: string;
  collapsed: boolean;
  agents: AgentProfile[];
};

/** The mutable part of the arrangement, the shape every edit returns. */
export type AgentListEdit = Pick<AgentListPreferences, "sections" | "order">;

function copy(edit: AgentListEdit): AgentListEdit {
  return {
    sections: edit.sections.map((section) => ({
      ...section,
      agentIds: [...section.agentIds],
    })),
    order: [...edit.order],
  };
}

function insertBefore(list: string[], id: string, beforeId?: string | null) {
  const before = beforeId ? list.indexOf(beforeId) : -1;
  if (before >= 0) list.splice(before, 0, id);
  else list.push(id);
}

/**
 * The list as the sidebar draws it.
 *
 * A saved arrangement wins over the roster's default order, and everything the saved arrangement
 * does not know about — a Bot created after it was saved — joins "Sem seção" at the end. Without a
 * saved arrangement, the roster order passes through untouched, which is the Pinned/Yours/Shared
 * order the skin has always drawn.
 */
export function arrangeAgentList(
  agents: readonly AgentProfile[],
  preferences: AgentListPreferences | undefined,
): AgentListGroup[] {
  if (!preferences) {
    return [{ id: null, name: "", collapsed: false, agents: [...agents] }];
  }

  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const used = new Set<string>();
  const sections: AgentListGroup[] = preferences.sections.map((section) => {
    const inSection: AgentProfile[] = [];
    for (const id of section.agentIds) {
      const agent = byId.get(id);
      if (!agent || used.has(id)) continue;
      used.add(id);
      inSection.push(agent);
    }
    return {
      id: section.id,
      name: section.name,
      collapsed: section.collapsed,
      agents: inSection,
    };
  });

  const loose: AgentProfile[] = [];
  for (const id of preferences.order) {
    const agent = byId.get(id);
    if (!agent || used.has(id)) continue;
    used.add(id);
    loose.push(agent);
  }
  for (const agent of agents) {
    if (used.has(agent.id)) continue;
    used.add(agent.id);
    loose.push(agent);
  }

  sections.push({ id: null, name: "", collapsed: false, agents: loose });
  return sections;
}

/**
 * Put a Bot in a section (or in "Sem seção" with `sectionId: null`), before `beforeId` or at the end.
 *
 * It is removed from wherever it was first, so one call is both "move out" and "move in". A target
 * section that no longer exists leaves the arrangement as it was rather than dropping the Bot.
 */
export function moveAgent(
  edit: AgentListEdit,
  agentId: string,
  sectionId: string | null,
  beforeId?: string | null,
): AgentListEdit {
  const next = copy(edit);
  for (const section of next.sections) {
    section.agentIds = section.agentIds.filter((id) => id !== agentId);
  }
  next.order = next.order.filter((id) => id !== agentId);

  if (sectionId === null) {
    insertBefore(next.order, agentId, beforeId);
    return next;
  }
  const target = next.sections.find((section) => section.id === sectionId);
  if (!target) return edit;
  insertBefore(target.agentIds, agentId, beforeId);
  return next;
}

/** Move one step inside the group it is in, for the keyboard handle and the menu. */
export function moveAgentWithinGroup(
  edit: AgentListEdit,
  group: AgentListGroup,
  agentId: string,
  direction: -1 | 1,
): AgentListEdit {
  const index = group.agents.findIndex((agent) => agent.id === agentId);
  if (index < 0) return edit;
  const target = index + direction;
  if (target < 0 || target >= group.agents.length) return edit;
  // Down moves past the next row, so it is inserted before the one after it.
  const beforeId =
    direction === 1
      ? (group.agents[target + 1]?.id ?? null)
      : (group.agents[target]?.id ?? null);
  return moveAgent(edit, agentId, group.id, beforeId);
}

/** Add a section at the end. The Bot order is untouched. */
export function addAgentSection(
  edit: AgentListEdit,
  section: AgentListSection,
): AgentListEdit {
  return {
    sections: [
      ...edit.sections,
      { ...section, agentIds: [...section.agentIds] },
    ],
    order: [...edit.order],
  };
}

export function renameAgentSection(
  edit: AgentListEdit,
  sectionId: string,
  name: string,
): AgentListEdit {
  const next = copy(edit);
  next.sections = next.sections.map((section) =>
    section.id === sectionId ? { ...section, name } : section,
  );
  return next;
}

export function setAgentSectionCollapsed(
  edit: AgentListEdit,
  sectionId: string,
  collapsed: boolean,
): AgentListEdit {
  const next = copy(edit);
  next.sections = next.sections.map((section) =>
    section.id === sectionId ? { ...section, collapsed } : section,
  );
  return next;
}

/** Move a section itself one place, so the headings can be arranged too. */
export function moveAgentSection(
  edit: AgentListEdit,
  sectionId: string,
  direction: -1 | 1,
): AgentListEdit {
  const index = edit.sections.findIndex((section) => section.id === sectionId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= edit.sections.length) return edit;
  const next = copy(edit);
  const [section] = next.sections.splice(index, 1);
  if (section) next.sections.splice(target, 0, section);
  return next;
}

/**
 * Delete a section, returning its Bots to "Sem seção" instead of deleting them.
 *
 * Their order inside the section is kept, appended after the Bots already there, which is the least
 * surprising place for them to land.
 */
export function deleteAgentSection(
  edit: AgentListEdit,
  sectionId: string,
): AgentListEdit {
  const section = edit.sections.find((candidate) => candidate.id === sectionId);
  if (!section) return edit;
  const next = copy(edit);
  next.sections = next.sections.filter(
    (candidate) => candidate.id !== sectionId,
  );
  next.order = [...next.order, ...section.agentIds];
  return next;
}

/** Whether two arrangements would save the same thing, so a drag onto the same place is a no-op. */
export function sameAgentListEdit(a: AgentListEdit, b: AgentListEdit) {
  return JSON.stringify(a) === JSON.stringify(b);
}
