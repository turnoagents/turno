import { describe, expect, test } from "bun:test";
import type { AgentProfile } from "@/lib/agents/queries";
import { agentsInSidebarOrder, lastAnsweredAt } from "@/lib/agents/roster";
import type { ChannelSummary } from "@/lib/channels/queries";

/*
 * #679: the sidebar's rows — the pinned ones first, in their own order, then everyone else by when
 * it was last answered, newest on top. The clock is the one each row prints: the newest message in
 * the Bot's own conversation.
 */

function agent(
  id: string,
  overrides: Partial<AgentProfile> = {},
): AgentProfile {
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
    ...overrides,
  };
}

function conversation(
  id: string,
  agentIds: string[],
  lastMessageAt: string | null,
  overrides: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    name: id,
    agentIds,
    threadId: id,
    active: true,
    lastMessageAt,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...overrides,
  };
}

const ids = (agents: readonly AgentProfile[]) => agents.map((one) => one.id);

describe("the sidebar's order (#679)", () => {
  test("the pinned come first, in their own order, however long ago they answered", () => {
    const agents = [
      agent("ada"),
      agent("brook", { pinned: true }),
      agent("cass"),
      agent("dora", { pinned: true }),
    ];
    const channels = [
      conversation("brook-main", ["brook"], "2026-01-02T10:00:00.000Z"),
      conversation("dora-main", ["dora"], "2026-01-03T10:00:00.000Z"),
      // Not pinned, and answered after both of them.
      conversation("cass-main", ["cass"], "2026-03-01T10:00:00.000Z"),
      conversation("ada-main", ["ada"], "2026-02-01T10:00:00.000Z"),
    ];
    expect(ids(agentsInSidebarOrder(agents, channels))).toEqual([
      "brook",
      "dora",
      "cass",
      "ada",
    ]);
  });

  test("the rest go by their last answer, newest on top", () => {
    const agents = [agent("ada"), agent("brook"), agent("cass")];
    const channels = [
      conversation("ada-main", ["ada"], "2026-02-01T10:00:00.000Z"),
      conversation("brook-main", ["brook"], "2026-04-01T10:00:00.000Z"),
      conversation("cass-main", ["cass"], "2026-03-01T10:00:00.000Z"),
    ];
    expect(ids(agentsInSidebarOrder(agents, channels))).toEqual([
      "brook",
      "cass",
      "ada",
    ]);
  });

  // A Bot nobody has written to yet is not "the last one to answer": it has not answered, and a
  // row that sorts as if it had makes the list lie.
  test("a Bot with no answer sits below the ones that have one, in the roster's order", () => {
    const agents = [agent("ada"), agent("brook"), agent("cass"), agent("dora")];
    const channels = [
      conversation("ada-main", ["ada"], "2026-02-01T10:00:00.000Z"),
      conversation("cass-main", ["cass"], "2026-03-01T10:00:00.000Z"),
      // A conversation nobody has used: it has a start, but no answer.
      conversation("brook-main", ["brook"], null),
    ];
    expect(ids(agentsInSidebarOrder(agents, channels))).toEqual([
      "cass",
      "ada",
      "brook",
      "dora",
    ]);
  });

  test("equal answers keep the roster's order, so the list does not shuffle on a tie", () => {
    const agents = [agent("ada"), agent("brook"), agent("cass")];
    const at = "2026-02-01T10:00:00.000Z";
    const channels = [
      conversation("ada-main", ["ada"], at),
      conversation("brook-main", ["brook"], at),
      conversation("cass-main", ["cass"], at),
    ];
    expect(ids(agentsInSidebarOrder(agents, channels))).toEqual([
      "ada",
      "brook",
      "cass",
    ]);
  });

  test("a group conversation moves nobody: a row's time is its own conversation", () => {
    const agents = [agent("ada"), agent("brook")];
    const channels = [
      conversation("ada-main", ["ada"], "2026-02-01T10:00:00.000Z"),
      conversation("brook-main", ["brook"], "2026-01-01T10:00:00.000Z"),
      // Both are in the room, and it was used after either answered.
      conversation("standup", ["ada", "brook"], "2026-05-01T10:00:00.000Z"),
    ];
    expect(ids(agentsInSidebarOrder(agents, channels))).toEqual([
      "ada",
      "brook",
    ]);
  });

  test("a Team Bot an administrator assigned to the person leads with the pinned ones", () => {
    const agents = [
      agent("ada"),
      agent("brook", { assignedToMe: true }),
      agent("cass"),
    ];
    const channels = [
      conversation("ada-main", ["ada"], "2026-04-01T10:00:00.000Z"),
      conversation("cass-main", ["cass"], "2026-03-01T10:00:00.000Z"),
    ];
    expect(ids(agentsInSidebarOrder(agents, channels))).toEqual([
      "brook",
      "ada",
      "cass",
    ]);
  });

  test("with nothing read from the roster, the list is the roster's own order", () => {
    const agents = [
      agent("ada"),
      agent("brook", { pinned: true }),
      agent("cass"),
    ];
    expect(ids(agentsInSidebarOrder(agents, undefined))).toEqual([
      "brook",
      "ada",
      "cass",
    ]);
  });

  test("lastAnsweredAt reads only the Bot's own conversations, and the newest of them", () => {
    const channels = [
      conversation("one", ["ada"], "2026-02-01T10:00:00.000Z"),
      conversation("two", ["ada"], "2026-03-01T10:00:00.000Z"),
      conversation("old", ["ada"], "2026-01-01T10:00:00.000Z"),
      conversation("unused", ["ada"], null),
      conversation("standup", ["ada", "brook"], "2026-09-01T10:00:00.000Z"),
    ];
    expect(lastAnsweredAt("ada", channels)).toBe("2026-03-01T10:00:00.000Z");
    expect(lastAnsweredAt("nobody", channels)).toBeNull();
    expect(lastAnsweredAt("ada", undefined)).toBeNull();
  });
});
