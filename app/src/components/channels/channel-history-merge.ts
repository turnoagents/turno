import type { Message } from "@ag-ui/core";
import { isDelegatedRoutinePart } from "@openbot/shared/delegated-routine";
import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { isInternalMessageId } from "@openbot/shared/handoff-markers";
import { attachmentModality } from "@/components/channels/chat-messages";
import { attachmentUrl } from "@/lib/channels/attachments";
import type { Attachment } from "@/lib/turno-chat";

/** How long a read-back waits before each read of the stored thread. */
export const READ_BACK_DELAYS_MS = [250, 750, 1500, 3000] as const;

/** The `file` parts of a stored message, read field by field like every other live/stored part. */
function deliveredFileParts(content: unknown): DeliveredFilePart[] {
  if (!Array.isArray(content)) return [];
  return content.filter((part): part is DeliveredFilePart => {
    if (!part || typeof part !== "object") return false;
    const value = part as Record<string, unknown>;
    return (
      value.type === "file" &&
      typeof value.fileId === "string" &&
      value.fileId !== "" &&
      typeof value.name === "string" &&
      value.name !== "" &&
      typeof value.size === "number" &&
      Number.isFinite(value.size) &&
      typeof value.kind === "string"
    );
  });
}

/**
 * The ids of the delivered files a transcript carries, from `file` parts on its messages.
 *
 * A turn that shared a file is only finished for this screen when a file id it did not have before
 * arrives from the store: the words can be read back first, and the part that draws the card is
 * written later in the same turn (#546). Counting ids rather than messages keeps the wait honest
 * when the store also brings the answer back with more words.
 */
export function deliveredFileIds(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages)
    for (const file of deliveredFileParts(message.content))
      ids.add(file.fileId);
  return ids;
}

