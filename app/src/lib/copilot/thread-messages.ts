import type { Message } from "@ag-ui/core";
import { MessageSchema } from "@ag-ui/core/schemas";
import { isInternalMessageId } from "@openbot/shared/handoff-markers";
import { tryClient } from "@/lib/client";
import { sanitizeSurface } from "./a2ui-sanitize";

/**
 * The messages a thread already holds, for restoring a conversation somebody comes back to.
 *
 * A plain fail-closed function rather than a query. Nothing caches it — the transcript this seeds is
 * then owned by the running agent, so a cached copy would be a second version of the same
 * conversation — and an unreadable history is not a reason to keep somebody from typing. Every
 * failure returns nothing and lets the composer open.
 *
 * WHAT ARRIVES HERE IS NOT TRUSTED. This used to end `stored as Message[]`, which is a cast rather
 * than a check: whatever the history store held was handed to `setMessages` and then to every
 * projection that reads a transcript. A turn shaped differently reached a renderer that dereferenced
 * `toolCall.function.arguments` and took the whole conversation down with it. One bad turn made a
 * thread unreadable.
 *
 * So each turn is parsed against the schema AG-UI ships, and one that does not parse is left out.
 * Checked here rather than in a projection because there are several projections and one history:
 * fixing it in the reader that is closest to the wire is what makes every consumer safe at once.
 *
 * BUT `{id, name, args}` IS NOT A CORRUPTION, AND TREATING IT AS ONE DELETED REAL WORK. That shape
 * was read as damage from an interrupted run and dropped. It is how the runtime persists every tool
 * call it stores, so dropping it meant every turn in which a Bot used a tool vanished on reload: the
 * transcript kept the sentence the Bot wrote and lost the browsing that produced it, the inline
 * screen went with it, and the footer said some messages could not be read. Observed against a live
 * thread, where every browsing turn was counted unreadable and every one of them was well formed in
 * the store's own dialect.
 *
 * So it is translated rather than refused. The check stays for turns that really are malformed; a
 * reader is entitled to insist on one shape, but not to throw away the history because the writer
 * spells it another way.
 */

/**
 * What a read gives back: the turns that parsed, and how many did not.
 *
 * The count is returned rather than logged. A turn quietly missing from a record people read back is
 * worse than a visible failure — it is a conversation that reads as though it never had that message,
 * with nothing to say otherwise. The caller is expected to say so on screen.
 */
export type StoredThread = {
  messages: Message[];
  /** When the server first saw each message, by message id (#490). Absent on an older server. */
  messageTimes?: Record<string, string>;
  /**
   * The id of the oldest message in this page when older messages remain (#610). Absent on a full
   * read, which is every caller that does not ask for a page.
   */
  nextCursor?: string | null;
  /** Zero on every ordinary read. Above zero means the history store holds something unreadable. */
  unreadable: number;
  /**
   * `"unavailable"` means the history endpoint failed or could not be read. It is not evidence that
   * the thread is empty or belongs to another project.
   */
  availability: "ready" | "unavailable";
  /**
   * Set on a shared read given up at {@link HISTORY_READ_CEILING_MS} with no answer from the store.
   * Asking again at once would only have the store build the same history again.
   */
  noAnswer?: true;
  /**
   * The run `seq` this page's transcript was cut from (#670). Page 2 sends it back so both pages
   * come from the same run, and a cursor is never looked up in a run that moved.
   */
  snapshot?: number | null;
  /**
   * The page's snapshot or cursor is gone: the server answered `409 { retry: true }` and the read
   * must start again from page 1 (`readOpeningThread`).
   */
  retry?: true;
};

const UNAVAILABLE_THREAD: StoredThread = {
  messages: [],
  unreadable: 0,
  availability: "unavailable",
};

const NO_ANSWER_THREAD: StoredThread = {
  ...UNAVAILABLE_THREAD,
  noAnswer: true,
};

const THREAD_MESSAGES_DEADLINE_MS = 1500;

