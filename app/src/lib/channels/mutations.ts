import {
  type InfiniteData,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import {
  type BotAttention,
  botLifecycleKeys,
} from "@/lib/bot-lifecycle/queries";
import { client, tryClient } from "@/lib/client";
import { inBackground, patchChannelRowsInCache } from "@/lib/in-background";
import { settingsKeys } from "@/lib/settings/queries";
import { type AgentChannel, type ChannelPage, channelKeys } from "./queries";

/**
 * Start a new channel with one or more coworkers.
 *
 * Deliberately not idempotent: every call creates a channel with its own thread.
 */
export function createChannelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentIds: string[]): Promise<AgentChannel> => {
      const response = await client("/api/channels", {
        method: "POST",
        body: { agentIds },
        fallback: "Couldn't start a conversation.",
      });
      return ((await response.json()) as { channel: AgentChannel }).channel;
    },
    // The conversation as the server made it, so its screen opens on it without asking again.
    onSuccess: (channel) => {
      queryClient.setQueryData(channelKeys.detail(channel.id), channel);
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
        // Creating the first starter-Bot conversation claims this person's tour on the server.
        queryClient.invalidateQueries({
          queryKey: [...settingsKeys.all, "preferences"],
        }),
      );
    },
  });
}

/**
 * A new SUBJECT with one Bot: a conversation of its own, with a name asked for first (CEO, 15/11),
 * that is not the Bot's main one. Two writes, create and then name, so a failed name leaves an
 * unnamed empty conversation, which the roster shows like any other and the person can rename.
 */
export function createSubjectMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      agentId: string;
      title: string;
    }): Promise<AgentChannel> => {
      const response = await client("/api/channels", {
        method: "POST",
        body: { agentIds: [variables.agentId] },
        fallback: "Couldn't start a conversation.",
      });
      const channel = ((await response.json()) as { channel: AgentChannel })
        .channel;
      await client(`/api/channels/${channel.id}/title`, {
        method: "PUT",
        body: { title: variables.title.trim() },
        fallback: "Couldn't name this conversation.",
      });
      return channel;
    },
    onSuccess: (channel) => {
      queryClient.setQueryData(channelKeys.detail(channel.id), channel);
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/**
 * Report the last thing said in a channel.
 *
 * The client that ran the agent already has the message before platform replay can return it; the
 * runtime exposes no run-completion hook and its run endpoint returns before the reply exists.
 *
 * Fire-and-forget on purpose: a failed preview update is a stale roster line, not a lost message.
 */
export function recordChannelActivityMutationOptions() {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      text: string;
      agentId: string | null;
      at: string;
    }) => {
      /* Still fire-and-forget: `tryClient` does not throw, and the result is not read. */
      await tryClient(`/api/channels/${variables.channelId}/activity`, {
        method: "POST",
        body: {
          agentId: variables.agentId,
          at: variables.at,
          text: variables.text,
        },
      });
    },
  });
}

/**
 * Tell the roster this channel is (or is no longer) running a turn.
 *
 * Fire-and-forget, like recorded activity: a working indicator that fails to appear or to clear is
 * worth nothing next to the run itself, and a person is never shown an error for it. The server
 * broadcasts it to the channel's members, so the row shows a working dot even on a tab that has
 * navigated elsewhere.
 *
 * A plain function, not a mutation handle: the turn it reports on outlives the screen that started
 * it, and `mutate` on an unmounted component is a no-op.
 */
export async function setChannelBusy(variables: {
  channelId: string;
  busy: boolean;
  /** The turn this is about, when this screen named one (#454). Omitted, the announcement is a boolean. */
  turnId?: string;
}) {
  await tryClient(`/api/channels/${variables.channelId}/busy`, {
    method: "POST",
    body: {
      busy: variables.busy,
      ...(variables.turnId === undefined ? {} : { turnId: variables.turnId }),
    },
  });
}

