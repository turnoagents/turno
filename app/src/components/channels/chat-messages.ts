import type { ActivityMessage, Message, ToolCall } from "@ag-ui/core";
import {
  type DelegatedRoutinePart,
  isDelegatedRoutinePart,
} from "@openbot/shared/delegated-routine";
import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { isInternalMessageId } from "@openbot/shared/handoff-markers";
import {
  type AssistantMessagePhase,
  isInterimAssistantMessage,
  readAssistantPhase,
} from "@openbot/shared/interim-progress";
import {
  isSkillRevisedPart,
  type SkillRevisedPart,
} from "@openbot/shared/skill-revised";
import { classifyAttachment } from "@/lib/channels/attachments";
import { readBack } from "@/lib/copilot/live-window";
import { isFileKind } from "@/lib/files/delivered";
import type { LearningEvent } from "@/lib/learning/events";
import {
  type ResearchSource,
  readResearchSources,
} from "@/lib/plugins/research-results";
import { isEmptyCanvasSurface } from "./drawn-answers";

/**
 * Transcript projection that pairs assistant tool calls with later tool-result messages.
 */

export type VisibleChatItem =
  | {
      kind: "text";
      id: string;
      role: "user" | "assistant";
      text: string;
      /** When the server first saw this message; absent for history it never timed (#490). */
      at?: string;
      /** OpenAI Responses API phase when available. */
      phase?: AssistantMessagePhase;
      /** True when this assistant text is an interim progress update rather than the final answer. */
      interim?: boolean;
    }
  /**
   * A calendar day between two messages, inserted by the transcript from the per-message clock.
   * Not a message: the row draws a centred label, and the scroller treats it as one more child.
   */
  | { kind: "day"; id: string; at: string }
  | {
      kind: "tool";
      id: string;
      toolCall: ToolCall;
      /** The result, once there is one. Absent means the call is still in flight. */
      result?: string;
      /**
       * When the server first saw the assistant message that made the call (#490, #649). The step
       * timeline reads it to time a running command; absent for history it never timed.
       */
      at?: string;
      /**
       * When the server saw the tool's answer (#649): the step's end clock, when the history has it.
       * The server began timing tool messages for this, so a finished turn keeps its duration.
       */
      resultAt?: string;
      /**
       * The message the call belongs to, carried only when the call's id is reused in this history:
       * the run it was made in is then read off the message, to tell it from the other calls.
       */
      messageId?: string;
    }
  /**
   * Something a Bot is drawing rather than saying.
   *
   * Carried whole rather than projected into fields of our own, because what is inside an activity
   * belongs to whoever renders it: an interface a Bot generated arrives here as partial HTML that
   * grows on every chunk, and the renderer that paints it is the one that knows what a half-finished
   * one looks like. Reshaping it on the way past would mean this file had to understand every
   * activity type anybody registers.
   */
  | { kind: "activity"; id: string; message: ActivityMessage }
  /**
   * EVERY file a person attached to one turn, pulled out of the array form of its content.
   *
   * One item for the whole turn rather than one per file, because they are drawn as one row of
   * thumbnails and a row is a single thing to lay out, to animate and to anchor the scroller on.
   * Splitting them made three files into three stacked rows, each as wide as the transcript.
   *
   * Still separate from the text item rather than riding inside it: a screenshot pasted with no
   * caption is an array holding only attachment parts, and the text item only exists when there is
   * text to show.
   */
  | {
      kind: "attachments";
      id: string;
      attachments: readonly SentAttachment[];
    }
  /**
   * FILES A BOT DELIVERED, in their own row above its words.
   *
   * Separate from `attachments` rather than folded into it, because the two say different things: a
   * person's attachment comes back as their own message, and a delivered file is the Bot's answer —
   * it aligns start, opens the panel and is drawn from the `file` part the server wrote. One item
   * per message rather than per file, so a turn that produced three files is one row.
   */
  | {
      kind: "delivered";
      id: string;
      files: readonly DeliveredFilePart[];
    }
  /**
   * A SKILL THE BOT REVISED, as a line rather than a card.
   *
   * One item per turn, even when the turn revised several skills: they are drawn as a short stack of
   * lines where the Bot's answer begins, the same shape a delivered file takes, so a turn that
   * touched two skills does not read as two turns.
   */
  | {
      kind: "skill_revised";
      id: string;
      revisions: readonly SkillRevisedPart[];
    }
  | {
      kind: "delegated_routine_created";
      id: string;
      routines: readonly DelegatedRoutinePart[];
    }
  /** The model's own summary of how it got there, streamed as a reasoning message. */
  | {
      kind: "reasoning";
      id: string;
      text: string;
      /** When the server first saw it (#490, #649): the thought's duration ends at the next one. */
      at?: string;
    }
  /**
   * The pages the turn's searches and browser steps found, numbered in the order they arrived.
   *
   * Drawn once before the answer that cites them, so the number on a card is the number the person
   * reads in the text. Sources shared by two calls are one card.
   */
  | {
      kind: "sources";
      id: string;
      sources: readonly ResearchSource[];
    }
  /**
   * What the run that answered this turn taught the Bot: a created skill and the memories it saved
   * or updated. One row per turn, placed after the Bot's answer, from the same feed the server
   * records for the conversation.
   */
  | {
      kind: "learning";
      id: string;
      events: readonly LearningEvent[];
    };