/**
 * How long a shared read of a thread's history is let run before it is given up.
 *
 * A LONG CONVERSATION TAKES SECONDS TO READ, AND THAT IS NOT A FAILURE. The store builds the whole
 * history for every read, so the read of a conversation with a long history takes several seconds
 * however healthy everything is. It used to be cut off at the 1.5 seconds a message waiting to be
 * sent can afford, counted as a failure, and asked again, up to five times on one opening, each one
 * cut off the same way. None of them could answer, so the conversation opened empty and said it
 * couldn't load earlier messages; and the store went on building every one of those histories to
 * the end, because only the browser had stopped listening, which made each read after them slower
 * still.
 *
 * So a shared read runs until it answers, up to this, and whoever asks for the same thread while it
 * is on its way waits for the same answer rather than asking again.
 */
export const HISTORY_READ_CEILING_MS = 15_000;

/**
 * How many messages a conversation opens with (#610). The person reads the newest page; older pages
 * are asked for by `nextCursor` as they reach the top, so opening a long thread does not download
 * or draw the whole thing.
 */
export const THREAD_MESSAGES_PAGE_SIZE = 50;

/**
 * The most a page of {@link readEveryPage} asks for. The local store answers at most 100 messages in
 * one page (`server/src/copilot.ts`), so a walk of the whole conversation asks for that and follows
 * the cursor; a hosted store that caps lower simply answers shorter pages.
 */
export const EVERY_PAGE_SIZE = 100;

/**
 * How many pages a bounded look-back may walk when it is looking for something recent: a person's
 * line, the answer to a tool call, the reply a broken stream drew. Four pages of
 * {@link THREAD_MESSAGES_PAGE_SIZE} cover 200 messages, far more than the live window holds; the cap
 * keeps a store that never answers `nextCursor: null` from turning one search into a full scan.
 */
export const RECENT_MESSAGES_PAGES = 4;

/** How long a bounded look-back may spend in total before it answers with what it has. */
export const RECENT_READ_BUDGET_MS = 3_000;

/**
 * The reads one open conversation shares: its opening's read, the read after a slow join and the
 * refreshes after them are one request while it is on its way. One per conversation on screen
 * ({@link readShare}), so a conversation never takes an answer another one asked for.
 */
export type ReadShare = Map<string, Promise<StoredThread>>;

/** A new {@link ReadShare}, for a conversation as it is put on screen. */
export function readShare(): ReadShare {
  return new Map();
}

export type ReadThreadMessagesOptions = {
  /**
   * How long this caller waits before it is told the history is unavailable. Shorter only in tests
   * for an unshared read; production uses the mount/send ordering deadline unless it says more.
   */
  deadlineMs?: number;
  /**
   * Join a read of the same thread on its way in this share instead of starting another, and let
   * the read run past this caller's deadline (to {@link HISTORY_READ_CEILING_MS}) so the next caller
   * gets its answer. For the reads a conversation makes as it opens and refreshes; a read that must
   * see what was stored after it was asked (a turn's own read-back) leaves it unset.
   */
  share?: ReadShare;
  /**
   * With `share`: ask the store again rather than join a read already on its way, which began before
   * what this read is for (a Bot's turn just stored). Later reads in the share join this one.
   */
  fresh?: boolean;
  /** Shorter only in tests: how long a shared read runs before it is given up. */
  ceilingMs?: number;
  /**
   * How many messages to read (#610). Absent reads the whole history, as every caller did before
   * pagination; the conversation's opening asks for one page and reaches older ones by `cursor`.
   */
  limit?: number;
  /** The `nextCursor` of the page already loaded: read the page before it. */
  cursor?: string;
  /** The run page 1 was cut from (#670): read this page from the same run, never the head. */
  snapshot?: number | null;
};

/** How many pages the opening may walk back to find the start of the turn it landed in. */
const OPENING_PAGES = 6;

/**
 * Whether a page begins in the middle of a turn (#670).
 *
 * A tool result is only drawable with the assistant call that produced it, and a report after the
 * work is only visible if the turn that produced it is in the page. A page cut anywhere after the
 * person's message starts with a tool, a reasoning or an assistant message; the opening walks back
 * until it reaches the person's message (or the start of the thread) so the turn can be drawn.
 */
