import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { client } from "@/lib/client";

/** One line of a group conversation: a person's message (`agentId` null) or one Bot's reply. */
export type GroupMessage = {
  id: string;
  channelId: string;
  /** Who sent it, for a person's line; whose run it was, for a Bot's. */
  ownerUserId: string;
  agentId: string | null;
  text: string;
  status: "queued" | "running" | "waiting" | "completed" | "failed";
  createdAt: string;
  /** Why a waiting Bot is waiting, when it is, in words for the person reading. */
  reason?: string;
  /** A failed reply its person chose not to share: a choice, drawn as a notice and not an error. */
  declined?: boolean;
  /** For an answer relayed from another Bot through `message_bot`: which Bot answered. */
  answeredBy?: string;
  /** A Team Bot asking the person whose turn it was to use their own account. */
  consent?: { botId: string; serverId: string };
  /** The emoji on this message, grouped and counted (#474). */
  reactions?: ReactionGroup[];
  /** The message this one answers, when the person sent it as a reply (#474). */
  replyToId?: string | null;
  /** A person message that addresses a Bot, so a reply is owed; false for a mention-only group
   *  message that is transcript only (#612). Absent on Bot lines. */
  expectsReply?: boolean;
  /** Compact work summary for Bot lines: step count and duration in milliseconds. */
  work?: { steps: number; durationMs: number } | null;
  /** Structured handoff brief when a Bot passes work to a peer with `@Name`. */
  handoffBrief?: {
    to: string;
    goal: string;
    context: string;
    files: string[];
    doneWhen: string;
  };
};

/** One emoji on a message: how many put it there, who, and whether the reader is one of them. */
export type ReactionGroup = {
  emoji: string;
  count: number;
  /** The people who did, by name, for the tooltip. */
  people: string[];
  /** Whether the person reading put this one there, so the chip draws pressed. */
  mine: boolean;
};

export type GroupPerson = {
  userId: string;
  email: string;
  name: string | null;
  /** Made the group; the one who may take others out of it. */
  creator: boolean;
};
export type GroupBot = { id: string; name: string };

export type SpaceWorkingBot = {
  agentId: string;
  messageId: string;
  activity: string | null;
  steps: number;
  startedAt: string;
};

export type SpacePendingApproval = {
  approvalId: string;
  messageId: string;
  agentId: string;
  ownerUserId: string;
  ownerName: string;
  summary: string;
  canDecide: boolean;
};

export type SpaceWorkStep = {
  title: string;
  /** The tool the step called; absent when the step was the agent's own words. */
  tool?: string;
  at: string;
};

export type SpaceWorkPanel = {
  messageId: string;
  agentId: string;
  status: GroupMessage["status"];
  steps: SpaceWorkStep[];
  answeredAt: string | null;
  durationMs: number | null;
  threadLink: string | null;
  canOpenThread: boolean;
};

export type GroupConversation = {
  bots: GroupBot[];
  people: GroupPerson[];
  messages: GroupMessage[];
  /** The Space's own switch: with more than one person, no @ calls no model. */
  mentionOnly: boolean;
  /** Bots currently running in this Space. */
  working?: SpaceWorkingBot[];
  /** Pending approvals paused in this Space (buttons shown only when `canDecide` is true). */
  pendingApprovals?: SpacePendingApproval[];
};

export const groupKeys = {
  detail: (channelId: string) => ["groups", channelId] as const,
  work: (channelId: string, targetKey: string) =>
    ["groups", channelId, "work", targetKey] as const,
};

/**
 * The shared transcript. Bot turns run on the server with nobody's browser attached, so the page
 * polls while a turn is still owed an answer and stops once every Bot has spoken.
 */
export function groupQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: groupKeys.detail(channelId),
    queryFn: async (): Promise<GroupConversation> => {
      const response = await client(
        `/api/groups/${encodeURIComponent(channelId)}`,
        { fallback: "This group conversation could not be loaded." },
      );
      return (await response.json()) as GroupConversation;
    },
    refetchInterval: (query) =>
      query.state.data?.messages.some(
        (message) =>
          message.status === "running" || message.status === "queued",
      ) || awaitingFirstReply(query.state.data)
        ? 1_500
        : false,
  });
}

/**
 * The last line is still a person's: the server has queued it but no Bot has started yet. Bounded,
 * so a turn the server gave up on before any Bot started does not poll for ever.
 */
