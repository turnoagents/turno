import type { Event, RunAgentInput } from "@ag-ui/core";
import { map, type Observable } from "rxjs";
import type { AbstractAgent } from "@/lib/turno-chat";
import {
  forgetAliases,
  rememberCallId,
  renamedCall,
  serverCallId,
} from "./call-id-alias";

/**
 * A tool call id a later run reuses, given an id of its own inside this browser.
 *
 * A provider is free to reuse a call id between runs — OpenAI-compatible endpoints do, and the QA
 * model on the test stack repeats `call_1` on every run. `@ag-ui/client` folds every TOOL_CALL_START
 * into ANY assistant message that already carries a call with that id, without asking which run it
 * belongs to:
 *
 *     const a = messages.find(m => m.toolCalls?.some(c => c.id === id));
 *     if (a) { …update that call…; return; }
 *
 * The second run therefore never gets a message of its own. Its arguments are appended to the first
 * call's, and a run that stops for a person's approval leaves no line for the card to hang on. On
 * screen that is a conversation that goes mute after a Deny until the page is reloaded, because the
 * stored history gives each run's message its own id.
 *
 * THE WIRE IS NOT CHANGED. Both the browser and the server's history use the same recoverable alias;
 * outgoing runs restore the provider's ID before leaving. Stored aliases also work after a reload.
 * Only reused IDs are renamed; a run with fresh IDs is untouched.
 *
 * INTERRUPTS ARE NOT RENAMED. A wait the server owns is resumed by the server, and one anything else
 * raised is resumed by this browser with the id the runtime sent, so the one value that must match
 * end to end is left exactly as it arrived.
 */

/**
 * The run that first used an id, IN ONE THREAD.
 *
 * Keyed by thread, not only by the id: two conversations that both open with `call-save` are not
 * reusing anything, and a page-wide record renamed the second conversation's first call for nothing.
 * It is still page-wide across agents of the same thread, because a channel's agent is cloned per
 * thread and a clone does not carry a record kept on the original.
 */
const MAX_REUSED_CALL_ID_ENTRIES = 4_000;

const firstUse = new Map<string, string>();
/** Every id this page renamed, so an outgoing run can map it back. */
const renamed = new Set<string>();
/** The agents already given the rename. */
const given = new WeakSet<AbstractAgent>();

function rememberFirstUse(key: string, owner: string): void {
  firstUse.delete(key);
  if (firstUse.size >= MAX_REUSED_CALL_ID_ENTRIES) {
    const oldest = firstUse.keys().next().value;
    if (oldest !== undefined) firstUse.delete(oldest);
  }
  firstUse.set(key, owner);
}

function rememberRenamed(id: string): void {
  renamed.delete(id);
  if (renamed.size >= MAX_REUSED_CALL_ID_ENTRIES) {
    const oldest = renamed.values().next().value;
    if (oldest !== undefined) renamed.delete(oldest);
  }
  renamed.add(id);
}

function renamedFor(thread: string, runId: string, callId: string): string {
  // The alias carries the pair, so a reloaded page finds the original without this map.
  const base = `${callId}~r${runId}`;
  let candidate = base;
  let n = 2;
  while (firstUse.has(`${thread}\n${candidate}`) || renamed.has(candidate))
    candidate = `${base}-${n++}`;
  return candidate;
}

/**
 * The run's own messages with every renamed call id mapped back to the provider's.
 *
 * A message that carries nothing renamed is passed through as the same object: the SDK compares and
 * memoises these arrays, and returning a copy of every message on every run would be a new array per
 * turn for no change.
 */
function restore(input: RunAgentInput): RunAgentInput {
  let changed = false;
  const messages = input.messages.map((message) => {
    const calls = (message as { toolCalls?: { id: string }[] }).toolCalls;
    const toolCallId = (message as { toolCallId?: string }).toolCallId;
    const restoredCalls = calls?.map((call) => {
      if (!renamedCall(call.id)) return call;
      changed = true;
      return { ...call, id: serverCallId(call.id) };
    });
    const restoredResult =
      toolCallId && renamedCall(toolCallId)
        ? serverCallId(toolCallId)
        : undefined;
    if (restoredResult !== undefined) changed = true;
    if (restoredCalls === undefined && restoredResult === undefined)
      return message;
    return {
      ...message,
      ...(restoredCalls ? { toolCalls: restoredCalls } : {}),
      ...(restoredResult !== undefined ? { toolCallId: restoredResult } : {}),
    };
  });
  return changed ? ({ ...input, messages } as RunAgentInput) : input;
}

/**
 * Give each run its own copy of a call id an earlier run already used.
 *
 * Installed on the agent, like the Bot's own tool offer: the merge happens in the agent's own apply
 * step, and the collision belongs to the conversation rather than to one screen.
 */
export function uniqueCallIds(agent: AbstractAgent): void {
  // Given once per agent: two screens can both reach it, and a second copy would look at a call the
  // first already owns and let it through unchanged.
  if (given.has(agent)) return;
  given.add(agent);

  agent.use((input, next) => {
    // One middleware run per run of the agent, so this belongs to that run alone.
    const mine = new Map<string, string>();
    const thread = input.threadId ?? "";
    let runId = input.runId ?? "";
    const scoped = (callId: string) => `${thread}\n${callId}`;
    // History the page already holds counts as an earlier use, so the first live call that repeats
    // an id from a reloaded conversation is renamed too.
    for (const message of input.messages) {
      for (const call of (message as { toolCalls?: { id: string }[] })
        .toolCalls ?? []) {
        const original = serverCallId(call.id);
        if (!firstUse.has(scoped(original)))
          rememberFirstUse(scoped(original), "historic");
      }
    }

    const local = (toolCallId: string) => mine.get(toolCallId) ?? toolCallId;

    const rewrite = (event: Event): Event => {
      if (event.type === "RUN_STARTED") {
        runId = event.runId || runId;
        return event;
      }
      if (event.type === "TOOL_CALL_START") {
        const owner = firstUse.get(scoped(event.toolCallId));
        if (owner === undefined) {
          rememberFirstUse(scoped(event.toolCallId), runId);
          return event;
        }
        if (owner === runId) return event;
        const unique = renamedFor(thread, runId, event.toolCallId);
        rememberFirstUse(scoped(unique), runId);
        rememberRenamed(unique);
        mine.set(event.toolCallId, unique);
        rememberCallId(unique, event.toolCallId, runId);
        return { ...event, toolCallId: unique } as Event;
      }
      if (
        event.type === "TOOL_CALL_ARGS" ||
        event.type === "TOOL_CALL_END" ||
        event.type === "TOOL_CALL_RESULT"
      ) {
        const unique = local(event.toolCallId);
        return unique === event.toolCallId
          ? event
          : ({ ...event, toolCallId: unique } as Event);
      }
      return event;
    };

    return (next.run(restore(input)) as Observable<Event>).pipe(map(rewrite));
  });
}

/** Test seam: the page-wide record, cleared so one file's runs do not leak into the next. */
export function forgetCallIdsForTests(): void {
  firstUse.clear();
  renamed.clear();
  forgetAliases();
}

/**
 * Test seam: only what decides whether an id is a REUSE — the thread's first use and the names this
 * page gave — leaving the aliases that map a renamed id back to the provider's untouched.
 */
export function forgetReuseForTests(): void {
  firstUse.clear();
  renamed.clear();
}