export function startsMidTurn(messages: readonly Message[]): boolean {
  return messages.length > 0 && messages[0]?.role !== "user";
}

/**
 * Whether a page holds something a person can read (#670): their own words, or a Bot's answer with
 * words in it. An assistant message carrying only tool calls is the Bot's work, not a reply: a page
 * of those draws as an empty conversation, and it must never be shown as if it were the opening.
 */
export function hasVisibleMessage(messages: readonly Message[]): boolean {
  return messages.some((message) => {
    if (message.role === "user") return true;
    if (message.role !== "assistant") return false;
    // The schema types assistant content as a string, but the runtime also stores parts (#559).
    const content: unknown = message.content;
    if (typeof content === "string") return content.trim().length > 0;
    if (!Array.isArray(content)) return false;
    return content.some(
      (part: unknown) =>
        part &&
        typeof part === "object" &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string" &&
        (part as { text: string }).text.trim().length > 0,
    );
  });
}

/**
 * The opening read: the newest page, plus the earlier pages a mid-turn cut needs.
 *
 * The extra reads use the page's own cursor and stop when the oldest message is the person's, so
 * the whole turn — its calls, its work and its report — is in the page. The share is kept, so a refresh of the same page joins the read already on its way.
 */
/** The short wait before page 1 is read again after a 409, so a save in flight can settle. */
const RETRY_FROM_PAGE_1_MS = 250;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * A page that parsed but holds nothing a person can read is not a ready opening (#670): it would
 * draw as an empty conversation with no notice. The caller then shows the notice and its retry,
 * while the page it did get is still in the transcript.
 */
function visibleOpening(stored: StoredThread): StoredThread {
  if (
    stored.availability === "ready" &&
    stored.messages.length > 0 &&
    !hasVisibleMessage(stored.messages)
  )
    return { ...stored, availability: "unavailable" };
  return stored;
}

export async function readOpeningThread(
  threadId: string,
  agentId: string,
  options: Omit<ReadThreadMessagesOptions, "cursor"> = {},
): Promise<StoredThread> {
  let restarted = false;
  for (;;) {
    // janela do chamador: a abertura lê a página que o chamador pediu, com o limite dele.
    let stored = await readThreadMessages(threadId, agentId, options);
    /*
     * THE SNAPSHOT IS GONE (`409 { retry: true }`): read page 1 again, once, with a short wait. The
     * new page brings its own snapshot, and the pages after it are cut from that one.
     */
    if (stored.retry) {
      if (restarted) return UNAVAILABLE_THREAD;
      restarted = true;
      await pause(RETRY_FROM_PAGE_1_MS);
      continue;
    }
    if (stored.availability !== "ready" || !startsMidTurn(stored.messages))
      return visibleOpening(stored);
    const snapshot = stored.snapshot;
    let messages = stored.messages;
    let messageTimes = stored.messageTimes ?? {};
    let unreadable = stored.unreadable;
    let cursor = stored.nextCursor ?? undefined;
    let lost = false;
    /*
     * Every page after the first is read from the first page's snapshot (#670): a run that ends or
     * starts between two pages cannot move the cursor out from under the opening.
     */
    for (let page = 1; page < OPENING_PAGES && cursor; page += 1) {
      // janela do chamador: a página anterior, no cursor e no limite que o chamador deu.
      const older = await readThreadMessages(threadId, agentId, {
        ...options,
        cursor,
        ...(snapshot !== undefined ? { snapshot } : {}),
      });
      if (older.retry) {
        lost = true;
        break;
      }
      if (older.availability !== "ready") break;
      messages = [...older.messages, ...messages];
      messageTimes = { ...(older.messageTimes ?? {}), ...messageTimes };
      unreadable += older.unreadable;
      cursor = older.nextCursor ?? undefined;
      stored = older;
      if (!startsMidTurn(messages)) break;
    }
    if (lost) {
      if (restarted)
        return { ...visibleOpening(stored), availability: "unavailable" };
      restarted = true;
      await pause(RETRY_FROM_PAGE_1_MS);
      continue;
    }
    return visibleOpening({
      ...stored,
      messages,
      messageTimes,
      unreadable,
      nextCursor: cursor ?? null,
    });
  }
}

export type ReadRecentPagesOptions = {
  /** How many messages each page holds. Defaults to the conversation's own opening page. */
  pageSize?: number;
  /** The most pages walked back, including the newest one. */
  maxPages?: number;
  /** The whole look-back's budget, not one page's. */
  deadlineMs?: number;
  /** Stop once the messages read so far are enough: the line, the answer, the reply is here. */
  until?: (messages: readonly Message[]) => boolean;
};

/**
 * The newest messages of a conversation, walking back only while the caller still needs more.
 *
 * THE LOOK-BACK IS FOR SOMETHING THAT JUST HAPPENED, so the newest page almost always holds it: a
 * line another device stored, the answer to a call the screen holds, the reply a broken stream
 * drew. Reading the whole conversation for those was how one recovery path downloaded and parsed
 * 109 MB. Each page is a separate read the store answers from a window, and the walk stops at
 * {@link RECENT_MESSAGES_PAGES} even if `until` never says yes.
 *
 * A page that fails after the first is not a failure of the look-back: the caller gets the pages
 * that did arrive and can decide. The first page failing is `unavailable`, as every other read.
 */
export async function readRecentPages(
  threadId: string,
  agentId: string,
  options: ReadRecentPagesOptions = {},
): Promise<StoredThread> {
  const pageSize = options.pageSize ?? THREAD_MESSAGES_PAGE_SIZE;
  const maxPages = Math.max(1, options.maxPages ?? RECENT_MESSAGES_PAGES);
  const deadlineMs = options.deadlineMs ?? RECENT_READ_BUDGET_MS;
  const startedAt = Date.now();
  const remaining = () => deadlineMs - (Date.now() - startedAt);

  const first = await readThreadMessages(threadId, agentId, {
    limit: pageSize,
    deadlineMs,
  });
  if (first.availability !== "ready" || first.retry === true) return first;
  const pages: Message[][] = [first.messages];
  const messageTimes: Record<string, string> = {
    ...(first.messageTimes ?? {}),
  };
  let unreadable = first.unreadable;
  let cursor = first.nextCursor ?? undefined;
  const snapshot = first.snapshot;
  let read = 1;
  /*
   * THE FIRST PAGE IS CHECKED BEFORE ASKING FOR ANOTHER. A person's line is usually here, and a
   * search that does not need the page behind it must not pay for one.
   */
  while (
    cursor !== undefined &&
    read < maxPages &&
    !(options.until?.([...pages].flat()) ?? false)
  ) {
    const left = remaining();
    if (left <= 0) break;
    const older = await readThreadMessages(threadId, agentId, {
      limit: pageSize,
      cursor,
      deadlineMs: left,
      ...(snapshot !== undefined ? { snapshot } : {}),
    });
    if (older.availability !== "ready" || older.retry === true) break;
    pages.unshift(older.messages);
    Object.assign(messageTimes, older.messageTimes ?? {});
    unreadable += older.unreadable;
    cursor = older.nextCursor ?? undefined;
    read += 1;
  }
  return {
    messages: pages.flat(),
    messageTimes,
    unreadable,
    availability: "ready",
    ...(snapshot !== undefined ? { snapshot } : {}),
    nextCursor: cursor ?? null,
  };
}

/**
 * Every stored message of a conversation, read a page at a time from the newest back to the first.
 *
 * FOR THE ONE THING THAT MUST CARRY ALL OF IT: a run the server could not put the older history back
 * in front of (`run-parts.ts`). It used to ask once and receive the whole thread, which the server
 * read and parsed in one go. Now the browser walks the same pages the conversation exposes, and the
 * server never builds the whole history for one answer. Any page that fails makes the whole read
 * unavailable: a run must not be sent a part of its conversation as though it were all of it.
 */
export async function readEveryPage(
  threadId: string,
  agentId: string,
  options: { pageSize?: number; ceilingMs?: number } = {},
): Promise<StoredThread> {
  const pageSize = options.pageSize ?? EVERY_PAGE_SIZE;
  const ceilingMs = options.ceilingMs ?? HISTORY_READ_CEILING_MS;
  const startedAt = Date.now();
  const remaining = () => ceilingMs - (Date.now() - startedAt);

  const first = await readThreadMessages(threadId, agentId, {
    limit: pageSize,
    deadlineMs: ceilingMs,
  });
  if (first.availability !== "ready" || first.retry === true)
    return UNAVAILABLE_THREAD;
  const pages: Message[][] = [first.messages];
  const messageTimes: Record<string, string> = {
    ...(first.messageTimes ?? {}),
  };
  let unreadable = first.unreadable;
  let cursor = first.nextCursor ?? undefined;
  const snapshot = first.snapshot;
  while (cursor !== undefined) {
    const left = remaining();
    if (left <= 0) return UNAVAILABLE_THREAD;
    const older = await readThreadMessages(threadId, agentId, {
      limit: pageSize,
      cursor,
      deadlineMs: left,
      ...(snapshot !== undefined ? { snapshot } : {}),
    });
    if (older.availability !== "ready" || older.retry === true)
      return UNAVAILABLE_THREAD;
    pages.unshift(older.messages);
    Object.assign(messageTimes, older.messageTimes ?? {});
    unreadable += older.unreadable;
    cursor = older.nextCursor ?? undefined;
  }
  return {
    messages: pages.flat(),
    messageTimes,
    unreadable,
    availability: "ready",
    ...(snapshot !== undefined ? { snapshot } : {}),
    nextCursor: null,
  };
}

/**
 * The turns that parse, kept in order, and a count of the ones that did not.
 *
 * Exported so it can be tested against real stored shapes without a server. Takes `unknown[]`
 * because that is honestly what the wire gives.
 *
 * THE ORIGINAL OBJECT IS KEPT, not `parsed.data`. Zod strips keys a schema does not name, so
 * returning the parsed copy would quietly drop anything the runtime carries and this file has not
 * heard of — turning a validation step into a silent rewrite of every message that passed. The parse
 * is asked whether the turn is well formed; it is not asked to decide what the turn contains.
 */
export function readableTurns(stored: readonly unknown[]): StoredThread {
  const messages: Message[] = [];
  let unreadable = 0;

  for (const turn of stored) {
    /*
     * AN INSTRUCTION WRITTEN FOR A MODEL IS NOT A TURN (#622). A handoff's prompt persists with the
     * run's snapshot, and restoring it would draw the sentence that made the Bot speak — in
     * English, naming a Bot by its id — as something the person typed. Not counted unreadable: the
     * turn is well formed, and it is simply not theirs.
     */
    if (
      typeof turn === "object" &&
      turn !== null &&
      isInternalMessageId((turn as { id?: unknown }).id)
    )
      continue;
    const candidate = withCurrentA2uiVersion(
      withNormalisedToolCalls(withoutNullAssistantContent(turn)),
    );
    if (MessageSchema.safeParse(withoutDeliveredFiles(candidate)).success) {
      messages.push(candidate as Message);
    } else {
      unreadable += 1;
    }
  }

  return { messages, unreadable, availability: "ready" };
}

/**
 * AG-UI'S ASSISTANT SCHEMA DOES NOT KNOW CONTENT PARTS, AND THE TEAM'S ARE (#559). A Bot that shares
 * a file has it written onto the stored assistant message as `{type: "file", fileId, name, size,
 * mimeType, kind}`; the schema's assistant content is a plain string, so the whole turn failed to
 * parse and was counted unreadable — the file's card never survived a reload, and the turn around
 * it disappeared from the record. The check below is asked about the turn with its parts flattened
 * to their text and the delivered files left out; everything else still validates, and the turn
 * returned is the original one, parts included. The parts themselves are read field by field by the
 * projections that draw them.
 */
function isDeliveredFile(part: unknown): boolean {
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
}

function withoutDeliveredFiles(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const record = turn as Record<string, unknown>;
  if (record.role !== "assistant" || !Array.isArray(record.content))
    return turn;
  const text = record.content
    .filter((part) => !isDeliveredFile(part))
    .flatMap((part) => {
      if (!part || typeof part !== "object") return [];
      const value = part as Record<string, unknown>;
      return value.type === "text" && typeof value.text === "string"
        ? [value.text]
        : [];
    })
    .join("\n");
  return { ...record, content: text };
}

/**
 * An assistant turn whose content is `null`, read as one that simply has no content.
 *
 * The schema makes an assistant's content optional and does not allow it to be null, so the two say
 * the same thing and only one parses. A turn that called a tool and said nothing alongside it is
 * written exactly that way, so this dropped the browsing and kept nothing in its place: the same
 * loss the tool-call dialect caused, arriving by a different route.
 *
 * ASSISTANT ONLY. A user turn's content is required, and `content: null` there is not a message
 * somebody sent; it used to reach a projection and draw as a blank line, which is why it is refused
 * and counted rather than quietly shown. That decision stands.
 */
function withoutNullAssistantContent(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const record = turn as Record<string, unknown>;
  if (record.role !== "assistant" || record.content !== null) return turn;
  const { content: _dropped, ...rest } = record;
  return rest;
}

/**
 * The A2UI version CopilotKit reads, and the spelling of the same version that CopilotKit 1.83 wrote.
 *
 * 1.84 spells A2UI 1.0 `"1.0"`, as Google's A2UI SDKs do, and refuses an operation that says
 * `"v1.0"` (CopilotKit #8155, which migrates nothing). Every interface a Bot drew on 1.83 is stored
 * with `"v1.0"`, so a conversation from before the upgrade drew none of them when it was reopened.
 */
const A2UI_VERSION = "1.0";
const STORED_A2UI_VERSION = "v1.0";

/**
 * A generated interface written in 1.83's spelling, in the one CopilotKit reads now.
 *
 * Only a surface activity's operations that say `"v1.0"` change, and only their `version`: both
 * spellings name the same version, so nothing else about the interface does. Any other turn, and a
 * surface already in `"1.0"`, is returned as it came.
 */
/**
 * The stored spelling brought to 1.0 **and** every component the catalog does not know replaced by a
 * notice. One pass, because both rewrite the same field and two passes would rebuild the activity
 * twice for the common case where neither changes anything (#107).
 */
function withCurrentA2uiVersion(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const record = turn as Record<string, unknown>;
  if (
    record.role !== "activity" ||
    record.activityType !== "generative-ui-surface" ||
    typeof record.content !== "object" ||
    record.content === null
  )
    return turn;
  const content = record.content as Record<string, unknown>;
  const operations = content.operations;
  /*
   * A component the catalog does not know is replaced by a notice in the person's language before
   * the SDK sees it: left in, it takes the whole surface down with it. See `a2ui-sanitize.ts`.
   */
  const sanitized = sanitizeSurface(content);
  if (
    sanitized.content === content &&
    (!Array.isArray(operations) || !operations.some(isStoredA2uiVersion))
  )
    return turn;
  const kept =
    typeof sanitized.content === "object" && sanitized.content !== null
      ? (sanitized.content as Record<string, unknown>)
      : content;
  const nextOperations = kept.operations;
  return {
    ...record,
    content: {
      ...kept,
      operations: Array.isArray(nextOperations)
        ? nextOperations.map((operation) =>
            isStoredA2uiVersion(operation)
              ? { ...operation, version: A2UI_VERSION }
              : operation,
          )
        : nextOperations,
    },
  };
}

function isStoredA2uiVersion(
  operation: unknown,
): operation is Record<string, unknown> {
  return (
    typeof operation === "object" &&
    operation !== null &&
    (operation as { version?: unknown }).version === STORED_A2UI_VERSION
  );
}

/**
 * {@link withCurrentA2uiVersion} over a transcript that reached the browser some other way than this
 * reader: the gateway's snapshot when a conversation is joined. The same array when nothing changed.
 */
export function withCurrentA2uiVersions(messages: Message[]): Message[] {
  let changed = false;
  const current = messages.map((message) => {
    const translated = withCurrentA2uiVersion(message) as Message;
    if (translated !== message) changed = true;
    return translated;
  });
  return changed ? current : messages;
}

/** A tool call as the history store writes one. */
type StoredToolCall = { id?: unknown; name?: unknown; args?: unknown };

/**
 * The store's dialect for a tool call, in the shape AG-UI describes.
 *
 * `{id, name, args}` becomes `{id, type: "function", function: {name, arguments}}`. Only the array is
 * rebuilt and only when every entry is in that dialect: a turn already in AG-UI's shape is returned
 * untouched, and a mixed or unrecognised array is left exactly as it came so the parse below still
 * refuses it rather than this quietly inventing something.
 *
 * The rest of the message is spread through unchanged, for the same reason `parsed.data` is not used
 * anywhere here: a reader that rewrites what it does not recognise is worse than one that refuses it.
 */
function withNormalisedToolCalls(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const calls = (turn as { toolCalls?: unknown }).toolCalls;
  if (!Array.isArray(calls) || calls.length === 0) return turn;

  const isStoredDialect = (call: unknown): call is StoredToolCall =>
    typeof call === "object" &&
    call !== null &&
    "name" in call &&
    "args" in call &&
    !("function" in call);
  if (!calls.every(isStoredDialect)) return turn;

  return {
    ...(turn as Record<string, unknown>),
    toolCalls: calls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: argumentsOf(call.args) },
    })),
  };
}

