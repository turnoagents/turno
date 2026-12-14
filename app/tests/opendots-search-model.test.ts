import { describe, expect, test } from "bun:test";
import {
  ALL_TAB_LIMIT,
  flatten,
  fold,
  rank,
  searchEverything,
  shortDate,
} from "@/components/search/search-model";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import type { ProjectSummary } from "@/lib/projects/queries";

/**
 * What the search window finds. These are the promises a person leans on without thinking about
 * them: that an accent does not get in the way, that a Bot's name outranks a word in its job
 * description, that pinned Bots come first when nothing is typed, and that a Bot opens where the
 * last conversation left off.
 */

const agent = (id: string, name: string, over: Partial<AgentProfile> = {}) =>
  ({
    id,
    name,
    title: "",
    roleDescription: "",
    avatarSeed: id,
    pinned: false,
    mine: true,
    ...over,
  }) as AgentProfile;

const channel = (
  id: string,
  agentIds: string[],
  over: Partial<ChannelSummary> = {},
) =>
  ({
    id,
    name: id,
    agentIds,
    summary: null,
    lastMessageAt: "2026-11-10T10:00:00.000Z",
    createdAt: "2026-11-01T00:00:00.000Z",
    ...over,
  }) as ChannelSummary;

const project = (id: string, name: string, description = "") =>
  ({ id, name, description, icon: null }) as ProjectSummary;

describe("fold and rank", () => {
  test("accents and case do not matter", () => {
    expect(fold("Ação  Água")).toBe("acao  agua");
    expect(rank("Agenda da semana", "agenda")).toBe(0);
    expect(rank("Ação rápida", "acao")).toBe(0);
  });

  test("the start of a word beats the middle of one, and no match is null", () => {
    expect(rank("Ada Lovelace", "ada")).toBe(0);
    expect(rank("Dr. Ada", "ada")).toBe(1);
    expect(rank("Canada", "ada")).toBe(2);
    expect(rank("Brook", "ada")).toBeNull();
  });
});

