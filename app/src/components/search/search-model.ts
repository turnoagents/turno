import type { LinkProps } from "@tanstack/react-router";
import { dotOrder, latestChannelWith } from "@/components/frame/sidebar-nav";
import { mainChannelOf } from "@/lib/agents/main-channel";
import type { AgentProfile } from "@/lib/agents/queries";
import { untitledLine } from "@/lib/channels/label";
import type {
  ChannelSearchResult,
  ChannelSummary,
} from "@/lib/channels/queries";
import type { ProjectSummary } from "@/lib/projects/queries";
import type {
  GlobalSearchChannel,
  GlobalSearchFile,
  GlobalSearchMemory,
  GlobalSearchRoutine,
} from "@/lib/search/queries";

/**
 * What the search window finds, as pure functions of what the app has already loaded.
 *
 * It searches the lists the sidebar already holds — the Bots, the conversations the roster has
 * loaded and the projects — rather than asking the server. That is the data there is today for
 * agents and conversations (files are not searched yet: nothing lists a person's files across
 * conversations), and it keeps the window instant. The cost, said where it is read: a conversation
 * the roster has not paged in yet is not found.
 *
 * Extended (#837): when the person types a query, server-side search results (`GET /api/search`)
 * merge in conversations beyond sidebar pagination alongside delivered files, routines and memories.
 */

export type SearchTab =
  | "all"
  | "agents"
  | "channels"
  | "messages"
  | "files"
  | "routines"
  | "memories"
  | "projects";

export type SearchHit = {
  kind:
    | "agent"
    | "channel"
    | "message"
    | "file"
    | "routine"
    | "memory"
    | "project";
  /** Unique across kinds, so a list can key on it. */
  id: string;
  name: string;
  /** What the row says under or beside the name: a title, the Bots in a conversation, a count. */
  subtitle: string;
  to: LinkProps;
  /** The agent the row stands for, for its face. */
  agentId?: string;
  /** The project's icon name, when it has one. */
  icon?: ProjectSummary["icon"];
  /** A message's excerpt, with the server's `[[ ]]` markers. */
  snippet?: string;
  /** A message's conversation participants, for the face: one Bot or the group. */
  participantIds?: string[];
  /** A message's time, for the short date on its row. */
  createdAt?: string;
};

export type SearchResults = {
  agents: SearchHit[];
  channels: SearchHit[];
  messages: SearchHit[];
  files: SearchHit[];
  routines: SearchHit[];
  memories: SearchHit[];
  projects: SearchHit[];
};

/** Lower case without accents, so "agenda" finds "Agenda" and "acao" finds "ação". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * How well `needle` matches `haystack`: 0 at the very start, 1 at the start of a later word, 2
 * anywhere else, null for no match. Lower is better, so a sort by it puts "Ada" before "Canada".
 */