/**
 * The arguments, as a string, because that is what the protocol says they are.
 *
 * AG-UI types `arguments` as a string and the store is under no such obligation: it holds whatever
 * the run put there, which for a tool called with structured input is an object. Passing that through
 * produced a call that looked translated and still failed validation, so the turn was dropped anyway.
 * That is this whole function's bug one layer down, which is a good reason to be explicit here rather
 * than to trust the shapes to line up.
 *
 * A string is already right and is left exactly as it is, down to its whitespace: it may be a
 * fragment of a stream that was never valid JSON, and re-encoding it would change what the model
 * actually said. Anything else is encoded. `undefined` becomes `"{}"`, which is what a call with no
 * arguments means and what every reader of this field expects to parse.
 */
function argumentsOf(args: unknown): string {
  if (typeof args === "string") return args;
  if (args === undefined || args === null) return "{}";
  try {
    return JSON.stringify(args);
  } catch {
    // Circular, or something else that cannot be encoded. An empty object is a call the reader can
    // parse; a throw here would lose the whole conversation over one malformed argument list.
    return "{}";
  }
}

/** One request for a thread's stored messages. Never rejects: a failure is unavailable history. */
async function fetchThread(
  threadId: string,
  agentId: string,
  signal: AbortSignal,
  page: { limit?: number; cursor?: string; snapshot?: number | null } = {},
): Promise<StoredThread> {
  try {
    const query = new URLSearchParams({ agentId });
    if (page.limit !== undefined) query.set("limit", String(page.limit));
    if (page.cursor !== undefined) query.set("cursor", page.cursor);
    /*
     * A PAGE IS CUT FROM THE RUN PAGE 1 WAS (#670). The server pins the page to this snapshot, so a
     * run that ends or starts between two pages cannot make the cursor vanish.
     */
    if (page.snapshot !== undefined && page.snapshot !== null)
      query.set("snapshot", String(page.snapshot));
    // janela do chamador: o endereço leva a página pedida por quem chamou, nunca o limite implícito.
    const response = await tryClient(
      `/api/runtime/threads/${encodeURIComponent(threadId)}/messages?${query}`,
      { signal },
    );
    /*
     * THE SNAPSHOT OR CURSOR IS GONE: 409 `{ retry: true }`, never a dead end. The opening starts
     * again from page 1, once, with a short wait (`readOpeningThread`).
     */
    if (response.status === 409) {
      const refusal = (await response.json().catch(() => null)) as {
        retry?: unknown;
      } | null;
      if (refusal?.retry === true)
        return { ...UNAVAILABLE_THREAD, retry: true };
      return UNAVAILABLE_THREAD;
    }
    if (!response.ok) return UNAVAILABLE_THREAD;
    const body: unknown = await response.json();
    const stored =
      typeof body === "object" && body !== null && "messages" in body
        ? body.messages
        : null;
    if (!Array.isArray(stored)) return UNAVAILABLE_THREAD;
    const times =
      typeof body === "object" &&
      body !== null &&
      "messageTimes" in body &&
      typeof body.messageTimes === "object" &&
      body.messageTimes !== null
        ? (body.messageTimes as Record<string, string>)
        : {};
    const pageBody =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : null;
    const nextCursor =
      pageBody &&
      "nextCursor" in pageBody &&
      (typeof pageBody.nextCursor === "string" || pageBody.nextCursor === null)
        ? pageBody.nextCursor
        : undefined;
    const snapshot =
      pageBody &&
      typeof pageBody.snapshot === "number" &&
      Number.isInteger(pageBody.snapshot) &&
      pageBody.snapshot > 0
        ? pageBody.snapshot
        : null;
    return {
      ...readableTurns(stored),
      messageTimes: times,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
      ...(snapshot !== null ? { snapshot } : {}),
    };
  } catch {
    return UNAVAILABLE_THREAD;
  }
}

