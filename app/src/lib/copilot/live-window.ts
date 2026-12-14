// Ported from CopilotKit/OpenBot #3310 and #3343 (MIT).
import type { Message } from "@ag-ui/core";
import { withoutPartNote } from "@openbot/shared/read-result-part";
import { researchRoleOfToolName } from "@openbot/shared/research";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { codingLook } from "@/lib/copilot/coding-calls";
import {
  readThreadMessages,
  THREAD_MESSAGES_PAGE_SIZE,
} from "@/lib/copilot/thread-messages";
import { asText } from "@/lib/plugins/tool-result";
import type { AbstractAgent } from "@/lib/turno-chat";

/**
 * A conversation followed live keeps its older steps' results short, and reads one back when its
 * step is opened.
 */

/** How many of the newest messages keep their results whole: one opening page. */
export const KEPT_WHOLE = THREAD_MESSAGES_PAGE_SIZE;

/** A result shorter than this is kept whole whatever its age. */
export const SHORTEN_FROM = 4_000;

/** How much of a cut result's opening is kept: past what any line reads of it. */
export const KEPT_OPENING = 300;

/** Steps whose results are never cut because their answers feed live panes. */
const KEPT_TOOLS = /^(computer_|browser_|desktop_|host_)/;

/** Where a cut result can be read back from: the message after it, read before. */
type CutResult = { threadId: string; agentId: string; before: string };

/** The cut results, by the id of their call. */
const cut = new Map<string, CutResult>();
/** The cut results' message ids, by thread: what a run sent from here leaves to the server. */
const cutMessages = new Map<string, Set<string>>();

/** How a cut result says it was cut, between its opening and its part note. */
export const CUT_MARK = "\n\n[…]\n\n";

export function shortened(content: string): string | null {
  if (content.length < SHORTEN_FROM) return null;
  const text = asText(content);
  const encoded = text !== content;
  const { text: body, part } = withoutPartNote(text);
  const note = part === undefined ? "" : text.slice(body.length);
  const short = `${body.slice(0, KEPT_OPENING)}${CUT_MARK}${note.trimStart()}`;
  if (short.length >= text.length) return null;
  return encoded ? JSON.stringify(short) : short;
}

function callsOf(
  messages: readonly Message[],
): Map<string, { name: string; args: string }> {
  const calls = new Map<string, { name: string; args: string }>();
  for (const message of messages)
    if (message.role === "assistant")
      for (const call of message.toolCalls ?? [])
        calls.set(call.id, {
          name: call.function.name,
          args: call.function.arguments,
        });
  return calls;
}

function keptWhole(call: { name: string; args: string } | undefined): boolean {
  if (!call) return true;
  return (
    KEPT_TOOLS.test(call.name) ||
    call.name === SUBAGENT_TOOL ||
    researchRoleOfToolName(call.name) !== null ||
    codingLook(call.name, call.args) !== null
  );
}

export function shortenOlderResults(
  messages: readonly Message[],
  where: { threadId: string; agentId: string },
): Message[] | null {
  const last = messages.length - KEPT_WHOLE;
  let calls: Map<string, { name: string; args: string }> | undefined;
  let changed: Message[] | null = null;
  for (let at = 0; at < last; at += 1) {
    const message = messages[at];
    const next = messages[at + 1];
    if (
      message?.role !== "tool" ||
      typeof message.content !== "string" ||
      message.content.length < SHORTEN_FROM ||
      !next
    )
      continue;
    calls ??= callsOf(messages);
    if (keptWhole(calls.get(message.toolCallId))) continue;
    const short = shortened(message.content);
    if (short === null) continue;
    changed ??= messages.slice();
    changed[at] = { ...message, content: short };
    cut.set(message.toolCallId, { ...where, before: next.id });
    let ids = cutMessages.get(where.threadId);
    if (!ids) {
      ids = new Set();
      cutMessages.set(where.threadId, ids);
    }
    ids.add(message.id);
  }
  return changed;
}

/**
 * Keep the older results of `agent`'s conversation short as events arrive, while `allowed` says
 * the server puts a run's left-out history back.
 */
