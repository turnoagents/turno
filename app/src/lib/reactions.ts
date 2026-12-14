import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import {
  ANSWERING_REACTIONS,
  PICKER_REACTIONS,
  REACTIONS,
  type Reaction,
} from "@/lib/reaction-list";

export { ANSWERING_REACTIONS, PICKER_REACTIONS, REACTIONS, type Reaction };

/** The message a reaction is on, as much of it as the decision reads. */
export type ReactedMessage = {
  id: string;
  role: string;
};

/**
 * Whether a stored reaction is the person asking the Bot to answer (#481).
 *
 * THE DECISION IS MADE ON THE STORED REACTION, not at the click: the screen asks this once the
 * server has answered, with the state as it is then, so a save that lands after a run started, a
 * question appeared or another message arrived is judged for what the conversation had become.
 *
 * ALL OF THIS HAS TO HOLD, and each one is a way the wrong turn would appear:
 *   - the emoji is one of the two, and the press PUT it rather than took it back;
 *   - it is on the LAST message, which is the Bot's: a remark on an old answer or on the person's
 *     own bubble is a remark, not a request;
 *   - nothing is going on (`busy`, which includes a replay) and nothing is waiting on the person
 *     (`waiting`: a question or a tool approval). In either case a new turn would race or ignore
 *     the thing the Bot is stopped on, and the person already has a card to answer.
 */
export function shouldAnswer({
  emoji,
  remove,
  messageId,
  lastMessage,
  busy,
  waiting,
}: {
  emoji: string;
  /** The press took the reaction back: there is nothing to answer. */
  remove: boolean;
  messageId: string;
  lastMessage: ReactedMessage | null;
  busy: boolean;
  waiting: boolean;
}): boolean {
  if (remove || busy || waiting) return false;
  if (!(ANSWERING_REACTIONS as readonly string[]).includes(emoji)) return false;
  return lastMessage?.id === messageId && lastMessage.role === "assistant";
}

/** One emoji on a message: how many put it there, who, and whether the reader is one of them. */
export type ReactionGroup = {
  emoji: string;
  count: number;
  /** The people who did, by name, for the tooltip. */
  people: string[];
  /** Whether the person reading put this one there, so the chip draws pressed. */
  mine: boolean;
};

/** What every reaction route answers: the message's chips as they now stand. */
export type ReactionAnswer = {
  messageId: string;
  reactions: ReactionGroup[];
};

/**
 * Put or take back one emoji on a message of a one-Bot conversation.
 *
 * A REACTION IS NOT A TURN, and the endpoint says so: it answers the chips as they now stand, and
 * nothing is submitted to a Bot. The answer is handed back to the caller (the screen writes it into
 * whatever it draws from) rather than cached here: a one-Bot conversation's messages live in the
 * chat library's own list, not in a query this module owns.
 */
export function reactToThreadMessageMutationOptions(threadId: string) {
  return mutationOptions({
    mutationFn: async (input: {
      messageId: string;
      emoji: string;
      /** `true` takes it back; the emoji the person already has goes off. */
      remove?: boolean;
    }): Promise<ReactionAnswer> => {
      const base = `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(input.messageId)}/reactions`;
      const response = await client(
        input.remove ? `${base}/${encodeURIComponent(input.emoji)}` : base,
        {
          method: input.remove ? "DELETE" : "PUT",
          ...(input.remove ? {} : { body: { emoji: input.emoji } }),
          fallback: "That reaction could not be saved.",
        },
      );
      return (await response.json()) as ReactionAnswer;
    },
  });
}

/**
 * Mark a one-Bot conversation unread from a message (#474).
 *
 * The unread dot is a pointer, so this moves it back to just before the message; the conversation
 * list reads it on its next poll. The list is invalidated because the row that carries the dot is
 * the list's, not this screen's.
 */
export function markThreadUnreadMutationOptions(
  queryClient: QueryClient,
  threadId: string,
  onMarked: () => void,
) {
  return mutationOptions({
    mutationFn: async (input: { messageId: string }) => {
      await client(`/api/threads/${encodeURIComponent(threadId)}/unread`, {
        method: "POST",
        body: { messageId: input.messageId },
        fallback: "This conversation could not be marked unread.",
      });
    },
    onSuccess: async () => {
      onMarked();
      await queryClient.invalidateQueries({ queryKey: ["channels"] });
    },
  });
}
