import type { Message } from "@ag-ui/core";
import type { Attachment } from "@copilotkit/react-core/v2";

/**
 * What a transcript shows while a brand-new channel is still joining.
 *
 * NOT DECIDED ON `messages.length`: the runtime replaces its messages wholesale, so the seed would
 * be dropped on the first assistant token with the person's own turn already gone. A role rather
 * than an id, because the agent's copy and the restored copy each mint their own.
 */
import { isInternalMessageId } from "@openbot/shared/handoff-markers";

export function transcriptMessages(
  messages: readonly Message[],
  seed: Message | null,
): readonly Message[] {
  if (seed === null) {
    return messages;
  }
  /*
   * A TURN WRITTEN FOR A MODEL DOES NOT COUNT AS THE PERSON'S (#622). The seed is only held back
   * when the person already has a line; an instruction the runner wrote has an `internal:` id and
   * is not that line.
   */
  if (
    messages.some(
      (message) => message.role === "user" && !isInternalMessageId(message.id),
    )
  ) {
    return messages;
  }
  return [seed, ...messages];
}

/** The person's message, in the shape the transcript and the agent both take. */
export function seedMessage(text: string, id: string): Message {
  return { id, role: "user", content: text };
}

/**
 * The message a channel was created by, waiting for the screen that will send it.
 *
 * A module-level map rather than router state because `HistoryState` is an empty interface and
 * typing a value into it means augmenting `@tanstack/history`, which is not a dependency of this
 * app. It also earns something router state would not give: taking is destructive, so a component
 * that mounts twice cannot send the same message twice.
 *
 * Deliberately not persisted. A reload finds nothing here, which is correct, by then the message
 * is in the thread and arrives through the normal replay.
 */
export type FirstMessage = {
  /**
   * The words, with a `/` skill still at their start as `/<command>`: the server finds the skill
   * there and gives the Bot its instructions, for the first message as for every later one.
   */
  text: string;
  /** Files attached before the conversation existed, already uploaded to its channel. */
  attachments?: Attachment[];
};

/** Bound stashed first messages so abandoned channel drafts cannot accumulate in memory. */
export const MAX_STASHED_FIRST_MESSAGES = 50;
const firstMessages = new Map<string, FirstMessage>();

/** Current number of stashed first messages awaiting channel mount. */
export function stashedFirstMessageCount(): number {
  return firstMessages.size;
}

export function stashFirstMessage(
  channelId: string,
  text: string,
  attachments: Attachment[] = [],
): void {
  firstMessages.delete(channelId);
  firstMessages.set(channelId, {
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
  });
  while (firstMessages.size > MAX_STASHED_FIRST_MESSAGES) {
    const oldest = firstMessages.keys().next().value;
    if (oldest === undefined) break;
    firstMessages.delete(oldest);
  }
}

/** Read the pending first message and forget it. Null for a channel opened any other way. */
export function takeFirstMessage(channelId: string): FirstMessage | null {
  const message = firstMessages.get(channelId) ?? null;
  firstMessages.delete(channelId);
  return message;
}