/**
 * The read of this thread already on its way, or a new one. It is not stopped when a caller stops
 * waiting for it: stopping it here would not stop the store building the history, only throw the
 * answer away. It is given up only at the ceiling.
 */
function sharedRead(
  share: ReadShare,
  threadId: string,
  agentId: string,
  options: {
    ceilingMs: number;
    fresh: boolean;
    limit?: number;
    cursor?: string;
    snapshot?: number | null;
  },
): Promise<StoredThread> {
  const key = JSON.stringify([
    threadId,
    agentId,
    options.limit ?? null,
    options.cursor ?? null,
    options.snapshot ?? null,
  ]);
  const onItsWay = share.get(key);
  if (onItsWay && !options.fresh) return onItsWay;
  const controller = new AbortController();
  const ceiling = setTimeout(() => controller.abort(), options.ceilingMs);
  const read = fetchThread(threadId, agentId, controller.signal, {
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
    ...(options.snapshot !== undefined ? { snapshot: options.snapshot } : {}),
  })
    .then((stored) => (controller.signal.aborted ? NO_ANSWER_THREAD : stored))
    .finally(() => {
      clearTimeout(ceiling);
      // What it found is not kept: the next read asks again, for what is stored by then.
      if (share.get(key) === read) share.delete(key);
    });
  share.set(key, read);
  return read;
}

export async function readThreadMessages(
  threadId: string,
  agentId: string,
  options: ReadThreadMessagesOptions = {},
): Promise<StoredThread> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadlineMs = options.deadlineMs ?? THREAD_MESSAGES_DEADLINE_MS;
  const ceilingMs = options.ceilingMs ?? HISTORY_READ_CEILING_MS;
  const read = options.share
    ? sharedRead(options.share, threadId, agentId, {
        ceilingMs,
        fresh: options.fresh === true,
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
        ...(options.snapshot !== undefined
          ? { snapshot: options.snapshot }
          : {}),
      })
    : fetchThread(threadId, agentId, controller.signal, {
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
        ...(options.snapshot !== undefined
          ? { snapshot: options.snapshot }
          : {}),
      });
  // A caller that waits as long as the read may run waits for the read, which ends by the ceiling.
  if (options.share && deadlineMs >= ceilingMs) return read;

  try {
    const deadline = new Promise<StoredThread>((resolve) => {
      timeout = setTimeout(() => {
        // Only a read of this caller's own is stopped; a shared one goes on for the next caller.
        if (!options.share) controller.abort();
        resolve(UNAVAILABLE_THREAD);
      }, deadlineMs);
    });

    return await Promise.race([read, deadline]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}