export function holdLiveWindow(
  agent: Pick<AbstractAgent, "subscribe">,
  {
    allowed,
    threadId,
    agentId,
  }: { allowed: () => boolean; threadId: string; agentId: string },
): () => void {
  const subscription = agent.subscribe({
    onEvent: ({ messages }) => {
      if (messages.length <= KEPT_WHOLE || !allowed()) return;
      const cut = shortenOlderResults(messages, { threadId, agentId });
      const short: readonly Message[] = cut ?? messages;
      const from = short.length >= SETTLE_FROM ? settleBoundary(short) : 0;
      if (from > 0) {
        settle(threadId, short.slice(0, from));
        return { messages: short.slice(from) };
      }
      return cut === null ? undefined : { messages: cut };
    },
  });
  return () => subscription.unsubscribe();
}

/**
 * THE SETTLED STEPS: A CONVERSATION'S OLDER MESSAGES, HELD HERE ONCE INSTEAD OF ON THE AGENT.
 *
 * Kept short, a long turn's older steps were still copied whole at every event: the SDK copies the
 * agent's whole conversation as it applies each event, in its middleware and again in CopilotKit's
 * bridge to the screen, and the transcript read every step's result again at every draw. So a step
 * cost what the turn had grown to. Found in the nightly soak: the tab following a turn of 1,712 steps
 * on a real server allocated 258 MiB a step (its sampling profile: about half the SDK's copies, half
 * the transcript re-reading results), and crashed following the allowed-once conversation.
 *
 * So once the agent holds {@link SETTLE_FROM} messages, everything but its newest
 * {@link KEPT_WHOLE} (back to a step's start, and never past a call still waiting on its answer) is
 * moved here and the agent keeps the rest. The screen draws these in front of what the agent holds
 * (`withSettled`), each the same object every time, so the conversation reads exactly as before and
 * what the transcript worked out about a step is worked out once (`asText`'s and `detailsOf`'s
 * caches). A run sent from here carries only what the agent holds, and the server puts the stored
 * conversation back in front of it (`run-parts.ts`, `hasSettled`), as for a history read a page at a
 * time. The same for every run and join, and for every Bot: only what the page holds changes.
 *
 * Ported from CopilotKit/OpenBot #3343 (MIT).
 */
export const SETTLE_FROM = KEPT_WHOLE * 3;

type SettledThread = { messages: Message[]; ids: Set<string> };
const settled = new Map<string, SettledThread>();
const settledListeners = new Set<() => void>();
let settledVersion = 0;

function settledChanged(): void {
  settledVersion += 1;
  for (const listener of [...settledListeners]) listener();
}

/**
 * Where the agent's part starts when the older messages settle: {@link KEPT_WHOLE} from the end, moved
 * back to the start of a step (never a step's answer on its own), and no later than the first call
 * still waiting on its answer, so a step held for the person stays on the agent. Zero for none.
 */
export function settleBoundary(messages: readonly Message[]): number {
  const answered = new Set<string>();
  for (const message of messages)
    if (message.role === "tool") answered.add(message.toolCallId);
  let from = messages.length - KEPT_WHOLE;
  for (let at = 0; at < from; at += 1) {
    const message = messages[at];
    if (
      message?.role === "assistant" &&
      (message.toolCalls ?? []).some((call) => !answered.has(call.id))
    ) {
      from = at;
      break;
    }
  }
  while (from > 0 && messages[from]?.role === "tool") from -= 1;
  return Math.max(0, from);
}

/** Put `messages` at the end of the thread's settled steps, leaving out any already there. */
function settle(threadId: string, messages: readonly Message[]): void {
  const thread = settled.get(threadId) ?? { messages: [], ids: new Set() };
  let added = false;
  for (const message of messages) {
    if (thread.ids.has(message.id)) continue;
    thread.ids.add(message.id);
    thread.messages.push(message);
    added = true;
  }
  settled.set(threadId, thread);
  if (added) settledChanged();
}

/**
 * Put an older page read as the person scrolls back in front of the settled steps, rather than on
 * the agent, which no longer holds the beginning of what is drawn. False when nothing has settled.
 */
export function settleOlderPage(
  threadId: string,
  page: readonly Message[],
): boolean {
  const thread = settled.get(threadId);
  if (!thread || thread.messages.length === 0) return false;
  const older = page.filter((message) => !thread.ids.has(message.id));
  for (const message of older) thread.ids.add(message.id);
  thread.messages = [...older, ...thread.messages];
  settledChanged();
  return true;
}

/** Whether message `id` is among the thread's settled steps. */
export function isSettled(threadId: string, id: string): boolean {
  return settled.get(threadId)?.ids.has(id) ?? false;
}

