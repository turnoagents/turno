import { describe, expect, test } from "bun:test";
import {
  flatten,
  type SearchTab,
  searchEverything,
} from "@/components/search/search-model";
import ptBR from "@/i18n/locales/pt-BR.json";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import type { ProjectSummary } from "@/lib/projects/queries";
import type {
  GlobalSearchChannel,
  GlobalSearchFile,
  GlobalSearchMemory,
  GlobalSearchRoutine,
} from "@/lib/search/queries";

const agent = (id: string, name: string): AgentProfile =>
  ({
    id,
    name,
    title: "Especialista",
    roleDescription: "",
    avatarSeed: id,
    pinned: false,
    mine: true,
  }) as AgentProfile;

const localChannel = (
  id: string,
  agentIds: string[],
  summary: string,
): ChannelSummary =>
  ({
    id,
    name: id,
    agentIds,
    summary,
    lastMessageAt: "2026-11-12T10:00:00.000Z",
    createdAt: "2026-11-01T10:00:00.000Z",
  }) as ChannelSummary;

const serverChannel = (
  id: string,
  agentIds: string[],
  summary: string,
): GlobalSearchChannel => ({
  id,
  name: id,
  summary,
  opening: null,
  agentIds,
  lastMessageAt: "2025-05-01T10:00:00.000Z",
  createdAt: "2025-05-01T09:00:00.000Z",
});

const fileHit: GlobalSearchFile = {
  id: "sha256:abcdef0123456789",
  name: "proposta-q4.pdf",
  kind: "pdf",
  mimeType: "application/pdf",
  size: 2048,
  channelId: "c-old",
  channelTitle: "Orçamento Q4",
  agentId: "atlas",
  agentName: "Atlas",
  lastSeenAt: "2026-11-10T10:00:00.000Z",
};

const routineHit: GlobalSearchRoutine = {
  id: "routine-1",
  title: "Revisão de proposta",
  instruction: "Checar pendências da proposta toda segunda",
  agentId: "atlas",
  agentName: "Atlas",
  enabled: true,
  channelId: "c-local",
  updatedAt: "2026-11-11T10:00:00.000Z",
};

const memoryHit: GlobalSearchMemory = {
  id: "mem-1",
  content: "Prefere proposta enviada em PDF antes do meio-dia.",
  agentId: "atlas",
  agentName: "Atlas",
  provenance: "conversation",
  enabled: true,
  updatedAt: "2026-11-11T12:00:00.000Z",
};

describe("global search model (#837)", () => {
  const base = {
    agents: [agent("atlas", "Atlas"), agent("iris", "Iris")],
    channels: [localChannel("c-local", ["atlas"], "Proposta atual")],
    serverChannels: [
      serverChannel("c-local", ["atlas"], "Proposta atual"),
      serverChannel(
        "c-old",
        ["atlas", "iris"],
        "Proposta antiga fora da sidebar",
      ),
    ],
    files: [fileHit],
    routines: [routineHit],
    memories: [memoryHit],
    projects: [
      {
        id: "p1",
        name: "Proposta Comercial",
        description: "Templates de proposta",
        icon: null,
      } as ProjectSummary,
    ],
  };

  test("merges local and server conversations without duplicating ids", () => {
    const results = searchEverything({
      ...base,
      query: "proposta",
      tab: "channels",
    });
    expect(results.channels.map((hit) => hit.id)).toEqual([
      "channel:c-local",
      "channel:c-old",
    ]);
    expect(results.channels[1]?.to).toEqual({
      to: "/group/$channelId",
      params: { channelId: "c-old" },
    });
  });

  test("routes files, routines and memories to their direct destinations", () => {
    const results = searchEverything({
      ...base,
      query: "proposta",
      tab: "all",
    });

    expect(results.files).toHaveLength(1);
    expect(results.files[0]?.to).toEqual({
      to: "/library",
      search: { file: fileHit.id, q: fileHit.name },
    });

    expect(results.routines).toHaveLength(1);
    expect(results.routines[0]?.to).toEqual({
      to: "/routines",
      search: { routine: routineHit.id },
    });

    expect(results.memories).toHaveLength(1);
    expect(results.memories[0]?.to).toEqual({
      to: "/knowledge/memory",
      search: { memory: memoryHit.id },
    });
  });

  test("filters strictly by each tab and preserves flatten keyboard walk order", () => {
    const allTabs: SearchTab[] = [
      "agents",
      "channels",
      "messages",
      "files",
      "routines",
      "memories",
      "projects",
    ];
    for (const tab of allTabs) {
      const results = searchEverything({
        ...base,
        query: "proposta",
        tab,
      });
      const flat = flatten(results);
      for (const hit of flat) {
        const expectedKind =
          tab === "agents"
            ? "agent"
            : tab === "channels"
              ? "channel"
              : tab === "messages"
                ? "message"
                : tab === "files"
                  ? "file"
                  : tab === "routines"
                    ? "routine"
                    : tab === "memories"
                      ? "memory"
                      : "project";
        expect(hit.kind).toBe(expectedKind);
      }
    }

    const walk = flatten(
      searchEverything({
        ...base,
        query: "proposta",
        tab: "all",
      }),
    );
    expect(walk.map((hit) => hit.kind)).toEqual([
      "channel",
      "channel",
      "file",
      "routine",
      "memory",
      "project",
    ]);
  });

  test("pt-BR translations exist for every global search tab and label", () => {
    const dict = ptBR as Record<string, string>;
    const required = [
      "All",
      "Agents",
      "Conversations",
      "Messages",
      "Files",
      "Routines",
      "Memories",
      "Projects",
      "Search agents, conversations, files, routines and memories",
      "Couldn't search your workspace.",
    ];
    for (const key of required) {
      expect(typeof dict[key]).toBe("string");
      expect(dict[key]?.trim().length).toBeGreaterThan(0);
    }
  });
});
