import { describe, expect, test } from "bun:test";
import type { AgentListPreferences } from "@openbot/shared/agent-list-preferences";
import {
  addAgentSection,
  arrangeAgentList,
  deleteAgentSection,
  moveAgent,
  moveAgentSection,
  moveAgentWithinGroup,
  renameAgentSection,
  sameAgentListEdit,
  setAgentSectionCollapsed,
} from "@/lib/agents/list-layout";
import type { AgentProfile } from "@/lib/agents/queries";

function agent(id: string): AgentProfile {
  return {
    id,
    name: id,
    title: "",
    roleDescription: "",
    avatarSeed: id,
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
  };
}

const agents = ["a", "b", "c", "d"].map(agent);

const saved: AgentListPreferences = {
  workspace: "company",
  sections: [
    {
      id: "product",
      name: "Produto",
      collapsed: false,
      agentIds: ["b"],
    },
    {
      id: "sales",
      name: "Comercial",
      collapsed: true,
      agentIds: ["d"],
    },
  ],
  order: ["c", "a"],
  isDefault: false,
};

describe("the agent column's arrangement (#295)", () => {
  test("draws named sections and the loose agents, and puts a new agent at the end", () => {
    const groups = arrangeAgentList(agents, saved);
    expect(groups.map((group) => group.id)).toEqual(["product", "sales", null]);
    expect(groups[0]?.agents.map((item) => item.id)).toEqual(["b"]);
    expect(groups[1]?.agents.map((item) => item.id)).toEqual(["d"]);
    expect(groups[2]?.agents.map((item) => item.id)).toEqual(["c", "a"]);
    expect(groups[1]?.collapsed).toBe(true);

    // The roster grew by one; it joins Sem seção without changing the saved order.
    const grew = arrangeAgentList([...agents, agent("e")], saved);
    expect(grew[2]?.agents.map((item) => item.id)).toEqual(["c", "a", "e"]);
  });

  test("a drag moves an agent between sections and inside one, before the row it is dropped on", () => {
    const inSection = moveAgent(saved, "a", "product", "b");
    expect(inSection.sections[0]?.agentIds).toEqual(["a", "b"]);
    expect(inSection.sections[1]?.agentIds).toEqual(["d"]);
    expect(inSection.order).toEqual(["c"]);

    const backToLoose = moveAgent(saved, "d", null, "c");
    expect(backToLoose.order).toEqual(["d", "c", "a"]);
    expect(backToLoose.sections[1]?.agentIds).toEqual([]);

    const end = moveAgent(saved, "b", null);
    expect(end.order).toEqual(["c", "a", "b"]);
    expect(end.sections[0]?.agentIds).toEqual([]);
  });

  test("the keyboard moves a row up and down inside its own group", () => {
    const groups = arrangeAgentList(agents, saved);
    const product = groups[0]!;
    const inProduct = moveAgent(saved, "a", "product", "b");
    expect(moveAgentWithinGroup(inProduct, product, "a", 1)).toEqual(
      moveAgent(inProduct, "a", "product", "b"),
    );

    const loose = groups[2]!;
    const down = moveAgentWithinGroup(saved, loose, "c", 1);
    expect(down.order).toEqual(["a", "c"]);
    const up = moveAgentWithinGroup(saved, loose, "a", -1);
    expect(up.order).toEqual(["a", "c"]);
    expect(moveAgentWithinGroup(saved, loose, "c", -1)).toEqual(saved);
  });

  test("folding, renaming and moving a section are edits of the same arrangement", () => {
    expect(
      setAgentSectionCollapsed(saved, "product", true).sections[0]?.collapsed,
    ).toBe(true);
    expect(renameAgentSection(saved, "sales", "Vendas").sections[1]?.name).toBe(
      "Vendas",
    );
    expect(
      moveAgentSection(saved, "sales", -1).sections.map(
        (section) => section.id,
      ),
    ).toEqual(["sales", "product"]);
    expect(moveAgentSection(saved, "product", -1)).toEqual(saved);
  });

  test("deleting a section returns its agents to Sem seção, keeping their order", () => {
    const deleted = deleteAgentSection(saved, "product");
    expect(deleted.sections.map((section) => section.id)).toEqual(["sales"]);
    expect(deleted.order).toEqual(["c", "a", "b"]);
  });

  test("adding a section leaves the agents where they were, and an identical edit is a no-op", () => {
    const next = addAgentSection(saved, {
      id: "new",
      name: "Novo",
      collapsed: false,
      agentIds: [],
    });
    expect(next.sections.map((section) => section.id)).toEqual([
      "product",
      "sales",
      "new",
    ]);
    expect(next.order).toEqual(saved.order);
    expect(sameAgentListEdit(next, saved)).toBe(false);
    expect(sameAgentListEdit(saved, { ...saved })).toBe(true);
  });
});