describe("searchEverything", () => {
  const base = {
    agents: [
      agent("atlas", "Atlas", { title: "CTO", pinned: true }),
      agent("iris", "Iris", { title: "Frontend & UI/UX" }),
      agent("pixel", "Pixel", {
        title: "Frontend Dev",
        roleDescription: "Builds the atlas page",
      }),
    ],
    channels: [
      channel("c1", ["iris"], {
        summary: "Redesign of the sidebar",
        lastMessageAt: "2026-11-12T10:00:00.000Z",
      }),
      channel("c2", ["atlas", "iris"], {
        summary: "Weekly sync",
        lastMessageAt: "2026-11-14T10:00:00.000Z",
      }),
    ],
    projects: [project("p1", "Lançamento", "Plano de lançamento do app")],
  };

  test("nothing typed lists the agents pinned first, the newest conversations first, and the projects", () => {
    const found = searchEverything({ ...base, query: "", tab: "all" });
    expect(found.agents.map((hit) => hit.name)).toEqual([
      "Atlas",
      "Iris",
      "Pixel",
    ]);
    expect(found.channels.map((hit) => hit.name)).toEqual([
      "Weekly sync",
      "Redesign of the sidebar",
    ]);
    expect(found.projects.map((hit) => hit.name)).toEqual(["Lançamento"]);
  });

  test("an agent's name outranks its job description, which only finds it", () => {
    const found = searchEverything({ ...base, query: "atlas", tab: "agents" });
    expect(found.agents.map((hit) => hit.name)).toEqual(["Atlas", "Pixel"]);
  });

  test("the title finds an agent, and the subtitle of the row is that title", () => {
    const found = searchEverything({
      ...base,
      query: "frontend",
      tab: "agents",
    });
    expect(found.agents.map((hit) => hit.name).sort()).toEqual([
      "Iris",
      "Pixel",
    ]);
    expect(found.agents.find((hit) => hit.name === "Iris")?.subtitle).toBe(
      "Frontend & UI/UX",
    );
  });

  test("a conversation is found by its title and by who is in it", () => {
    const byTitle = searchEverything({
      ...base,
      query: "sidebar",
      tab: "channels",
    });
    expect(byTitle.channels.map((hit) => hit.name)).toEqual([
      "Redesign of the sidebar",
    ]);
    const byWho = searchEverything({
      ...base,
      query: "atlas",
      tab: "channels",
    });
    expect(byWho.channels.map((hit) => hit.name)).toEqual(["Weekly sync"]);
    // The row says who is in it, so the same title in two places can be told apart.
    expect(byWho.channels[0]?.subtitle).toBe("Atlas, Iris");
  });

  test("a message hit opens its conversation at the message", () => {
    const found = searchEverything({
      ...base,
      query: "projeto",
      tab: "messages",
      messages: [
        {
          kind: "direct",
          channelId: "c1",
          channelName: "Redesign of the sidebar",
          messageId: "m1",
          threadId: "thread-1",
          agentId: "iris",
          role: "user",
          snippet: "O [[projeto]] foi aprovado.",
          createdAt: "2026-11-12T10:00:00.000Z",
        },
      ],
    });
    expect(found.messages).toHaveLength(1);
    expect(found.messages[0]?.to).toEqual({
      to: "/channel/$channelId",
      params: { channelId: "c1" },
      search: { message: "m1" },
    });
    expect(found.messages[0]?.snippet).toContain("[[projeto]]");
    // The row draws the conversation's own face and the day it was said.
    expect(found.messages[0]?.participantIds).toEqual(["iris"]);
    expect(found.messages[0]?.createdAt).toBe("2026-11-12T10:00:00.000Z");
  });

  test("a group message carries the group's faces, not one author's", () => {
    const found = searchEverything({
      ...base,
      query: "semanal",
      tab: "messages",
      messages: [
        {
          kind: "group",
          channelId: "c2",
          channelName: "Weekly sync",
          messageId: "m2",
          threadId: null,
          agentId: "atlas",
          role: "assistant",
          snippet: "A [[semanal]] está pronta.",
          createdAt: "2026-11-14T10:00:00.000Z",
        },
      ],
    });
    expect(found.messages[0]?.participantIds).toEqual(["atlas", "iris"]);
    expect(found.messages[0]?.to).toEqual({
      to: "/group/$channelId",
      params: { channelId: "c2" },
      search: { message: "m2" },
    });
  });

  test("the short date says yesterday, and otherwise the day and month", () => {
    const now = new Date(2026, 10, 17, 12, 0, 0);
    expect(shortDate("2026-11-16T10:00:00", "pt-BR", "ontem", now)).toBe(
      "ontem",
    );
    expect(shortDate("2026-11-12T10:00:00", "pt-BR", "ontem", now)).toBe(
      "12/11",
    );
    expect(shortDate("2025-12-31T10:00:00", "pt-BR", "ontem", now)).toBe(
      "31/12/2025",
    );
  });

  test("a project is found without its accent", () => {
    const found = searchEverything({
      ...base,
      query: "lancamento",
      tab: "projects",
    });
    expect(found.projects.map((hit) => hit.name)).toEqual(["Lançamento"]);
  });

  test("a tab keeps to its own kind", () => {
    const only = searchEverything({ ...base, query: "", tab: "agents" });
    expect(only.channels).toEqual([]);
    expect(only.projects).toEqual([]);
    expect(only.agents.length).toBeGreaterThan(0);
  });

  test("'All' shows a few of each so one long list does not push the others away", () => {
    const many = Array.from({ length: 12 }, (_, n) =>
      agent(`a${n}`, `Agent ${n}`),
    );
    const all = searchEverything({
      ...base,
      agents: many,
      query: "agent",
      tab: "all",
    });
    expect(all.agents).toHaveLength(ALL_TAB_LIMIT);
    const own = searchEverything({
      ...base,
      agents: many,
      query: "agent",
      tab: "agents",
    });
    expect(own.agents).toHaveLength(12);
  });

  test("an agent opens where the last conversation left off, and starts one when there is none", () => {
    const found = searchEverything({ ...base, query: "", tab: "agents" });
    const iris = found.agents.find((hit) => hit.name === "Iris");
    expect(iris?.to).toEqual({
      to: "/channel/$channelId",
      params: { channelId: "c1" },
    });
    const pixel = found.agents.find((hit) => hit.name === "Pixel");
    expect(pixel?.to).toEqual({
      to: "/channel/new",
      search: { agent: "pixel" },
    });
  });

  test("a group conversation opens as a group", () => {
    const found = searchEverything({
      ...base,
      query: "weekly",
      tab: "channels",
    });
    expect(found.channels[0]?.to).toEqual({
      to: "/group/$channelId",
      params: { channelId: "c2" },
    });
  });

  test("nothing matches nothing, and the walk order is agents, conversations, projects", () => {
    expect(
      flatten(searchEverything({ ...base, query: "zzzz", tab: "all" })),
    ).toEqual([]);
    const walk = flatten(searchEverything({ ...base, query: "", tab: "all" }));
    expect(walk.map((hit) => hit.kind)).toEqual([
      "agent",
      "agent",
      "agent",
      "channel",
      "channel",
      "project",
    ]);
  });
});