function awaitingFirstReply(data: GroupConversation | undefined) {
  const last = data?.messages.at(-1);
  return (
    last !== undefined &&
    last.agentId === null &&
    last.expectsReply !== false &&
    Date.now() - Date.parse(last.createdAt) < 10 * 60_000
  );
}

export function setGroupMentionOnlyMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (mentionOnly: boolean) => {
      await client(
        `/api/groups/${encodeURIComponent(channelId)}/mention-only`,
        {
          method: "PUT",
          body: { mentionOnly },
        },
      );
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) }),
  });
}

export function sendGroupMessageMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (input: {
      id: string;
      text: string;
      agentId: string | null;
      /** The message this one answers (#474), quoted above the field and shown under it. */
      replyToId?: string;
    }) => {
      await client(`/api/groups/${encodeURIComponent(channelId)}`, {
        method: "POST",
        body: input,
        fallback: "Your message could not be sent to the group.",
      });
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) }),
  });
}

/**
 * Put or take back one emoji on a message (#474).
 *
 * A REACTION IS NOT A TURN, and the endpoint says so: it answers the message's chips as they now
 * stand, and nothing is submitted to a Bot. The cache is written with that answer rather than
 * refetching the whole conversation, so the chip moves the instant the press lands and a slow poll
 * cannot put back the old count.
 */
export function reactToGroupMessageMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (input: {
      messageId: string;
      emoji: string;
      /** `true` takes it back; the emoji the person already has goes off. */
      remove?: boolean;
    }): Promise<{ messageId: string; reactions: ReactionGroup[] }> => {
      const base = `/api/groups/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(input.messageId)}/reactions`;
      const response = await client(
        input.remove ? `${base}/${encodeURIComponent(input.emoji)}` : base,
        {
          method: input.remove ? "DELETE" : "PUT",
          ...(input.remove ? {} : { body: { emoji: input.emoji } }),
          fallback: "That reaction could not be saved.",
        },
      );
      return (await response.json()) as {
        messageId: string;
        reactions: ReactionGroup[];
      };
    },
    onSuccess: (answer) => {
      queryClient.setQueryData<GroupConversation>(
        groupKeys.detail(channelId),
        (current) =>
          current
            ? {
                ...current,
                messages: current.messages.map((message) =>
                  message.id === answer.messageId
                    ? { ...message, reactions: answer.reactions }
                    : message,
                ),
              }
            : current,
      );
    },
  });
}

/**
 * Mark the conversation unread from a message (#474).
 *
 * The unread dot is a pointer, so this moves it back to just before the message and the list reads
 * as unread on its next poll. The conversation's own list is invalidated for the same reason: the
 * row that carries the dot is the list's, not this screen's.
 */
export function markGroupUnreadMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (input: { messageId: string }) => {
      await client(`/api/groups/${encodeURIComponent(channelId)}/unread`, {
        method: "POST",
        body: { messageId: input.messageId },
        fallback: "This conversation could not be marked unread.",
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: channelKeys.list() });
      await queryClient.invalidateQueries({
        queryKey: groupKeys.detail(channelId),
      });
    },
  });
}

/** Start a group; the Bots answer in the order given. */
export function createGroupMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentIds: string[]): Promise<AgentChannel> => {
      const response = await client("/api/groups", {
        method: "POST",
        body: { agentIds },
        fallback: "The group could not be started.",
      });
      return ((await response.json()) as { channel: AgentChannel }).channel;
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: channelKeys.all }),
  });
}

/** Add a person who has signed in here to a group this person is in. */
export function addGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (email: string) => {
      await client(`/api/groups/${encodeURIComponent(channelId)}/members`, {
        method: "POST",
        body: { email },
        fallback: "That person could not be added.",
      });
    },
    // So the list of people shows them straight away.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) }),
  });
}

/** Leave a group, or (its creator) take someone else out of it. */
export function removeGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (userId: string) => {
      await client(
        `/api/groups/${encodeURIComponent(channelId)}/members/${encodeURIComponent(userId)}`,
        { method: "DELETE", fallback: "That person could not be removed." },
      );
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: groupKeys.detail(channelId),
        }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      ]),
  });
}

export {
  type SpaceWorkTarget,
  spaceWorkQueryOptions,
  useSpaceWork,
} from "./space-work";