/** A message's words as one comparable string, whatever shape its content has. */
function wordsOf(message: Message): string {
  const content = (message as { content?: unknown }).content;
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

/**
 * A REPLAY SNAPSHOT DOES NOT TAKE THE PERSON'S LINE WITH IT (#720 r4).
 *
 * A join replays a thread snapshot and the runtime applies it over the agent: the person's rows are
 * replaced by whatever the snapshot holds, and a snapshot taken while the run's journal was still
 * being written can hold the answer and not the request. The person's line then vanished from the
 * transcript after the answer — sometimes repaired by the next history read, sometimes not. The
 * rows the screen already drew are fact, so they are put back where they were: each missing person
 * row goes before the next kept message that followed it.
 *
 * Only person rows, and never one this screen took back on purpose (a send that never left): a
 * conversation opened fresh, or a thread that legitimately starts with a Bot turn, is left alone.
 */
export function restorePersonLines(
  current: readonly Message[],
  kept: readonly Message[],
  skip?: ReadonlySet<string>,
): readonly Message[] {
  const present = new Set(current.map((message) => message.id));
  /*
   * THE SAME WORDS UNDER ANOTHER ID ARE THE SAME LINE. A join can bring another device's message
   * back with a new id; putting the kept copy beside it would draw the person's words twice.
   */
  const personWords = new Set(
    current
      .filter((message) => message.role === "user")
      .map((message) => wordsOf(message)),
  );
  const missing: { index: number; message: Message }[] = [];
  for (const [index, message] of kept.entries()) {
    if (
      message.role === "user" &&
      !isInternalMessageId(message.id) &&
      !present.has(message.id) &&
      !personWords.has(wordsOf(message)) &&
      !(skip?.has(message.id) ?? false)
    ) {
      missing.push({ index, message });
    }
  }
  if (missing.length === 0) return current;
  const restored = [...current];
  for (const { index, message } of missing) {
    const anchor = kept.slice(index + 1).find((later) => present.has(later.id));
    const at =
      anchor === undefined
        ? restored.length
        : restored.findIndex((later) => later.id === anchor.id);
    restored.splice(at < 0 ? restored.length : at, 0, message);
  }
  return restored;
}

/**
 * A REPLAY THAT STARTS LATER THAN THE SCREEN DOES NOT TAKE THE EARLIER TURNS WITH IT (06/12).
 *
 * An idle thread replays only its last run on connect, and the runtime applies that snapshot over
 * the agent: a second device that sends while it follows somebody else's turn, or a new message
 * right after Stop, came back with only the newest run — the earlier turns, the person's lines and
 * the answers, gone from a screen that had just drawn them. The rows the screen drew before the
 * first row the snapshot shares are fact; they go back in front of it, in their order. Nothing
 * after that first shared row is touched, so a retry or a taken-back attempt at the end stays
 * removed. A snapshot that shares no row with the screen is another conversation, and is left.
 */
export function restoreDroppedHead(
  current: readonly Message[],
  kept: readonly Message[],
  skip?: ReadonlySet<string>,
): readonly Message[] {
  if (current.length === 0) return current;
  const present = new Set(current.map((message) => message.id));
  const first = kept.findIndex((message) => present.has(message.id));
  if (first <= 0) return current;
  const missing = kept
    .slice(0, first)
    .filter(
      (message) =>
        !present.has(message.id) &&
        !isInternalMessageId(message.id) &&
        !String(message.id).startsWith("voice-history:") &&
        !(skip?.has(message.id) ?? false),
    );
  if (missing.length === 0) return current;
  return [...missing, ...current];
}

type ToolCalls = Extract<Message, { role: "assistant" }>["toolCalls"];

/**
 * The stored calls, when they are more of the live ones: every live call is among them, and the
 * store has another, or more of one's arguments. Otherwise nothing, and the live calls stand.
 */
function moreCalls(live: ToolCalls, stored: ToolCalls): ToolCalls {
  if (!stored?.length) return undefined;
  const storedById = new Map(stored.map((call) => [call.id, call]));
  const calls = live ?? [];
  if (!calls.every((call) => storedById.has(call.id))) return undefined;
  const longer = calls.some(
    (call) =>
      (storedById.get(call.id)?.function.arguments.length ?? 0) >
      call.function.arguments.length,
  );
  return stored.length > calls.length || longer ? stored : undefined;
}

/**
 * Insert missing durable messages before their next shared ID, keeping local content and order.
 * A shorter read can still contain missing turns after unreadable rows are filtered out. Without a
 * following shared anchor, append the missing tail: the store cannot place it among local-only rows.
 * Return the original array when nothing was added so refreshes can wait for the store to catch up.
 *
 * ONE KIND OF LOCAL CONTENT GIVES WAY: a Bot's words that the store holds more of. A reply this tab
 * never streamed (a turn the server carried on) is known here only from a read, and a read taken
 * while the platform was still catching up holds it half written. Kept as it was, "...shared with"
 * stayed the reply until the conversation was opened again. Only a reply the stored copy carries on
 * from is replaced, so a read can lengthen what is on screen and never cut it short or change it.
 *
 * Exported for its tests.
 */
export function mergeStoredMessages(
  local: Message[],
  stored: Message[],
  /**
   * Reading back a run whose live stream broke (`broken-stream.ts`): the store's copy of what that
   * stream drew is the whole of it. Only then does a longer stored reply win when the screen's is not
   * its beginning, and a stored message with more of a step's calls take the place of the one drawn.
   * Otherwise the screen's copy stands: a store a beat behind holds an older version of a message
   * this tab is still writing.
   *
   * `before` names a local message that is newer than everything the store already has: a message
   * this tab just sent, while the history read was still in flight. Pending stored rows then go
   * before it, instead of being appended after it. Absent, the old rule stands.
   */
  {
    readBack = false,
    before: beforeId,
  }: { readBack?: boolean; before?: string } = {},
): Message[] {
  const localIds = new Set(local.map((message) => message.id));
  /*
   * The store can name a tool call's message differently from the live turn — `assistant-call_1`
   * where the stream said `call_1` — so a stored message whose every call the live turn already
   * holds is that live message, not a missing one. Added as missing, its card was drawn twice.
   */
  const localByCall = new Map<string, string>();
  for (const message of local) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? [])
      localByCall.set(call.id, message.id);
  }
  /*
   * One the live turn holds some of the calls of is that message too: a broken stream drew only the
   * first of a step's calls. Two live messages sharing its calls is not one message, and is left be.
   */
  const heldAs = (message: Message): string | undefined => {
    if (localIds.has(message.id)) return message.id;
    if (message.role !== "assistant" || !message.toolCalls?.length) return;
    const holders = new Set(
      message.toolCalls
        .map((call) => localByCall.get(call.id))
        .filter((holder) => !readBack || holder !== undefined),
    );
    const [holder] = holders;
    return holders.size === 1 ? holder : undefined;
  };
  const seenStored = new Set<string>();
  const before = new Map<string, Message[]>();
  /** The stored copy of each local message the store holds, by the local id. */
  const storedFor = new Map<string, Message>();
  let pending: Message[] = [];
  for (const message of stored) {
    if (seenStored.has(message.id)) continue;
    seenStored.add(message.id);
    const held = heldAs(message);
    if (held !== undefined) {
      if (pending.length > 0) before.set(held, pending);
      pending = [];
      if ((readBack || held === message.id) && !storedFor.has(held))
        storedFor.set(held, message);
    } else {
      pending.push(message);
    }
  }
  if (
    pending.length > 0 &&
    beforeId !== undefined &&
    localIds.has(beforeId) &&
    !before.has(beforeId)
  ) {
    before.set(beforeId, pending);
    pending = [];
  }
  let lengthened = false;
  const current = local.map((message) => {
    const later = storedFor.get(message.id);
    if (message.role !== "assistant" || later?.role !== "assistant")
      return message;
    const content =
      typeof message.content === "string" &&
      typeof later.content === "string" &&
      later.content.length > message.content.length &&
      (readBack || later.content.startsWith(message.content))
        ? later.content
        : undefined;
    const toolCalls = readBack
      ? moreCalls(message.toolCalls, later.toolCalls)
      : undefined;
    const laterParts = (later as unknown as { delegatedRoutines?: unknown })
      .delegatedRoutines;
    const localParts = (message as unknown as { delegatedRoutines?: unknown })
      .delegatedRoutines;
    const storedParts = Array.isArray(laterParts)
      ? laterParts.filter(isDelegatedRoutinePart)
      : [];
    const currentParts = Array.isArray(localParts)
      ? localParts.filter(isDelegatedRoutinePart)
      : [];
    const known = new Set(
      currentParts.filter(isDelegatedRoutinePart).map((part) => part.routineId),
    );
    const added = storedParts.filter((part) => !known.has(part.routineId));
    /*
     * A DELIVERED FILE IS A FACT ONLY THE STORE HAS (#559). The live assistant message carries the
     * words and the tool steps; the `file` part that draws the download card is written when the
     * turn is journaled. The merge already takes more words and more calls from the store, so it
     * takes the file parts too — otherwise a turn that shared a file read back whole still drew no
     * card until the conversation was opened again.
     */
    const storedFiles = deliveredFileParts(later.content);
    const localFiles = deliveredFileParts(message.content);
    const knownFiles = new Set(localFiles.map((file) => file.fileId));
    const newFiles = storedFiles.filter((file) => !knownFiles.has(file.fileId));
    const mergedContent =
      newFiles.length === 0
        ? undefined
        : ([
            ...(Array.isArray(message.content)
              ? message.content
              : typeof message.content === "string" && message.content !== ""
                ? [{ type: "text", text: message.content }]
                : []),
            ...newFiles,
          ] as Message["content"]);
    if (
      content === undefined &&
      toolCalls === undefined &&
      added.length === 0 &&
      mergedContent === undefined
    )
      return message;
    lengthened = true;
    return {
      ...message,
      ...(content !== undefined ? { content } : {}),
      ...(mergedContent !== undefined ? { content: mergedContent } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
      ...(added.length
        ? { delegatedRoutines: [...currentParts, ...added] }
        : {}),
    } as unknown as Message;
  });
  if (!lengthened && before.size === 0 && pending.length === 0) return local;
  return [
    ...current.flatMap((message) => [
      ...(before.get(message.id) ?? []),
      message,
    ]),
    ...pending,
  ];
}