/** Pin or unpin a channel for this member. A marker, not a reorder, so no optimistic sort. */
export function setChannelPinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { channelId: string; pinned: boolean }) => {
      await client(`/api/channels/${variables.channelId}/pin`, {
        method: "PUT",
        body: { pinned: variables.pinned },
        fallback: "Couldn't pin this conversation.",
      });
    },
    onSuccess: (_done, { channelId, pinned }) => {
      patchChannelRowsInCache(queryClient, channelId, { pinned });
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/**
 * Name a conversation, or clear its name with an empty one so it goes back to its summary.
 *
 * Only the person who started it may; the server refuses anybody else, and the roster's `canRename`
 * is that same answer read ahead of time. The name is the conversation's, for every member.
 */
export function renameChannelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { channelId: string; title: string }) => {
      await client(`/api/channels/${variables.channelId}/title`, {
        method: "PUT",
        body: { title: variables.title.trim() || null },
        fallback: "Couldn't rename this conversation.",
      });
    },
    onSuccess: (_done, { channelId, title }) => {
      const name = title.trim();
      /*
       * A name given is what the row says from now on. A name cleared goes back to words only the
       * server has, so that one waits for them rather than drawing the old name again. The rows are
       * patched before the refetch starts: a write to a read after it is marked to be read again
       * takes that mark away.
       */
      if (name !== "")
        patchChannelRowsInCache(queryClient, channelId, { summary: name });
      const refresh = Promise.all([
        queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
        // A search found it by its old name, or would find it by its new one.
        queryClient.invalidateQueries({ queryKey: channelKeys.searches() }),
        queryClient.invalidateQueries({ queryKey: channelKeys.byBots() }),
      ]);
      if (name === "") return refresh;
      inBackground(refresh);
    },
  });
}

/**
 * Stamp a channel read for this member, patching the cache before the wire answers.
 *
 * Patched in onMutate rather than refetched on success: the dot must clear the instant the channel
 * opens, not a round-trip later. No rollback on failure and no roster invalidation — a mark-read
 * that did not land is a dot that returns on the next refetch, which is the truth reasserting
 * itself, and a roster refetch here would race the socket's own patches for nothing. The Bots
 * badge counts unread on the server, so once the mark lands its count is asked for again rather
 * than left lit until its next poll.
 */
export function markChannelReadMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (channelId: string) => {
      await client(`/api/channels/${channelId}/read`, {
        method: "PUT",
        fallback: "Couldn't mark this conversation as read.",
      });
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
    onMutate: (channelId) => {
      const now = new Date().toISOString();
      queryClient.setQueryData(
        channelKeys.list(),
        (data: InfiniteData<ChannelPage> | undefined) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              channels: page.channels.map((row) =>
                row.id === channelId
                  ? {
                      ...row,
                      /*
                       * The later of now and the row's own lastMessageAt: lastMessageAt comes from
                       * another clock, and a marker stamped "now" by a clock running behind it
                       * would leave the row still reading as unseen — and the dot still lit.
                       */
                      lastReadAt:
                        row.lastMessageAt && row.lastMessageAt > now
                          ? row.lastMessageAt
                          : now,
                    }
                  : row,
              ),
            })),
          },
      );
    },
  });
}

/**
 * Mark every conversation read in one request (#461). The rows and the Bots' unread counts are
 * zeroed first so the dot and the action go away at once; a refusal asks the server for both
 * again, which puts back whatever it still holds as unread.
 */
export function markAllChannelsReadMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (): Promise<{ marked: number }> =>
      client("/api/channels/read-all", {
        method: "PUT",
        fallback: "Couldn't mark your conversations as read.",
      }).then((response) => response.json()),
    onMutate: () => {
      const now = new Date().toISOString();
      queryClient.setQueryData(
        channelKeys.list(),
        (data: InfiniteData<ChannelPage> | undefined) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              channels: page.channels.map((row) => ({
                ...row,
                lastReadAt:
                  row.lastMessageAt && row.lastMessageAt > now
                    ? row.lastMessageAt
                    : now,
              })),
            })),
          },
      );
      queryClient.setQueryData(
        botLifecycleKeys.attention,
        (
          body: { bots: BotAttention[]; lastPingId: string | null } | undefined,
        ) =>
          body && {
            ...body,
            bots: body.bots.map((bot) => ({ ...bot, unread: 0 })),
          },
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: botLifecycleKeys.attention,
      });
      void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
    },
  });
}

