// Ported from CopilotKit/OpenBot, #2668 (MIT).
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { localizeChannel } from "@/lib/agents/localize";
import { client, tryClient } from "@/lib/client";
import {
  readRemoteChannel,
  readRemoteChannelList,
  saveRemoteChannelList,
} from "@/lib/remote/offline-cache";
import {
  getRemoteOfflineScope,
  isRemoteComputerAsleep,
  isRemoteOnline,
} from "@/lib/remote/session";

/**
 * A channel as the browser sees it.
 *
 * `threadId` is what makes two channels with the same coworker independent conversations, and
 * `active` is false once a linked coworker has been deleted: the transcript stays readable, but
 * nothing more can be said in it.
 */
export type AgentChannel = {
  id: string;
  name: string;
  agentIds: string[];
  threadId: string;
  active: boolean;
  /**
   * ISO-8601 when something was last said here, or null for a conversation nobody has used.
   *
   * The conversation screen needs this to tell two silences apart: a new conversation with no
   * history, and one whose history this deployment cannot reach. See `channel-chat.tsx`.
   */
  lastMessageAt: string | null;
  /**
   * The last line, when the socket has said it. The roster row carries it; the open conversation
   * has no row of its own, so `use-channel-events` copies it here for the follow hook (#489).
   */
  lastMessage?: string | null;
  /** Who said that line: null for a person, an agent id for the Bot. */
  lastMessageAgentId?: string | null;
  /**
   * What this conversation is waiting on right now, oldest first. See `ChannelWork`.
   *
   * Read with the channel and replaced whole by every busy event, so a reload shows the same thing
   * the socket last said. Absent from a server that predates it, which reads as nothing.
   */
  work?: ChannelWork[];
  /**
   * Whether a turn is running in this channel right now (#489/#454).
   *
   * Mostly socket-only and transient: a person's own run is announced and never stored, so a
   * refetch drops it. The roster returns it true for a channel with `work`, which is stored, so a
   * conversation a Bot is still answering in stays lit across a reload. A headless turn — a handoff
   * hop, a relay — sets it, which is how the roster shows work the browser never streamed. The
   * conversation's own read is patched with the same signal, because a turn started on another
   * device has no local counter here.
   */
  busy?: boolean;
  /**
   * When the server read `work`, from the socket event that last set it. Absent on a fetched read.
   * Kept so an older event arriving late does not put back a list that has moved on.
   */
  workAt?: string;
  /** What the person wants out of this conversation; the agent gets it with every message. */
  goal?: string | null;
  /** Whether the goal is still being worked on or has been marked done. Absent from an older server: open. */
  goalStatus?: "open" | "done";
  /** When it was marked done, an ISO instant; null while open. */
  goalCompletedAt?: string | null;
  /** The person who marked it done (an id), or null. */
  goalCompletedBy?: string | null;
  /** That person's name, when the server says it. */
  goalCompletedByName?: string | null;
  /**
   * The Bot this conversation is the MAIN one of, or null/absent for an ordinary one (a subject, a
   * group). The server marks it, one per person and Bot (§ CHAT-MAIN), and it is the conversation
   * "+" and a Bot's row open. Absent from a server that predates it, which reads as no main.
   */
  mainAgentId?: string | null;
  /** The project this conversation is grouped under, or null/absent for none (#774/#798). */
  projectId?: string | null;
  /**
   * Set when this conversation is a customer talking to the company through WhatsApp or Telegram.
   * `windowEndsAt` is the end of Meta's 24-hour reply window, or null when it does not apply.
   * Absent from a server that predates customer channels, and on every conversation a person owns.
   */
  delivery?: {
    transport: "whatsapp" | "whatsapp_cloud" | "telegram";
    contactName: string;
    windowEndsAt: string | null;
  };
  /**
   * WHICH TURNS are behind that flag, by id, when the server named them (#454). Client-only: it is
   * built from the socket's announcements and never comes in a read, so a reload keeps nothing.
   * Empty on a server older than the field, and on any turn announced without an id — that is the
   * case the bare boolean above still covers.
   */
  busyTurns?: string[];
  /**
   * THE LAST ID-LESS ANNOUNCEMENT, kept apart from the answer (#454). `busy` is derived from this
   * and the turn set; reading `busy` back into that sum is what kept the line up after an
   * `id on → id off`. Seeded from the read (the server derives it from `work`), moved only by an
   * announcement that names no turn. Client-only, like `busyTurns`.
   */
  busyBare?: boolean;
};

/**
 * Something a conversation is waiting on that nobody's browser is running: a Bot its Bot asked,
 * answering out of sight, or a routine firing into it.
 *
 * The server reads it from the hop queue and the routine runs, so it holds for as long as the work
 * does, across reloads and replicas. `since` is when it started, for the timer a person watches.
 */