/**
 * Whether the store holds this drawn Bot message, and no less of it than was drawn: its words, and
 * each of its calls with its arguments.
 */
export function holdsWhole(
  stored: readonly Message[],
  drawn: Message,
): boolean {
  if (drawn.role !== "assistant") return true;
  const calls = drawn.toolCalls ?? [];
  const copy = stored.find(
    (message) =>
      message.role === "assistant" &&
      (message.id === drawn.id ||
        (calls.length > 0 &&
          (message.toolCalls ?? []).some((call) => call.id === calls[0]?.id))),
  );
  if (copy?.role !== "assistant") return false;
  const words = typeof drawn.content === "string" ? drawn.content.length : 0;
  const storedWords =
    typeof copy.content === "string" ? copy.content.length : 0;
  if (storedWords < words) return false;
  const storedCalls = new Map(
    (copy.toolCalls ?? []).map((call) => [call.id, call]),
  );
  return calls.every(
    (call) =>
      (storedCalls.get(call.id)?.function.arguments.length ?? -1) >=
      call.function.arguments.length,
  );
}

/**
 * The uploaded id and filename an `Attachment` carries once it is `ready`, read from the
 * `metadata` the composer's `onUpload` stamped on it — see `composer/attachments.ts`. Not the
 * SDK's own `attachment.id`, which is a client-side handle for the upload placeholder rather than
 * the id this deployment stored the file under.
 */