export function rank(haystack: string, needle: string): number | null {
  const text = fold(haystack);
  const index = text.indexOf(needle);
  if (index < 0) return null;
  if (index === 0) return 0;
  return /[\s\-_/.@(]/.test(text[index - 1] ?? "") ? 1 : 2;
}

const best = (scores: Array<number | null>): number | null => {
  const found = scores.filter((score): score is number => score !== null);
  return found.length === 0 ? null : Math.min(...found);
};

/** The most a group shows on the "All" tab, so one long list does not push the others off screen. */
export const ALL_TAB_LIMIT = 5;
/** The most a group shows on its own tab. */
export const TAB_LIMIT = 50;

const channelLink = (channel: {
  id: string;
  agentIds: readonly string[];
}): LinkProps =>
  channel.agentIds.length > 1
    ? { to: "/group/$channelId", params: { channelId: channel.id } }
    : { to: "/channel/$channelId", params: { channelId: channel.id } };

export function searchEverything({
  query,
  tab,
  agents,
  channels,
  serverChannels = [],
  messages = [],
  files = [],
  routines = [],
  memories = [],
  projects,
}: {
  query: string;
  tab: SearchTab;
  agents: readonly AgentProfile[];
  channels: readonly ChannelSummary[];
  serverChannels?: readonly GlobalSearchChannel[];
  messages?: readonly ChannelSearchResult[];
  files?: readonly GlobalSearchFile[];
  routines?: readonly GlobalSearchRoutine[];
  memories?: readonly GlobalSearchMemory[];
  projects: readonly ProjectSummary[];
}): SearchResults {
  const needle = fold(query.trim());
  const limit = tab === "all" ? ALL_TAB_LIMIT : TAB_LIMIT;
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  const when = (channel: { lastMessageAt: string | null; createdAt: string }) =>
    channel.lastMessageAt ?? channel.createdAt;

  /* Agents: pinned and assigned first, as the sidebar lists them, then by how well the words match. */
  const agentHits = dotOrder(agents)
    .map((agent, order) => {
      const score =
        needle === ""
          ? 0
          : best([
              rank(agent.name, needle),
              rank(agent.title, needle),
              // What it does is read last: it should find a Bot, but never outrank its name.
              (() => {
                const found = rank(agent.roleDescription ?? "", needle);
                return found === null ? null : found + 3;
              })(),
            ]);
      return { agent, order, score };
    })
    .filter((entry) => entry.score !== null)
    .sort(
      (a, b) => (a.score as number) - (b.score as number) || a.order - b.order,
    )
    .slice(0, limit)
    .map(({ agent }): SearchHit => {
      // The Bot's main conversation when the roster has it, else where the last one left off.
      const latest =
        mainChannelOf(channels, agent.id) ??
        latestChannelWith(channels as ChannelSummary[], agent.id);
      return {
        kind: "agent",
        id: `agent:${agent.id}`,
        name: agent.name,
        subtitle: agent.title,
        agentId: agent.id,
        to: latest
          ? { to: "/channel/$channelId", params: { channelId: latest.id } }
          : { to: "/channel/new", search: { agent: agent.id } },
      };
    });

  /* Conversations: newest first when nothing is typed; otherwise best match, then newest. */
  const seenChannelIds = new Set<string>();
  const mergedChannels: Array<{
    channel: ChannelSummary | GlobalSearchChannel;
    fromServer: boolean;
  }> = [];
  for (const channel of channels) {
    seenChannelIds.add(channel.id);
    mergedChannels.push({ channel, fromServer: false });
  }
  if (needle !== "") {
    for (const channel of serverChannels) {
      if (seenChannelIds.has(channel.id)) continue;
      seenChannelIds.add(channel.id);
      mergedChannels.push({ channel, fromServer: true });
    }
  }

  const channelHits = mergedChannels
    .map(({ channel, fromServer }) => {
      const title =
        channel.summary ||
        untitledLine({
          opening: channel.opening,
          lastMessage: "lastMessage" in channel ? channel.lastMessage : null,
        }) ||
        channel.name;
      const who = channel.agentIds
        .map((id) => names.get(id))
        .filter((name): name is string => Boolean(name));
      const matchedScore =
        needle === ""
          ? 0
          : best([
              rank(title, needle),
              ...who.map((name) => {
                const found = rank(name, needle);
                return found === null ? null : found + 1;
              }),
            ]);
      const score = matchedScore ?? (fromServer ? 2 : null);
      return { channel, title, who, score };
    })
    .filter((entry) => entry.score !== null)
    .sort(
      (a, b) =>
        (a.score as number) - (b.score as number) ||
        (when(a.channel) < when(b.channel) ? 1 : -1),
    )
    .slice(0, limit)
    .map(
      ({ channel, title, who }): SearchHit => ({
        kind: "channel",
        id: `channel:${channel.id}`,
        name: title,
        subtitle: who.join(", "),
        to: channelLink(channel),
        ...(channel.agentIds[0] ? { agentId: channel.agentIds[0] } : {}),
      }),
    );

  /* Messages are ranked by the server, which sees the text index; the window keeps that order. */
  const messageHits =
    (tab === "all" || tab === "messages") && query.trim()
      ? messages.slice(0, limit).map((message): SearchHit => {
          const conversation = channels.find(
            (candidate) => candidate.id === message.channelId,
          );
          const participants =
            conversation?.agentIds ??
            (message.agentId ? [message.agentId] : []);
          return {
            kind: "message",
            id: `message:${message.channelId}:${message.messageId}`,
            name: message.channelName,
            subtitle: message.snippet,
            snippet: message.snippet,
            participantIds: participants,
            createdAt: message.createdAt,
            to:
              message.kind === "group"
                ? {
                    to: "/group/$channelId",
                    params: { channelId: message.channelId },
                    search: { message: message.messageId },
                  }
                : {
                    to: "/channel/$channelId",
                    params: { channelId: message.channelId },
                    search: { message: message.messageId },
                  },
          };
        })
      : [];

  const fileHits =
    (tab === "all" || tab === "files") && query.trim()
      ? files.slice(0, limit).map(
          (file): SearchHit => ({
            kind: "file",
            id: `file:${file.id}`,
            name: file.name,
            subtitle: [file.agentName, file.channelTitle]
              .filter(Boolean)
              .join(" · "),
            createdAt: file.lastSeenAt,
            to: {
              to: "/library",
              search: { file: file.id, q: file.name.slice(0, 255) },
            },
          }),
        )
      : [];

  const routineHits =
    (tab === "all" || tab === "routines") && query.trim()
      ? routines.slice(0, limit).map((routine): SearchHit => {
          const title = routine.title?.trim() || routine.instruction;
          const secondary = routine.agentName
            ? routine.title?.trim()
              ? `${routine.agentName} · ${routine.instruction}`
              : routine.agentName
            : routine.title?.trim()
              ? routine.instruction
              : "";
          return {
            kind: "routine",
            id: `routine:${routine.id}`,
            name: title,
            subtitle: secondary,
            agentId: routine.agentId,
            to: {
              to: "/routines",
              search: { routine: routine.id },
            },
          };
        })
      : [];

  const memoryHits =
    (tab === "all" || tab === "memories") && query.trim()
      ? memories.slice(0, limit).map(
          (memory): SearchHit => ({
            kind: "memory",
            id: `memory:${memory.id}`,
            name: memory.content.replace(/\s+/g, " ").trim(),
            subtitle: memory.agentName ?? "",
            ...(memory.agentId ? { agentId: memory.agentId } : {}),
            createdAt: memory.updatedAt,
            to: {
              to: "/knowledge/memory",
              search: { memory: memory.id },
            },
          }),
        )
      : [];

  const projectHits = projects
    .map((project) => ({
      project,
      score:
        needle === ""
          ? 0
          : best([
              rank(project.name, needle),
              rank(project.description, needle),
            ]),
    }))
    .filter((entry) => entry.score !== null)
    .sort((a, b) => (a.score as number) - (b.score as number))
    .slice(0, limit)
    .map(
      ({ project }): SearchHit => ({
        kind: "project",
        id: `project:${project.id}`,
        name: project.name,
        subtitle: project.description,
        icon: project.icon,
        to: { to: "/projects/$projectId", params: { projectId: project.id } },
      }),
    );

  return {
    agents: tab === "all" || tab === "agents" ? agentHits : [],
    channels: tab === "all" || tab === "channels" ? channelHits : [],
    messages: messageHits,
    files: fileHits,
    routines: routineHits,
    memories: memoryHits,
    projects: tab === "all" || tab === "projects" ? projectHits : [],
  };
}

/** "ontem" or the day/month, as the search rows show a message's time. */
export function shortDate(
  value: string,
  locale: string,
  yesterday: string,
  now = new Date(),
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const then = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (today.getTime() - then.getTime() === 86_400_000) return yesterday;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

/** Every hit in the order the window draws them, which is the order the arrow keys walk. */
export function flatten(results: SearchResults): SearchHit[] {
  return [
    ...results.agents,
    ...results.channels,
    ...results.messages,
    ...results.files,
    ...results.routines,
    ...results.memories,
    ...results.projects,
  ];
}