/** Soft-delete a channel for everyone in it. The server keeps the transcript; the roster forgets. */
export function deleteChannelMutationOptions(
  queryClient: QueryClient,
  discardFailedStart = false,
) {
  return mutationOptions({
    mutationFn: async (channelId: string) => {
      await client(
        `/api/channels/${channelId}${discardFailedStart ? "?discardFailedStart=true" : ""}`,
        {
          method: "DELETE",
          fallback: "Couldn't delete this conversation.",
        },
      );
    },
    // The roster only. The open channel's detail query would refetch into the fresh 404 and
    // flash an error before the navigate-home lands; left alone, it keeps its cache and the
    // navigation happens with nothing to complain about.
    onSuccess: (_done, channelId) => {
      patchChannelRowsInCache(queryClient, channelId, null);
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
        queryClient.invalidateQueries({ queryKey: channelKeys.searches() }),
        queryClient.invalidateQueries({ queryKey: channelKeys.byBots() }),
        queryClient.invalidateQueries({ queryKey: agentKeys.lists() }),
      );
    },
  });
}

/**
 * Set or clear the conversation's goal (`null` clears). The detail is patched before the wire
 * answers so the chip changes at once; a refusal puts the old value back and the caller shows why.
 */
export function setChannelGoalMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      goal: string | null;
    }) => {
      const response = await client(
        `/api/channels/${variables.channelId}/goal`,
        {
          method: "PATCH",
          body: { goal: variables.goal },
          fallback: "Couldn't save the goal.",
        },
      );
      return (await response.json()) as { goal: string | null };
    },
    onMutate: async (variables) => {
      const key = channelKeys.detail(variables.channelId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<AgentChannel>(key);
      queryClient.setQueryData<AgentChannel>(
        key,
        (channel) => channel && { ...channel, goal: variables.goal },
      );
      return { previous };
    },
    onError: (_error, variables, context) => {
      if (context?.previous)
        queryClient.setQueryData(
          channelKeys.detail(variables.channelId),
          context.previous,
        );
    },
    onSuccess: (answer, variables) => {
      queryClient.setQueryData<AgentChannel>(
        channelKeys.detail(variables.channelId),
        (channel) => channel && { ...channel, goal: answer.goal },
      );
    },
  });
}

/**
 * Mark the conversation's goal done, or open it again. The goal's own words go along: the server
 * writes the text and the state in one go, and refuses to conclude an empty goal. Concluding twice
 * keeps the first person and moment; reopening clears both. Nothing in the conversation is touched.
 */
export function setChannelGoalStateMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      goal: string;
      status: "open" | "done";
    }) => {
      const response = await client(
        `/api/channels/${variables.channelId}/goal`,
        {
          method: "PUT",
          body: { goal: variables.goal, status: variables.status },
          fallback: "Couldn't update the goal.",
        },
      );
      return (await response.json()) as {
        goal: string | null;
        status: "open" | "done";
        completedAt: string | null;
        completedBy: string | null;
      };
    },
    onSuccess: (answer, variables) => {
      queryClient.setQueryData<AgentChannel>(
        channelKeys.detail(variables.channelId),
        (channel) =>
          channel && {
            ...channel,
            goal: answer.goal,
            goalStatus: answer.status,
            goalCompletedAt: answer.completedAt,
            goalCompletedBy: answer.completedBy,
          },
      );
      // The name comes with the next read of the conversation.
      inBackground(
        queryClient.invalidateQueries({
          queryKey: channelKeys.detail(variables.channelId),
        }),
      );
    },
  });
}

