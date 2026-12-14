/**
 * The first words of the sentences a server-side handoff tool answers with.
 *
 * ONE DECLARATION, READ FROM BOTH SIDES. A tool that runs on the server reaches the transcript as
 * text meant for a model, so the only thing the renderer can tell an accepted hop from a refused one
 * by is the wording. That is not a contract to be proud of, and the least it can be is a contract
 * with one author: a rewording here changes the server and the transcript together.
 *
 * It lived in three places once — the server, the renderer, and a test — under a comment claiming it
 * was shared. It was not, and the bug that produced is the one both renderers' comments recount:
 * every accepted hop drawn as Blocked, with the whole suite green.
 */

/** How `message_bot` starts its answer when a hop was accepted. */
export const HANDED_OVER = "Handed to ";

/** How `ask_person` starts its answer when the question was routed. */
export const PUT_TO = "Put to ";

/** How `interrupt_agent` starts its answer when a hop was stopped. */
export const INTERRUPTED = "Interrupted ";

/**
 * What the message id of one Bot's answer to another starts with, when it lands in the
 * conversation that asked.
 *
 * AN INTELLIGENCE THREAD HAS EXACTLY ONE AGENT, so the answer is written into the asking Bot's
 * thread by the deployment rather than by the Bot that wrote it, and the transcript has to be told
 * whose words they are some other way. The id is the one field every reader keeps: the gateway's
 * replay, the thread-messages read a reload restores from, and the browser's own copy. AG-UI's
 * `name` on the message says the same thing and is set too, but the platform's message read drops
 * it, so a transcript keyed on it would lose the attribution on the first reload.
 */
export const ANSWER_ID_PREFIX = "bot-answer:";

/** The id an answer from `botId` carries, unique per delivering run. */
export function answerMessageId(botId: string, runId: string): string {
  return `${ANSWER_ID_PREFIX}${botId}:${runId}`;
}

/**
 * The Bot whose answer this message is, or null for every other message.
 *
 * Split on the LAST colon: the run id after it is a UUID and never holds one, while a Bot id is
 * whatever the deployment named it.
 */
export function answeredBy(messageId: string): string | null {
  if (!messageId.startsWith(ANSWER_ID_PREFIX)) return null;
  const rest = messageId.slice(ANSWER_ID_PREFIX.length);
  const cut = rest.lastIndexOf(":");
  const botId = cut > 0 ? rest.slice(0, cut) : "";
  return botId === "" ? null : botId;
}

/**
 * What the id of a message only the models may read starts with (#622).
 *
 * A HANDOFF'S INSTRUCTION IS NOT SAID BY ANYBODY. The delivery has to put "You asked the Researcher
 * to look into this and it never answered…" in front of the asking Bot so its next turn can speak
 * about the failure, and a thread has no other channel for a prompt. Stored and drawn as an
 * ordinary user message, it reads as something the person typed, in English, naming a Bot by its
 * `agent-…` id.
 *
 * THE MARKER IS THE ID, for the same reason `answerMessageId` is: the id is the one field every
 * reader keeps — the runner's snapshot, the thread-messages read a reload restores from, and the
 * browser's own copy — while a custom field is dropped by the platform's serializer. Prefixing it
 * is what lets each of those readers drop the turn without agreeing on anything else.
 *
 * `internal:` is not a shape a client mints: the composer uses UUIDs, and a person's message is
 * never a reserved name.
 */
export const INTERNAL_ID_PREFIX = "internal:";

/** The id an instruction written for a model carries, unique per delivering run. */
export function internalMessageId(kind: string, runId: string): string {
  return `${INTERNAL_ID_PREFIX}${kind}:${runId}`;
}

/** Whether this message is an instruction to a model rather than something a person can read. */
export function isInternalMessageId(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(INTERNAL_ID_PREFIX);
}

/**
 * A transcript without the turns only a model may read.
 *
 * The one filter every reader of a conversation applies: the store's history (which is also what
 * the next run is given), the runtime's message route, and the browser's projection. `return true`
 * for anything that is not a message at all, so a malformed row is left to the reader that already
 * counts it rather than vanishing here.
 */
export function withoutInternalMessages<T>(messages: readonly T[]): T[] {
  return messages.filter((message) => {
    if (typeof message !== "object" || message === null) return true;
    return !isInternalMessageId((message as { id?: unknown }).id);
  });
}