export type ChannelWork =
  | {
      kind: "turn";
      key: string;
      botId: string;
      botName: string | null;
      since: string;
      live?: true;
    }
  | {
      kind: "handoff";
      key: string;
      /** The Bot that was asked. */
      botId: string;
      /** Its name when it was asked, or null. Prefer the roster's name when the person has one. */
      botName: string | null;
      /** ISO-8601. */
      since: string;
      /**
       * What the queue says this hop is doing right now, read on the server from the row itself.
       *
       * Absent from a server older than #473, which reads as `queued`: the hop is still on the list,
       * so something is still waited for.
       */
      state?: "queued" | "working" | "failed";
    }
  | {
      kind: "routine" | "task";
      key: string;
      routineId: string;
      /** The Bot the routine runs as. */
      botId: string;
      botName: string | null;
      /** ISO-8601. */
      since: string;
    };

/** A channel plus what the roster renders about it. */
export type ChannelSummary = AgentChannel & {
  /**
   * What the conversation is called, or null: the name its owner gave it, else a few words the
   * server wrote about it. The roster falls back to `opening`, then `name`.
   */
  summary: string | null;
  /**
   * The person's first words in the conversation, as one plain line, or null. What it is called
   * until `summary` names it. Absent from a server that predates it, which reads as null.
   */
  opening?: string | null;
  lastMessage: string | null;
  lastMessageAgentId: string | null;
  /** ISO-8601. Ordering falls back to this, so a channel just created sorts to the top. */
  createdAt: string;
  /** Whether this member pinned the channel. Pinned channels sort first in the roster. */
  pinned: boolean;
  /** ISO-8601 when this member last had the channel open, or null for never. The caller's, only. */
  lastReadAt: string | null;
  /**
   * Whether this member started the conversation and so may rename it. The server's answer, which
   * it enforces too. Absent from a server that predates renaming, which reads as no.
   */
  canRename?: boolean;
  /**
   * Whether this is a task's own conversation, which holds one piece of work started from a
   * check-in. Absent from a server that predates tasks, which reads as not one.
   */
  task?: boolean;
  /**
   * The project this conversation is grouped under, or null/absent for none. Optional because a
   * server that predates projects does not send it; project pages read it as none.
   */
  projectId?: string | null;
};

export const channelKeys = {
  all: ["channels"] as const,
  list: () => ["channels", "list"] as const,
  searches: () => ["channels", "search"] as const,
  byBots: () => ["channels", "by-bot"] as const,
  byBot: (agentId: string) => ["channels", "by-bot", agentId] as const,
  /** Every channel read by id, to refetch them together. */
  details: () => ["channels", "detail"] as const,
  detail: (channelId: string) => ["channels", "detail", channelId] as const,
};

/** One page of channels, and where the next one starts. */
export type ChannelPage = {
  channels: ChannelSummary[];
  nextCursor: string | null;
};

/**
 * How long a list of conversations is taken as current. The conversation socket keeps it so: each
 * conversation's activity patches it as it happens, and a reconnect or a resync reads it again
 * (`use-channel-events.ts`), as does every change made here. Within this, a screen, a reply or an
 * avatar that mounts uses the list already read; past it, the next one to mount reads it again.
 */
export const CONVERSATION_LIST_FRESH_MS = 5 * 60_000;

/**
 * The sidebar's channels, a page at a time.
 *
 * It used to ask for every channel this person has, one row per channel-agent pair, on every render.
 * Nothing removes a channel, so somebody who talks to their Bot daily accumulates thousands and the
 * query grows monotonically for as long as they use the product.
 *
 * The pages are flattened for the caller, so the sidebar and the socket that patches it both see one
 * array in recency order and neither has to know this is paged.
 *
 * NOT READ AGAIN ON EVERY MOUNT ({@link CONVERSATION_LIST_FRESH_MS}). Everything that names a
 * conversation holds this list, and with no `staleTime` each one that mounted read every page of it
 * again.
 */
export function channelListQueryOptions() {
  return infiniteQueryOptions({
    queryKey: channelKeys.list(),
    staleTime: CONVERSATION_LIST_FRESH_MS,
    initialPageParam: "",
    queryFn: async ({ pageParam }): Promise<ChannelPage> => {
      const scope = getRemoteOfflineScope();
      if (!pageParam && scope && isRemoteComputerAsleep()) {
        const cached = await readRemoteChannelList(scope);
        return { channels: cached, nextCursor: null };
      }
      const suffix = pageParam
        ? `?cursor=${encodeURIComponent(pageParam as string)}`
        : "";
      try {
        const response = await client(`/api/channels${suffix}`, {
          fallback: "Couldn't load your conversations.",
        });
        const page = (await response.json()) as ChannelPage;
        if (!pageParam && scope && isRemoteOnline()) {
          void saveRemoteChannelList(scope, page.channels);
        }
        return page;
      } catch (error) {
        if (!pageParam && scope && !isRemoteOnline()) {
          const cached = await readRemoteChannelList(scope);
          if (cached.length > 0) {
            return { channels: cached, nextCursor: null };
          }
        }
        throw error;
      }
    },
    getNextPageParam: (page: ChannelPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels).map(localizeChannel),
  });
}