/** Whether part of the thread's conversation has settled here, off the agent. */
export function hasSettled(threadId: string): boolean {
  return (settled.get(threadId)?.messages.length ?? 0) > 0;
}

/**
 * Let the thread's settled steps go: the screen closed, or it now holds a newest page that doesn't
 * meet them, which the person reads back from as a fresh opening does.
 */
export function forgetSettled(threadId: string): void {
  if (settled.delete(threadId)) settledChanged();
}

/** Hear when a thread's settled steps change (`useSyncExternalStore`). */
export function onSettled(listener: () => void): () => void {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
}

/** Changes whenever any thread's settled steps do. */
export function settledCount(): number {
  return settledVersion;
}

const drawnWith = new WeakMap<
  object,
  { version: number; threadId: string; drawn: Message[] }
>();

/**
 * The conversation as it is drawn: the thread's settled steps, then what the agent holds. A message
 * on both is drawn as the agent has it, in the agent's place. Worked out once for each list the agent
 * holds and each change to the settled steps.
 */
export function withSettled(threadId: string, held: Message[]): Message[] {
  const thread = settled.get(threadId);
  if (!thread || thread.messages.length === 0) return held;
  const known = drawnWith.get(held);
  if (known && known.version === settledVersion && known.threadId === threadId)
    return known.drawn;
  const holding = new Set(held.map((message) => message.id));
  const drawn = [
    ...thread.messages.filter((message) => !holding.has(message.id)),
    ...held,
  ];
  drawnWith.set(held, { version: settledVersion, threadId, drawn });
  return drawn;
}

async function fullResult(toolCallId: string): Promise<string | null> {
  const where = cut.get(toolCallId);
  if (!where) return null;
  const page = await readThreadMessages(where.threadId, where.agentId, {
    cursor: where.before,
    limit: 1,
  });
  if (page.availability !== "ready") return null;
  const message = page.messages.find(
    (one) => one.role === "tool" && one.toolCallId === toolCallId,
  );
  return message?.role === "tool" && typeof message.content === "string"
    ? message.content
    : null;
}

/** Whether the result of call `toolCallId` was cut here, and can be read back (`fullResult`). */
export function wasCut(toolCallId: string): boolean {
  return cut.has(toolCallId);
}

/**
 * Where a run's messages can start so it carries no cut result: just after the last one, or
 * undefined when it carries none. Everything before it the server puts back from what it stored.
 */
export function afterCutResults(
  threadId: string,
  messages: readonly { id?: unknown }[],
): number | undefined {
  const ids = cutMessages.get(threadId);
  if (!ids || ids.size === 0) return undefined;
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const id = messages[at]?.id;
    if (typeof id === "string" && ids.has(id)) return at + 1;
  }
  return undefined;
}

const readBackResults = new Map<string, string>();
const READ_BACK_KEPT = 50;
const readingBack = new Set<string>();
const readBackListeners = new Set<() => void>();
let readBackVersion = 0;

/** The whole result of call `toolCallId`, when it was cut here and has been read back. */
export function readBack(toolCallId: string): string | undefined {
  return readBackResults.get(toolCallId);
}

/**
 * Read the whole result of call `toolCallId` back, when it was cut here: as its step is opened.
 */
export function readBackWhenCut(toolCallId: string): void {
  if (
    !cut.has(toolCallId) ||
    readBackResults.has(toolCallId) ||
    readingBack.has(toolCallId)
  )
    return;
  readingBack.add(toolCallId);
  void fullResult(toolCallId)
    .then((whole) => {
      if (whole === null) return;
      if (readBackResults.size >= READ_BACK_KEPT) {
        const oldest = readBackResults.keys().next().value;
        if (oldest !== undefined) readBackResults.delete(oldest);
      }
      readBackResults.set(toolCallId, whole);
      readBackVersion += 1;
      for (const listener of [...readBackListeners]) listener();
    })
    .finally(() => readingBack.delete(toolCallId));
}

/** Hear when a cut result has been read back (`useSyncExternalStore`). */
export function onReadBack(listener: () => void): () => void {
  readBackListeners.add(listener);
  return () => readBackListeners.delete(listener);
}

/** Changes whenever a cut result has been read back. */
export function readBackCount(): number {
  return readBackVersion;
}

/** For tests: forget every cut result and settled step, as a fresh page would. */
export function forgetCutResults(): void {
  cut.clear();
  cutMessages.clear();
  readBackResults.clear();
  settled.clear();
  settledVersion += 1;
}