/** One file on a sent turn. `id` is unique across the transcript, so it is also the render key. */
export type SentAttachment = {
  id: string;
  attachmentId: string;
  url: string;
  filename?: string;
  /** The type the server stored, when the part carries it; the name is the fallback. */
  mimeType?: string;
  modality: "image" | "document";
};

/**
 * The SDK's own tool for drawing an interface, whose output is an activity rather than a result.
 *
 * Named here rather than imported because the SDK exports the renderer and the argument schema but
 * not the tool name; it is the string the runtime middleware matches on to emit the activity.
 */
const GENERATE_SANDBOXED_UI = "generateSandboxedUi";

/**
 * The SDK's tool for drawing native A2UI, whose output is a `generative-ui-surface` activity.
 * Ported from CopilotKit/OpenBot #3117, commit a1e6dc66 (MIT).
 */
export const RENDER_UI_TOOL = "render_ui";

/**
 * A content part this projection is willing to read, checked rather than trusted.
 *
 * THE TYPES SAY THIS CANNOT HAPPEN AND THE TYPES ARE NOT LOAD-BEARING HERE. A stored message is
 * parsed against a schema on its way out of the database; a LIVE one is whatever the run put in
 * the array the agent hands back, and nothing between that array and this function checks it. So
 * `[null]` and `[{ type: "image" }]` are both reachable, and both used to throw a TypeError —
 * `part.type` on the hole, `part.source.type` on the sourceless part.
 *
 * A THROW HERE IS NOT ONE BAD ROW. `toVisibleChatItems` runs inside `ChatTranscript`'s render, so
 * the exception escapes into React and takes the whole channel view down with it: one malformed
 * turn anywhere in a history and the conversation is a blank screen. Skipping the part instead
 * costs that part alone, which is the same caution the malformed-content bail below already takes
 * with the message as a whole.
 */
function isReadablePart(part: unknown): part is { type: string } {
  return (
    typeof part === "object" &&
    part !== null &&
    typeof (part as { type?: unknown }).type === "string"
  );
}

/**
 * The delivered file named by a `file` part, or null when the part is not one or does not name a
 * file.
 *
 * NARROWED FIELD BY FIELD, like every other part reader here, and for the same reason: this runs on
 * a LIVE assistant message, which is whatever the run put in the array, and the types are not
 * load-bearing. A part with no id would give the panel a URL that answers 404; a part with no
 * `kind` would leave the card unable to say what the file is. Both are dropped rather than drawn.
 *
 * `size` IS ACCEPTED AS ZERO. An empty file is a real file a Bot can deliver, and refusing it would
 * hide exactly the case where the answer "the file is empty" is the useful one.
 */
function readDeliveredFile(part: { type: string }): DeliveredFilePart | null {
  if (part.type !== "file") return null;
  const { fileId, name, size, mimeType, kind } = part as {
    fileId?: unknown;
    name?: unknown;
    size?: unknown;
    mimeType?: unknown;
    kind?: unknown;
  };
  if (typeof fileId !== "string" || !fileId) return null;
  if (typeof name !== "string" || !name) return null;
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0)
    return null;
  if (!isFileKind(kind)) return null;
  return {
    type: "file",
    fileId,
    name,
    size,
    mimeType: typeof mimeType === "string" ? mimeType : "",
    kind,
  };
}

/**
 * The revisions a message carries, in the order its parts name them.
 *
 * NARROWED BY THE SHARED READER, field by field: a part arrives live from a run and crossed the
 * network, so the type is a promise nobody kept. A part with no slug would link to nowhere.
 */
function readSkillRevisions(content: unknown): SkillRevisedPart[] {
  if (!Array.isArray(content)) return [];
  return content.filter(isSkillRevisedPart);
}

/** The files a Bot delivered on one turn, in the order its message carried them. */
function readDeliveredFiles(content: unknown): DeliveredFilePart[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((part): DeliveredFilePart[] => {
    if (!isReadablePart(part)) return [];
    const file = readDeliveredFile(part);
    return file ? [file] : [];
  });
}

/**
 * The words of a text part, when it actually carries any.
 *
 * AN EMPTY STRING IS NOT "ANY", and saying so here rather than at the join is what keeps the two
 * in step. `""` is a text part in good standing as far as the wire is concerned — a composer that
 * sends a caption part alongside a screenshot produces one whenever nothing was typed — but it has
 * no words in it, so returning it made `.join("\n")` prefix the real caption with a blank line and
 * Streamdown render a person's own message with an empty first row.
 */
function readText(part: { type: string }): string | null {
  if (part.type !== "text") return null;
  const text = (part as { text?: unknown }).text;
  return typeof text === "string" && text !== "" ? text : null;
}