/**
 * Add one or more agents to an existing space (#743).
 *
 * Optimistically appends the new agent IDs to the channel detail and roster rows so the UI updates
 * immediately, rolling back cleanly if the server refuses the request.
 */
function addChannelAgentsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      agentIds: string[];
    }): Promise<AgentChannel> => {
      const response = await client(
        `/api/channels/${encodeURIComponent(variables.channelId)}/agents`,
        {
          method: "POST",
          body: { agentIds: variables.agentIds },
          fallback: "Couldn't add agents to this space.",
        },
      );
      return ((await response.json()) as { channel: AgentChannel }).channel;
    },
    onMutate: async ({ channelId, agentIds }) => {
      await queryClient.cancelQueries({
        queryKey: channelKeys.detail(channelId),
      });
      const previousDetail = queryClient.getQueryData<AgentChannel>(
        channelKeys.detail(channelId),
      );
      if (previousDetail) {
        const merged = Array.from(
          new Set([...previousDetail.agentIds, ...agentIds]),
        );
        queryClient.setQueryData<AgentChannel>(channelKeys.detail(channelId), {
          ...previousDetail,
          agentIds: merged,
        });
        patchChannelRowsInCache(queryClient, channelId, { agentIds: merged });
      }
      return { previousDetail };
    },
    onError: (_error, { channelId }, context) => {
      if (context?.previousDetail) {
        queryClient.setQueryData(
          channelKeys.detail(channelId),
          context.previousDetail,
        );
        patchChannelRowsInCache(queryClient, channelId, {
          agentIds: context.previousDetail.agentIds,
          name: context.previousDetail.name,
        });
      }
    },
    onSuccess: (channel) => {
      queryClient.setQueryData(channelKeys.detail(channel.id), channel);
      patchChannelRowsInCache(queryClient, channel.id, {
        agentIds: channel.agentIds,
        name: channel.name,
      });
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
        queryClient.invalidateQueries({ queryKey: channelKeys.byBots() }),
      );
    },
  });
}

/**
 * Remove an agent from an existing space (#743).
 *
 * Optimistically removes the agent ID from the channel detail and roster rows, rolling back cleanly
 * on refusal (e.g., trying to remove the last agent).
 */
function removeChannelAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      agentId: string;
    }): Promise<AgentChannel> => {
      const response = await client(
        `/api/channels/${encodeURIComponent(variables.channelId)}/agents/${encodeURIComponent(variables.agentId)}`,
        {
          method: "DELETE",
          fallback: "Couldn't remove this agent from the space.",
        },
      );
      return ((await response.json()) as { channel: AgentChannel }).channel;
    },
    onMutate: async ({ channelId, agentId }) => {
      await queryClient.cancelQueries({
        queryKey: channelKeys.detail(channelId),
      });
      const previousDetail = queryClient.getQueryData<AgentChannel>(
        channelKeys.detail(channelId),
      );
      if (previousDetail) {
        const remaining = previousDetail.agentIds.filter(
          (id) => id !== agentId,
        );
        queryClient.setQueryData<AgentChannel>(channelKeys.detail(channelId), {
          ...previousDetail,
          agentIds: remaining,
        });
        patchChannelRowsInCache(queryClient, channelId, {
          agentIds: remaining,
        });
      }
      return { previousDetail };
    },
    onError: (_error, { channelId }, context) => {
      if (context?.previousDetail) {
        queryClient.setQueryData(
          channelKeys.detail(channelId),
          context.previousDetail,
        );
        patchChannelRowsInCache(queryClient, channelId, {
          agentIds: context.previousDetail.agentIds,
          name: context.previousDetail.name,
        });
      }
    },
    onSuccess: (channel) => {
      queryClient.setQueryData(channelKeys.detail(channel.id), channel);
      patchChannelRowsInCache(queryClient, channel.id, {
        agentIds: channel.agentIds,
        name: channel.name,
      });
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
        queryClient.invalidateQueries({ queryKey: channelKeys.byBots() }),
      );
    },
  });
}

export { addChannelAgentsMutationOptions, removeChannelAgentMutationOptions };