/** One message found by the conversation search. */
export type ChannelSearchResult = {
  kind: "direct" | "group";
  channelId: string;
  channelName: string;
  messageId: string;
  threadId: string | null;
  agentId: string | null;
  role: "user" | "assistant";
  /** With `[[` and `]]` around the matched words. Never HTML. */
  snippet: string;
  createdAt: string;
};

export type ChannelSearchPage = {
  results: ChannelSearchResult[];
  nextCursor: string | null;
};

export function channelSearchQueryOptions(query: string) {
  return queryOptions({
    queryKey: [...channelKeys.all, "search", query] as const,
    enabled: query.trim().length > 0,
    staleTime: 15_000,
    queryFn: async (): Promise<ChannelSearchPage> => {
      const response = await client(
        `/api/channels/search?q=${encodeURIComponent(query.trim())}&limit=20`,
        { fallback: "Couldn't search your conversations." },
      );
      return (await response.json()) as ChannelSearchPage;
    },
  });
}

/**
 * The conversation a Bot "lives" in, for this person (`GET /api/channels/:agentId/main`).
 *
 * The server creates it the first time and returns the same one afterwards, so this is a read the
 * screen may repeat, and it is the only place that decides which conversation is the main one.
 * Never prefetched for every Bot: asking for a Bot's main creates it.
 */
export function mainChannelQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: [...channelKeys.all, "main", agentId] as const,
    queryFn: async (): Promise<AgentChannel> => {
      return client(`/api/channels/${agentId}/main`, "channel", {
        fallback: "Couldn't open this conversation.",
      });
    },
    // A Bot's main does not change once made, but it must be asked at the moment it is wanted.
    staleTime: 0,
  });
}

export function channelQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: channelKeys.detail(channelId),
    queryFn: async (): Promise<AgentChannel> => {
      const scope = getRemoteOfflineScope();
      if (scope && isRemoteComputerAsleep()) {
        const cached = await readRemoteChannel(scope, channelId);
        if (cached) return cached;
      }
      try {
        return await client(`/api/channels/${channelId}`, "channel", {
          fallback: "Couldn't load this conversation.",
        });
      } catch (error) {
        if (scope && !isRemoteOnline()) {
          const cached = await readRemoteChannel(scope, channelId);
          if (cached) return cached;
        }
        throw error;
      }
    },
    select: localizeChannel,
  });
}

/**
 * What a conversation is waiting on right now, read afresh.
 *
 * A turn cut off in this browser may be one the server carries on by itself (a restart, another
 * replica). The roster's copy is a poll behind, and the notice's Carry on must not be shown over a
 * turn that is still being worked on somewhere else: the runtime's error lands the moment the stream
 * drops, and this read is what says whether the turn goes on. `null` when the read itself failed,
 * which the caller reads as "nothing known", not as "nothing there".
 */
export async function conversationWorkNow(
  channelId: string,
): Promise<ChannelWork[] | null> {
  try {
    const conversation: AgentChannel = await client(
      `/api/channels/${channelId}`,
      "channel",
      { fallback: "Couldn't load this conversation." },
    );
    return conversation.work ?? [];
  } catch {
    return null;
  }
}

/** One execution card in a Bot's main conversation (#327): a routine firing, not a message. */
export type MainRun = {
  id: string;
  kind: "routine";
  title: string;
  status: "running" | "done" | "failed" | "skipped" | "needs_you";
  summary: string | null;
  error: string | null;
  waiting: Record<string, unknown> | null;
  /** An open question from this run's execution thread, when it is waiting on an answer. */
  question: { id: string; text: string } | null;
  startedAt: string;
  finishedAt: string | null;
  executionChannelId: string;
  source: "schedule" | "schedule_late" | "run_now" | "trigger" | "task";
};

/**
 * The main conversation's executions, newest first. The card is the run row itself; the endpoint is
 * read-only and the screen polls while something is open.
 */
export function mainRunsQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: [...channelKeys.all, "main-runs", agentId] as const,
    queryFn: async (): Promise<{
      runs: MainRun[];
      nextBefore: string | null;
    }> => {
      const response = await tryClient(
        `/api/channels/${agentId}/main/runs?limit=20`,
      );
      if (!response.ok) throw new Error("Couldn't load the executions.");
      return (await response.json()) as {
        runs: MainRun[];
        nextBefore: string | null;
      };
    },
    refetchInterval: (query) =>
      query.state.data?.runs.some(
        (run) => run.status === "running" || run.status === "needs_you",
      )
        ? 5000
        : false,
  });
}