/**
 * The attachment id named by a url, for a part that did not carry a usable one in its metadata.
 *
 * THE QUERY STRING AND THE FRAGMENT ARE NOT PART OF THE ID. Cutting at the last slash alone left
 * them on — `/api/attachments/<id>?v=2` became `"<id>?v=2"` — which is a wrong value sitting in a
 * field named for an id, and the field is typed `string` so nothing downstream has any reason to
 * doubt it. Only `sameAttachmentRow` compares it today, and it compares two values built the same
 * wrong way, which is exactly why this went unnoticed and why it is worth cutting properly now
 * rather than when the first reader builds a url back out of it.
 *
 * A fallback at all, rather than an empty string, because the id IS in the url for every url this
 * projection accepts: `SentAttachmentTile` refuses anything that does not start with
 * `attachmentUrl("")`, so the last segment of a servable url is the id the route will be asked for.
 */
function attachmentIdFromUrl(url: string): string {
  const [path = ""] = url.split(/[?#]/);
  return path.split("/").at(-1) ?? "";
}

/**
 * The two fields a tile reads off a part's `metadata`, checked rather than cast.
 *
 * THE LAST UNCHECKED READ IN THIS FILE, and it was unchecked for the least good reason: it does not
 * throw, so nothing ever pointed at it. `isReadablePart` and `isReadableToolCall` above were both
 * written after a TypeError took the channel view down; `metadata` fails quietly instead. `?.`
 * covers a null and a non-object yields `undefined` for both keys, so a bad value does not crash —
 * it just arrives. `metadata: { attachmentId: 42 }` put a number in `SentAttachment.attachmentId`,
 * which is DECLARED `string` and compared for identity by `sameAttachmentRow`, and a number
 * `filename` passed the truthiness spread below into `title={filename}` and an `alt` template.
 *
 * The source is the same unvalidated live-run array everything else here guards against: a stored
 * message is parsed against a schema on its way out of the database, a live one is whatever the run
 * put in the array. The types are not load-bearing here, which is this file's whole thesis.
 *
 * An EMPTY string is refused alongside a non-string, for both fields. An `attachmentId` of `""`
 * names nothing and would beat the url fallback that does; a `filename` of `""` draws a tile with a
 * blank name where "Untitled file" is the honest answer.
 */
function readAttachmentMetadata(part: { type: string }): {
  attachmentId?: string;
  filename?: string;
} {
  const raw = (part as { metadata?: unknown }).metadata;
  if (typeof raw !== "object" || raw === null) return {};
  const { attachmentId, filename } = raw as {
    attachmentId?: unknown;
    filename?: unknown;
  };

  return {
    ...(typeof attachmentId === "string" && attachmentId
      ? { attachmentId }
      : {}),
    ...(typeof filename === "string" && filename ? { filename } : {}),
  };
}

/**
 * The url a part points at and the type the SERVER gave the bytes behind it, or null when the part
 * does not point at a url at all.
 *
 * A `data` source is the ordinary reason for null — `copilot.ts` swaps the bytes in as the run is
 * built, so one can exist on a live turn — and a source that is missing, or carries no `value`, is
 * the malformed reason. Both answer the same question the same way: there is nothing to draw.
 *
 * `mimeType` IS READ OFF THE SOURCE AND NOT OFF `metadata` BECAUSE IT IS A REAL FIELD OF THE
 * SOURCE. `AttachmentSource` in `shared/attachments.ts` declares it optional on the url member, and
 * AG-UI's own `InputContentUrlSourceSchema` has it as `z.string().optional()` — so unlike a sibling
 * key hung off `metadata`, which that file's comment notes would be silently stripped, it survives
 * the `RunAgentInputSchema.parse` every stored message is put through on its way back through a
 * run. It is a declared field, not one invented here.
 *
 * Returned together with the url rather than through a second reader, because both come off ONE
 * value that has to be proved an object first. Two readers meant validating `source` twice and left
 * it possible for a caller to take the url from a source whose type it never checked.
 *
 * OPTIONAL, AND NARROWED THE WAY `readAttachmentMetadata` NARROWS ITS TWO. The same unvalidated
 * live-run array feeds this, so a non-string is refused — and so is `""`, which matters more than
 * it looks: `classifyAttachment("")` answers `"unsupported"`, so an empty string taken as an answer
 * would draw a file card over a screenshot on the strength of a field that says nothing.
 */
function readUrlSource(part: { type: string }): {
  url: string;
  mimeType?: string;
} | null {
  const source = (part as { source?: unknown }).source;
  if (typeof source !== "object" || source === null) return null;
  const { type, value, mimeType } = source as {
    type?: unknown;
    value?: unknown;
    mimeType?: unknown;
  };
  /*
   * `""` IS THE "CARRIES NO `value`" CASE THIS DOC ALREADY PROMISED TO REFUSE, and `typeof` alone
   * let it through. What came out was a row rather than a skip: `attachmentIdFromUrl("")` answers
   * `""`, so `attachmentId` — a field named for an id, declared `string`, compared for identity by
   * `sameAttachmentRow` — held a value naming nothing, and `SentAttachmentTile` refuses any url
   * that does not start with `attachmentUrl("")`, so the reader was shown "This attachment is
   * unavailable." in the name of a file the server had never been asked about and had not lost.
   * That is the accusation the whole absent-file path is written to avoid, arrived at from a part
   * that simply had nothing in it.
   *
   * Narrowed the way every sibling in this file narrows: `readText`, both fields of
   * `readAttachmentMetadata`, and `mimeType` two lines below all refuse `""` as well as a
   * non-string, because an empty string is a value in good standing to `typeof` and an answer to
   * nobody.
   */
  if (type !== "url" || typeof value !== "string" || value === "") return null;
  return {
    url: value,
    ...(typeof mimeType === "string" && mimeType ? { mimeType } : {}),
  };
}

/**
 * WHAT A FILE IS DRAWN AS, DECIDED FROM THE BYTES WHEN THE BYTES HAVE BEEN READ, AND FROM THE
 * BROWSER'S GUESS ONLY WHEN THEY HAVE NOT.
 *
 * A staged attachment's `type` is a guess made before the file was uploaded and never revisited.
 * Verified against the installed SDK rather than assumed: `useAttachments.processFiles` sets
 * `type: getModalityFromMimeType(file.type)` on the placeholder, and that function maps everything
 * that is not `image/`, `audio/` or `video/` to `"document"`; when `onUpload` answers, the merge is
 * `{ ...att, source, status: "ready", thumbnail, metadata }`, which replaces the SOURCE and never
 * the `type`. So the stale guess and the server's answer sit side by side on the same object.
 *
 * THE DISAGREEMENT IS ENGINEERED, NOT EXOTIC. `composer/picked-files.ts` deliberately passes a
 * claim that names no format — `application/octet-stream`, or `""` — so that the server is the one
 * that decides, from `sniffMimeType` over the actual bytes. A PNG dragged out of an editor is
 * therefore an attachment whose `type` says `document` and whose source says `image/png`.
 *
 * IT IS NOT ONLY THE WRONG PICTURE, AND THE LOUD HALF IS THE ONE THAT MATTERS. A text file claimed
 * as an image draws an `<img>` the browser cannot decode, `onError` fires, and the tile asserts in
 * the file's own name that it is unavailable — telling somebody a file was deleted while it sits
 * there intact. That is the reason this function exists.
 *
 * The other direction used to be argued here as a cost and no longer is. `SentAttachmentTile` does
 * send a HEAD probe for a document and none for an image, and this paragraph claimed the probe
 * "costs the server the whole file out of Postgres", so that a mislabelled screenshot bought "a
 * megabyte read on every render of the transcript". The attachment route has since grown a HEAD
 * branch that selects `sizeBytes` and never the bytes, so what a mislabelled screenshot buys is one
 * cheap metadata round trip nobody needed. Still waste, not worth a sentence in this size — kept
 * only to say that the sentence it replaces is wrong, since two review rounds read it as current.
 *
 * `classifyAttachment` RATHER THAN `mimeType.startsWith("image/")`, and this is the load-bearing
 * choice. It is the same function `server/src/channels/attachment-parts.ts` gates on, so a picture
 * is drawn to the person exactly when a picture was put in front of the Bot; the two sides cannot
 * drift because they ask one question. It also settles HEIC correctly — an image by media type that
 * no `<img>` here can render, whose honest tile is the card naming the file.
 *
 * THE FALLBACK IS THE DECLARED TYPE, NOT `"document"`. `mimeType` is optional on both schemas, so a
 * part without one is well-formed rather than malformed, and today that is EVERY sent message: see
 * the note at the `modality` field in `toVisibleChatItems`. Collapsing them to file cards would
 * break every stored transcript that renders correctly now, which is a far larger population than
 * the mislabelled files this exists to fix.
 *
 * Exported because the QUEUE asks the same question of a parked message (`parkedTiles` in
 * `chat-transcript.tsx`) and a second copy of this rule is a second thing to get wrong. Those tiles
 * are meant to be the ones the turn will draw once it runs, so two rules that disagreed would show
 * as a tile changing shape at the moment of sending.
 */
export function attachmentModality(
  declaredType: string,
  mimeType?: string,
): "image" | "document" {
  if (mimeType === undefined) {
    return declaredType === "image" ? "image" : "document";
  }
  return classifyAttachment(mimeType) === "image" ? "image" : "document";
}

/**
 * A tool call with the three fields the transcript reads off it, checked rather than trusted.
 *
 * The same caution as `isReadablePart`, on the branch beside it: `toolCall.function.name` is read
 * three fields deep off whatever a live run put in the array, and the row it builds is keyed on the
 * id. Nothing between the run and here checks any of it.
 */
function isReadableToolCall(toolCall: unknown): toolCall is ToolCall {
  if (typeof toolCall !== "object" || toolCall === null) return false;
  const { id, function: called } = toolCall as {
    id?: unknown;
    function?: unknown;
  };
  if (typeof id !== "string") return false;
  if (typeof called !== "object" || called === null) return false;
  return typeof (called as { name?: unknown }).name === "string";
}

/** A tool result, as it arrives, its own message, pointing back at the call it answers. */
type ToolResultMessage = { role: "tool"; toolCallId: string; content?: string };

/**
 * A MESSAGE THAT IS AN OBJECT AT ALL AND CARRIES AN ID, which is a lower bar than any guard above
 * and was the one nobody had checked.
 *
 * Every other guard in this file defends the INSIDE of a message — a bad part, a bad tool call, a
 * `content` that is not what it claims. This defends the message itself, and it has to, because a
 * hole in the array throws EARLIER than any of them: `isToolResult` reads `.role` in the
 * results-gathering pass that runs before the projection begins, so `[null]` cost the whole array
 * rather than the one hole in it, and every careful skip below was bypassed on the way past.
 *
 * Same stakes the rest of the file was written for, and the same answer: `toVisibleChatItems` runs
 * inside `ChatTranscript`'s render, so the TypeError escapes into React and unmounts the channel
 * view. One malformed turn anywhere in a history and the conversation is a blank screen.
 *
 * Reachable for the reason `isReadablePart` gives: a stored message is parsed against a schema on
 * its way out of the database, but a LIVE one is whatever the run put in the array the agent hands
 * back, and nothing between that array and this function checks it.
 *
 * IT DOES NOT CHECK THE ID, AND `isDrawableMessage` BELOW IS WHERE THAT LIVES. Both passes need
 * the object check; only one of them keys anything on an id.
 */
function isReadableMessage(message: unknown): message is Readonly<Message> {
  return typeof message === "object" && message !== null;
}

/**
 * A MESSAGE THIS PROJECTION CAN KEY A ROW ON, which is the check `message.id` never had.
 *
 * IT IS THE FIELD THIS FILE WAS KEYED ON HARDEST WHILE TRUSTING IT MOST. `isReadableToolCall` below
 * has checked `toolCall.id` since the day it was written, with the reason in its own comment — "the
 * row it builds is keyed on the id". `message.id` is keyed on harder and was checked nowhere: it
 * becomes `VisibleChatItem.id`, which is DECLARED `string`, and downstream that one value is the
 * React key, `MessageScrollerItem`'s `messageId`, the turn-grouping key `anchorRowIds` and `turnOf`
 * cut apart at the last colon, and the key `openingStagger` hangs a row's entrance delay off.
 *
 * IT SURVIVED BECAUSE IT DOES NOT THROW — the same reason `readAttachmentMetadata` gives for its
 * own fields having gone unchecked, and the claim there that `metadata` was "the last unchecked
 * read in this file" was simply wrong; this was. A hole gets a text row `key={undefined}`, so React
 * warns and reconciles those rows by POSITION, and `data-message-id` is omitted so the scroller
 * never registers the row and it can never be a scroll anchor. The attachments row is quieter and
 * worse: `` `${message.id}:attachments` `` stringifies the hole, so every id-less turn in a history
 * collides on the literal `"undefined:attachments"` — one render key, one registration, one delay,
 * and two people's files drawn as one row.
 *
 * SEPARATE FROM `isReadableMessage` RATHER THAN FOLDED INTO IT, and the difference is which pass
 * runs it. The results-gathering pass above reads only `role`, `toolCallId` and `content` off a
 * tool result and keys the map on the TOOL CALL's id, which `isReadableToolCall` already checks; it
 * never keys anything on `message.id`. Refusing an id-less tool result there would drop the entry
 * from `results`, and the tool line it answers would then render as still-in-flight and shimmer for
 * ever — trading a real defect for a quieter one. So the object check guards both passes and the id
 * check guards only the pass that needs it.
 *
 * SKIPPING THE MESSAGE IS THE ANSWER RATHER THAN SYNTHESISING AN ID, because an id we invented
 * would be stable only within one render: `toVisibleChatItems` runs again on every chunk of a
 * streaming answer, so a counter or a `crypto.randomUUID()` would hand React a different key for
 * the same row on every frame and remount the message — entrance animation, scroll registration and
 * all — several times a second. A row nobody can key is a row this projection cannot draw, and
 * dropping it costs that row alone, which is the caution every other guard in this file takes.
 *
 * `""` IS REFUSED ALONGSIDE A NON-STRING, for the reason `readAttachmentMetadata` refuses an empty
 * `attachmentId`: it is a string, so a bare `typeof` admits it, and it names nothing. Two turns
 * carrying it collide on `":attachments"` exactly as two holes collide on `"undefined:attachments"`.
 */
function isDrawableMessage(message: Readonly<Message>): boolean {
  const { id } = message as { id?: unknown };
  return typeof id === "string" && id !== "";
}

/** The key of one tool call: its message and its id, unique even when the id is reused. */
function callKey(message: { id?: unknown }, toolCallId: string): string {
  return `${String(message.id)}:${toolCallId}`;
}

function isToolResult(
  message: Readonly<Message>,
): message is Readonly<Message> & ToolResultMessage {
  return message.role === "tool" && "toolCallId" in message;
}

export function toVisibleChatItems(
  messages: ReadonlyArray<Readonly<Message>>,
): VisibleChatItem[] {
  /*
   * Gather results first so calls render with their current completion state in the same pass.
   *
   * A model can reuse a call id in a later run of the conversation. A result answers the OLDEST call
   * with its id that is still waiting for one, so each run's call gets its own result, and not the
   * answer to an earlier run's call. The key of a call names its message, so it is unique even when
   * its id is not.
   */
  /*
   * Each result belongs to the latest call with its id that comes before it in the history, and the
   * last result for a call wins, as the gathering always did. A reused id is therefore split by where
   * each run's call sits in the history. A result that comes before any call with its id waits for the
   * first call that follows it.
   */
  const callsSeen = new Map<string, number>();
  const latestCall = new Map<string, string>();
  const resultOf = new Map<string, string | undefined>();
  const earlyResult = new Map<string, string | undefined>();
  const knownCalls = new Set<string>();
  for (const message of messages) {
    // Both passes over this array are guarded, not just this one: a guard on only the first would
    // move the throw into the flatMap below rather than remove it.
    if (!isReadableMessage(message)) continue;
    if (message.role === "assistant" && Array.isArray(message.toolCalls)) {
      for (const toolCall of message.toolCalls) {
        if (!isReadableToolCall(toolCall)) continue;
        const key = callKey(message, toolCall.id);
        if (knownCalls.has(key)) continue;
        knownCalls.add(key);
        callsSeen.set(toolCall.id, (callsSeen.get(toolCall.id) ?? 0) + 1);
        latestCall.set(toolCall.id, key);
        if (earlyResult.has(toolCall.id)) {
          resultOf.set(key, earlyResult.get(toolCall.id));
          earlyResult.delete(toolCall.id);
        }
      }
    }
    if (isToolResult(message)) {
      const content = readBack(message.toolCallId) ?? message.content;
      const key = latestCall.get(message.toolCallId);
      if (key !== undefined) resultOf.set(key, content);
      else earlyResult.set(message.toolCallId, content);
    }
  }

  /*
   * Sources gathered since the last spoken answer: the search and browser steps of one turn.
   * Inserted as a row immediately before the answer, which is where the reference places them.
   */
  const pendingSources = new Map<string, ResearchSource>();
  const addSources = (content: unknown) => {
    if (typeof content !== "string") return;
    for (const source of readResearchSources(content) ?? []) {
      if (!pendingSources.has(source.url))
        pendingSources.set(source.url, source);
    }
  };
  const items = messages.flatMap((message): VisibleChatItem[] => {
    if (!isReadableMessage(message)) return [];
    // Every row built below is keyed on `message.id`, including the one that keys on it by string
    // interpolation. See `isDrawableMessage` for why an unkeyable row is dropped rather than given
    // an id of our own.
    if (!isDrawableMessage(message)) return [];
    /*
     * NOTHING WRITTEN FOR A MODEL IS DRAWN (#622). A handoff's prompt lives on the agent like any
     * message — it is what the runner hands it — and drawn here it reads as something the person
     * typed, in English, naming a Bot by id. The id is the marker; see `internalMessageId`.
     */
    if (isInternalMessageId(message.id)) return [];

    if (message.role === "tool") {
      addSources(message.content);
      return [];
    }

    if (message.role === "reasoning") {
      const text = typeof message.content === "string" ? message.content : "";
      return text ? [{ kind: "reasoning", id: message.id, text }] : [];
    }

    if (message.role === "assistant") {
      const items: VisibleChatItem[] = [];
      /*
       * THE FILES COME FIRST, above the words. A Bot's answer about the report it produced reads as
       * an answer about the card above it, which is the order the reader needs; the same reason the
       * person's own attachments sit above their caption.
       */
      const delivered = readDeliveredFiles(message.content);
      if (delivered.length > 0) {
        items.push({
          kind: "delivered",
          id: `${message.id}:delivered`,
          files: delivered,
        });
      }
      /*
       * A REVISED SKILL SITS BELOW THE FILES and above the words, for the same reason: it is part of
       * what the turn produced, and the sentence that follows refers to it.
       */
      const revisions = readSkillRevisions(message.content);
      if (revisions.length > 0) {
        items.push({
          kind: "skill_revised",
          id: `${message.id}:skill-revised`,
          revisions,
        });
      }
      const routineParts = (
        message as unknown as { delegatedRoutines?: unknown }
      ).delegatedRoutines;
      const delegated = Array.isArray(routineParts)
        ? routineParts.filter(isDelegatedRoutinePart)
        : [];
      if (delegated.length)
        items.push({
          kind: "delegated_routine_created",
          id: `${message.id}:delegated-routine`,
          routines: delegated,
        });
      /*
       * `typeof`, NOT TRUTHINESS, and for the same reason the user branch below checks its own
       * content: a live turn is whatever the run produced, not whatever the type says. `[]` and
       * `{}` are both truthy, so both used to be pushed on as the `text` of a text item and handed
       * to the markdown renderer, which reads a string and throws on anything else — one flatMap
       * away from the throw the user branch was already defended against, and with the same cost:
       * the transcript renders this, so the exception unmounts the channel.
       *
       * AN ARRAY IS READ FOR ITS TEXT PARTS, which it was not before the delivered file existed. A
       * Bot's answer has always been a string here; a message carrying a `file` part is an array,
       * and reading only the string form would have drawn the card and silently dropped the
       * sentence that explains it. The parts are narrowed with `readText`, the same reader the
       * person's own turn uses, so an empty caption part still adds no line.
       */
      /*
       * THE TYPE SAYS AN ASSISTANT'S CONTENT IS A STRING, AND THE WIRE DISAGREES: a message that
       * carries a delivered file is an array of parts, and the `never` a plain narrowing produces
       * here is the compiler repeating a promise the runtime does not keep. `unknown` is the honest
       * type of what arrives, and the reads below narrow it.
       */
      const content: unknown = message.content;
      const words =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .map((part) => (isReadablePart(part) ? readText(part) : null))
                .filter((part) => part !== null)
                .join("\n")
            : "";
      if (words) {
        if (pendingSources.size > 0) {
          items.push({
            kind: "sources",
            id: `${message.id}:sources`,
            sources: [...pendingSources.values()],
          });
          pendingSources.clear();
        }
        const phase = readAssistantPhase(message);
        const interim = isInterimAssistantMessage(message);
        items.push({
          kind: "text",
          id: message.id,
          role: "assistant",
          text: words,
          ...(phase ? { phase } : {}),
          ...(interim ? { interim } : {}),
        });
      }
      // A `toolCalls` that is not a list is not iterable, and `for...of` reports that by throwing.
      for (const toolCall of Array.isArray(message.toolCalls)
        ? message.toolCalls
        : []) {
        // Read three fields deep off something nothing has validated: a hole in the array, or a
        // call with no `function`, threw before a single row could be drawn.
        if (!isReadableToolCall(toolCall)) continue;
        /*
         * The call that draws an interface is not a row of its own; the interface is.
         *
         * Its renderer shows the waiting message and then returns nothing, so once the interface has
         * arrived this leaves an empty item behind — invisible in itself, but still a child of a
         * `gap-6` column, so every generated interface gained a stray gap under it. The activity
         * beside it already shows its own progress while it is being written.
         */
        if (toolCall.function.name === GENERATE_SANDBOXED_UI) continue;
        const key = callKey(message, toolCall.id);
        /*
         * `render_ui` keeps its row: it says "Drawing an interface" while it streams and "Drew an
         * interface" once done, so the row is not the empty 24 px gap #3117 removed. Hiding it took
         * away the only line that told the person what the agent was doing.
         */
        const reused = (callsSeen.get(toolCall.id) ?? 0) > 1;
        items.push({
          kind: "tool",
          // One assistant message can carry multiple tool calls. A reused id is keyed by its message,
          // so two rows never share a key.
          id: reused ? key : toolCall.id,
          ...(reused ? { messageId: String(message.id) } : {}),
          /*
           * A copy, not the agent's object: the client appends argument chunks to the call it
           * already handed over, so a row comparing the call it drew with the next one would be
           * comparing an object with itself and never see the arguments grow.
           */
          toolCall: { ...toolCall, function: { ...toolCall.function } },
          ...(resultOf.has(key) ? { result: resultOf.get(key) } : {}),
        });
      }
      return items;
    }

    /*
     * Activities are their own messages, in order, beside the prose.
     *
     * Kept rather than dropped, which is what this projection used to do with every role it did not
     * name. A Bot that draws its own interface says nothing in `content` and calls no tool the
     * transcript can pair a result with — the whole answer is the activity. Falling through to the
     * bail below meant the turn rendered as silence.
     */
    if (message.role === "activity") {
      // A canvas surface with nothing in it yet (no root): no card that would open an empty canvas.
      if (isEmptyCanvasSurface(message)) return [];
      return [{ kind: "activity", id: message.id, message }];
    }

    if (message.role !== "user") return [];

    if (
      typeof message.content !== "string" &&
      !Array.isArray(message.content)
    ) {
      return [];
    }

    if (typeof message.content === "string") {
      const text = message.content;
      return text ? [{ kind: "text", id: message.id, role: "user", text }] : [];
    }

    const text = message.content
      .map((part) => (isReadablePart(part) ? readText(part) : null))
      .filter((part) => part !== null)
      .join("\n");

    /*
     * ATTACHMENTS FIRST, THEN THE CAPTION, which is the order they are read in and the order every
     * chat that carries files puts them in: the picture is what the sentence is about, so a
     * question that arrives above its own screenshot asks about something the reader has not seen
     * yet. This is the reverse of the parts' order inside the message — a composer sends the text
     * part first — and deliberately so; nothing downstream depends on matching the wire order, and
     * `anchorRowIds` picks whichever of these comes first, so a turn with a picture now anchors on
     * the picture.
     */
    const items: VisibleChatItem[] = [];

    /*
     * One row for all of them, with the caption appended after it (and absent rather than empty
     * when there is none). Only a `url` source ever reaches the browser this way —
     * `copilot.ts` swaps in the `data` source later, building the run — but a part is skipped
     * rather than thrown on if one ever did arrive here, and so is a part that is not a part at
     * all: see `isReadablePart`, and the whole-message caution above it that it extends.
     */
    const attachments: SentAttachment[] = [];
    message.content.forEach((part, index) => {
      if (!isReadablePart(part)) return;
      /*
       * THE SOURCE IS THE GATE AND `part.type` IS NOT, WHICH IS THE RULE THE SERVER ALREADY
       * APPLIES TO THE SAME PART.
       *
       * This used to require `part.type` to be `image` or `document`, and
       * `attachmentIdFor` in `server/src/channels/attachment-parts.ts` deliberately does the
       * opposite — its comment names gating on those two as "the alternative and is worse". AG-UI's
       * part union is `text | image | audio | video | document | binary`, and a client writing its
       * own message content can send any of the six naming one of our urls. The server therefore
       * RESOLVES such a part: it inlines the bytes into the run and stamps `attachedAt`, so the
       * sweeper spares the row. This file dropped it. The file went to the model, stayed on the
       * shelf for ever, and was drawn to the person who sent it nowhere at all — the one shape of
       * bug where the two sides disagreeing is invisible from either side alone.
       *
       * `readUrlSource` below is now the whole gate, and it is the same question the server asks:
       * is there a `url` source with something in it. A `text` part is unaffected, and that is not
       * luck — a well-formed one carries no `source` key, including all three the server
       * substitutes for an attachment it could not send (`unavailableNote`, `notIncludedNote` and
       * `unreadableNote` each write `{ type: "text", text }` and nothing else), so they all still
       * fall to `readText` and become the caption.
       *
       * WHAT THE PART TYPE IS STILL GOOD FOR IS THE MODALITY, AND ONLY AS A FALLBACK. It is handed
       * to `attachmentModality` below, which prefers the type the SERVER sniffed off the bytes
       * whenever the part carries one. So an `audio` part gets the file card rather than an `<img>`
       * that cannot decode — the honest tile for a kind this app has no viewer for — and a declared
       * type is never given the chance to claim a picture the bytes do not support.
       */
      const source = readUrlSource(part);
      if (source === null) return;
      const { url } = source;

      const metadata = readAttachmentMetadata(part);
      const attachmentId = metadata.attachmentId ?? attachmentIdFromUrl(url);

      attachments.push({
        // The PART's index, not the attachment's, so the id survives a caption being added or
        // removed above it and stays unique when one turn carries the same file twice. Counted
        // over the whole array, malformed parts included: skipping them in the count would
        // renumber every file after one and change the render key of a row already on screen.
        id: `${message.id}:${index}`,
        attachmentId,
        url,
        // Already narrowed to a non-empty string, or absent: see `readAttachmentMetadata`.
        ...(metadata.filename ? { filename: metadata.filename } : {}),
        ...(source.mimeType ? { mimeType: source.mimeType } : {}),
        /*
         * `source.mimeType` IS ALWAYS ABSENT HERE, AND THAT IS NO LONGER THE PROBLEM IT WAS.
         *
         * A sent message's part is built by `toAttachmentPart` in `channel-chat.tsx`, which writes
         * `source: { type: "url", value }` and carries no `mimeType` — so this call always falls
         * through to `part.type`. What changed is what `part.type` MEANS: that function now derives
         * it with this same `attachmentModality`, off the `mimeType` the server sniffed from the
         * bytes, instead of casting the browser's claim. The stored `type` is the corroborated
         * answer, so falling back to it is right rather than merely tolerable.
         *
         * The call keeps both arguments anyway. It costs nothing, it is the same rule the parked
         * tiles apply, and if a stored part ever does carry a `mimeType` — see the paragraph below,
         * which is the obvious way to fix history — this reads it without another change here.
         *
         * WHAT IS STILL WRONG IS HISTORY, AND ONLY HISTORY. A thread stored before that change kept
         * whatever the browser claimed, and no amount of client work will correct a row that is
         * already written. Putting it right means whoever serves a stored thread to the browser
         * supplying the type the attachment row already holds — a server change, written down here
         * rather than quietly half-done.
         */
        modality: attachmentModality(part.type, source.mimeType),
      });
    });

    if (attachments.length > 0) {
      items.push({
        kind: "attachments",
        // `turnOf` reads the message id back off this by cutting at the last colon, which is why
        // the suffix is a word rather than something that could be mistaken for one.
        id: `${message.id}:attachments`,
        attachments,
      });
    }

    if (text) items.push({ kind: "text", id: message.id, role: "user", text });

    return items;
  });

  if (pendingSources.size > 0) {
    items.push({
      kind: "sources",
      id: `sources:${messages.length}`,
      sources: [...pendingSources.values()],
    });
  }
  return items;
}

/**
 * THE LAST VISIBLE LIST, NOT THE RAW MESSAGES (#489 P2). A carried roster line (`following-…`) is
 * dropped only when a real person's row with the same words is in this same list — after every
 * visibility filter. If the real row is hidden here, or leaves in a replay, the carried row stays,
 * so the second device never shows the turn without the person's line.
 */
export function dropCarriedItems(
  items: readonly VisibleChatItem[],
): VisibleChatItem[] {
  const line = (text: string) => text.replace(/\s+/g, " ").trim();
  const real = new Set(
    items.flatMap((item) =>
      item.kind === "text" &&
      item.role === "user" &&
      !item.id.startsWith("following-")
        ? [line(item.text)]
        : [],
    ),
  );
  if (real.size === 0) return [...items];
  return items.filter(
    (item) =>
      !(
        item.kind === "text" &&
        item.id.startsWith("following-") &&
        real.has(line(item.text))
      ),
  );
}