function uploadedAttachment(attachment: Attachment): {
  attachmentId: string;
  filename?: string;
} {
  const metadata = attachment.metadata as
    | { attachmentId?: unknown; filename?: unknown }
    | undefined;
  const attachmentId = metadata?.attachmentId;
  if (typeof attachmentId !== "string") {
    throw new Error("Attachment is missing its uploaded id.");
  }
  const filename =
    typeof metadata?.filename === "string" ? metadata.filename : undefined;
  return filename ? { attachmentId, filename } : { attachmentId };
}

/**
 * One attachment, turned into the part shape a stored message carries.
 *
 * THE MODALITY COMES FROM THE BYTES, NOT FROM `attachment.type`, AND THIS IS THE ONLY PLACE IT CAN.
 *
 * `attachment.type` is the browser's claim, fixed before the upload and never reconciled with what
 * the file turned out to be. The server stopped trusting it — `resolvePart` decides an attachment's
 * modality with `classifyAttachment` on its own sniffed `mimeType` — but that correction lives on
 * the server and never comes back here. What this function writes IS the stored message, so a
 * `document` written here is what every later render of that message reads, for ever: a screenshot
 * whose part the browser mislabelled drew a grey file card over the picture, and the transcript's
 * document probe then paid a whole-file read per render for the privilege.
 *
 * Narrowed through the source union rather than read straight off, for the reason `parkedTiles` in
 * `chat-transcript.tsx` narrows the same field: a `data` source's `mimeType` is `file.type`, the
 * very claim being refused, and only a `url` source has been past the server. `attachmentModality`
 * falls back to the declared type when there is no corroborated one, so an attachment that somehow
 * arrives unuploaded is written exactly as it used to be.
 *
 * The comment this replaces said only "image" and "document" reach here because the composer's
 * upload config accepts no other kind of file. That reason is no longer true — the config's
 * `accept` is now the wildcard, and it is `screenPickedFiles` that holds the line. The conclusion still
 * holds; the justification had rotted, which is why the modality is now derived rather than cast.
 */
function toAttachmentPart(attachment: Attachment) {
  const { attachmentId, filename } = uploadedAttachment(attachment);
  const { source } = attachment;
  const mimeType =
    source.type === "url" && source.mimeType ? source.mimeType : undefined;
  return {
    type: attachmentModality(attachment.type, mimeType),
    source: { type: "url" as const, value: attachmentUrl(attachmentId) },
    metadata: filename ? { attachmentId, filename } : { attachmentId },
  };
}

/**
 * A plain string when there is nothing attached, exactly as every message in every channel has
 * always been sent — never a single-element array wrapping the same text, which every existing
 * reader would take a different path for no gain. With attachments, the text goes first as its
 * own part and is left out entirely when empty, since an empty text part is noise the model has
 * to read past.
 *
 * Exported for the test that pins this wire format. Reaching it through `deliver`/`say` would mean
 * standing up `useAgent`'s runtime, the thread join and the ready/join gates around it just to
 * observe a pure string-in-object-out mapping — none of that machinery bears on what this function
 * decides, so a narrow export is the honest way to test the contract without restructuring the
 * module around a test.
 */
export function toMessageContent(
  trimmed: string,
  attachments: readonly Attachment[],
) {
  if (attachments.length === 0) return trimmed;
  const refs = attachments.map(toAttachmentPart);
  return trimmed ? [{ type: "text" as const, text: trimmed }, ...refs] : refs;
}

/** What the roster's "last thing said" reads when a message carried no caption. */
export function describeAttachments(
  attachments: readonly Attachment[],
): string {
  if (attachments.length === 1) {
    const { filename } = uploadedAttachment(attachments[0]);
    return filename ? `Sent ${filename}` : "Sent an attachment";
  }
  return `Sent ${attachments.length} attachments`;
}

/**
 * The last message a person or the Bot actually said (#481).
 *
 * A turn leaves activity, reasoning and tool rows behind it, and none of them is the answer a
 * person reacts to. The last conversational row is what the reaction's rule compares against; a
 * tool call or a person's later words still sit there and still block the turn.
 */
export function lastConversationalMessage(
  messages: readonly Message[],
): Message | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user" || message?.role === "assistant")
      return message;
  }
  return null;
}
