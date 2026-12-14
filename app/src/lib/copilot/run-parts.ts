// Adapted from CopilotKit/OpenBot PR #2823 (ecbaaf22) and PR #3080 (9fde09ca0) (MIT).
import {
  byReference,
  RUN_PARTS_NEEDED,
  sentByReference,
} from "@openbot/shared/run-parts";
import type { QueryClient } from "@tanstack/react-query";
import i18n from "@/i18n";
import { afterCutResults, hasSettled } from "@/lib/copilot/live-window";
import {
  HISTORY_READ_CEILING_MS,
  readEveryPage,
} from "@/lib/copilot/thread-messages";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import type { AbstractAgent } from "@/lib/turno-chat";

/**
 * A run's tools, context and generative UI catalog, sent once and then by their hashes.
 *
 * WHY. Every run carried the same three parts, about 145 KB for a Bot holding every component and
 * its computer, for a few hundred bytes of conversation: on every message, and again on every step
 * of a turn, since each answered tool call starts a run of its own. Joining a conversation sent them
 * too. Where the server takes them by reference (`runPartsByReference`), a run names each part by
 * its hash and carries it only until the server holds it; the server puts every part back before
 * the run goes anywhere, so every Bot, built in or connected over AG-UI, is sent exactly the run it
 * was sent before. See `shared/run-parts.ts` for the form.
 */

/** The hashes of the parts the server holds, as far as this page knows. */
const held = new Set<string>();

/** Set once a server refused the by-reference form: from then on, every request goes whole. */
let formRefused = false;

/** The requests whose body is a run: a run, or a join of a conversation. */
const RUN_REQUEST = /\/agent\/[^/]+\/(run|connect)$/;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Each fetch sending parts by reference, by the fetch it sends with, so wrapping one again gives the
 * same function, and a wrapper is never wrapped again.
 */
const wrappers = new WeakMap<Fetch, Fetch>();
const wrapped = new WeakSet<Fetch>();

/** Why the server refused a request before anything ran, or undefined. */
async function refusalOf(
  response: Response,
): Promise<"needed" | "form" | undefined> {
  if (response.status === 400) return "form";
  if (response.status !== 409) return undefined;
  try {
    const problem = (await response.clone().json()) as { code?: unknown };
    return problem?.code === RUN_PARTS_NEEDED ? "needed" : undefined;
  } catch {
    return undefined;
  }
}

/** The run a request carries, when it is one this can send by reference. */
function runOf(
  url: unknown,
  init: RequestInit | undefined,
): Record<string, unknown> | undefined {
  if (typeof url !== "string" || typeof init?.body !== "string") return;
  if ((init.method ?? "GET").toUpperCase() !== "POST") return;
  if (!RUN_REQUEST.test(new URL(url, "http://openbot.invalid").pathname))
    return;
  try {
    const body = JSON.parse(init.body) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) return;
    return sentByReference(body as Record<string, unknown>)
      ? undefined
      : (body as Record<string, unknown>);
  } catch {
    return;
  }
}

/**
 * THE HISTORY. A conversation read a page at a time (`thread-messages.ts`) holds only its newest
 * messages, and the older pages the person scrolled back to. Its runs carry only those, and say so
 * (`openbotRunParts.history`, `{ before: <the first message's id> }`), so the server puts every stored
 * message before it back in front and each Bot is sent the whole conversation, as before. Only a
 * conversation that says it holds part of its history ({@link holdPartOfHistory}) is sent that way,
 * and only where the server says `runHistoryByReference`.
 *
 * A RUN THAT CARRIES PART OF ITS CONVERSATION NEVER GOES ANYWHERE AS THOUGH THAT WERE ALL OF IT. A
 * server that can't put the rest back (one that doesn't hold the first message, or one from before
 * this, which refuses the form) is sent the run again only once this page has read the whole history
 * and put it in front: a Bot sent the newest page alone would answer without the rest of the
 * conversation, and one that ends its run with a snapshot of the conversation would leave the store
 * holding only that page.
 */
/**
 * By thread, whoever on this page holds only part of that conversation's history: one per screen,
 * so a screen closing as another opens on the same conversation never speaks for the other.
 */
const partOfHistory = new Map<string, Set<object>>();

/**
 * Say whether the conversation in `threadId`, as the screen `holder` holds it, is only part of its
 * history (its newest messages, not back to the first), so its runs leave the rest for the server to
 * put back.
 */
export function holdPartOfHistory(
  threadId: string,
  partial: boolean,
  holder: object,
): void {
  const holders = partOfHistory.get(threadId) ?? new Set<object>();
  if (partial) holders.add(holder);
  else holders.delete(holder);
  if (holders.size > 0) partOfHistory.set(threadId, holders);
  else partOfHistory.delete(threadId);
}

/** The run's own requests, never a join: a join's messages are not run, and nothing fills them. */
const RUN_ONLY = /\/agent\/([^/]+)\/run$/;

/**
 * The run with every message of its conversation: the stored messages before the first one it
 * carries, then the ones it carries. Undefined when the history can't be read.
 */
async function withWholeHistory(
  url: string,
  run: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  const agentId = RUN_ONLY.exec(
    new URL(url, "http://openbot.invalid").pathname,
  )?.[1];
  const messages = run.messages;
  if (
    agentId === undefined ||
    typeof run.threadId !== "string" ||
    !Array.isArray(messages)
  )
    return undefined;
  /*
   * A PAGE AT A TIME, FROM THE NEWEST BACK. A server that can't put the rest of the conversation
   * back is sent all of it only once this page has read all of it; asking for the whole thread in
   * one call was the read that built and parsed 109 MB in the server for a single run.
   */
  const stored = await readEveryPage(
    run.threadId,
    decodeURIComponent(agentId),
    { ceilingMs: HISTORY_READ_CEILING_MS },
  );
  if (stored.availability !== "ready") return undefined;
  const carried = new Set(
    messages.map((message) => (message as { id?: unknown })?.id),
  );
  const first = (messages[0] as { id?: unknown } | undefined)?.id;
  const at = stored.messages.findIndex((message) => message.id === first);
  const older = (
    at === -1 ? stored.messages : stored.messages.slice(0, at)
  ).filter((message) => !carried.has(message.id));
  return { ...run, messages: [...older, ...messages] };
}

/**
 * The id of a run's first message, when the run carries only part of its conversation: a run (not a
 * join) in a conversation that holds part of its history. Undefined otherwise.
 */
function partialHistoryOf(
  url: unknown,
  run: Record<string, unknown> | undefined,
): string | undefined {
  if (!run || typeof url !== "string") return undefined;
  if (!RUN_ONLY.test(new URL(url, "http://openbot.invalid").pathname))
    return undefined;
  // Part of it read a page at a time, or its older steps settled off the agent (`live-window.ts`).
  if (
    typeof run.threadId !== "string" ||
    !(partOfHistory.has(run.threadId) || hasSettled(run.threadId))
  )
    return undefined;
  const first = Array.isArray(run.messages)
    ? (run.messages[0] as { id?: unknown } | undefined)
    : undefined;
  return typeof first?.id === "string" && first.id !== ""
    ? first.id
    : undefined;
}

/**
 * If this browser shortened an earlier tool result in `run.messages` (`live-window.ts`), start the
 * run's messages AFTER that result and ask the server to put the stored messages back in front of
 * it. The model never sees a shortened result.
 */
function withoutCutResults(
  url: unknown,
  run: Record<string, unknown> | undefined,
): { run: Record<string, unknown>; historyBefore: string } | undefined {
  if (!run || typeof url !== "string") return undefined;
  if (!RUN_ONLY.test(new URL(url, "http://openbot.invalid").pathname))
    return undefined;
  if (typeof run.threadId !== "string" || !Array.isArray(run.messages))
    return undefined;
  const at = afterCutResults(
    run.threadId,
    run.messages as readonly { id?: unknown }[],
  );
  if (at === undefined) return undefined;
  const kept = run.messages.slice(at);
  const first = (kept[0] as { id?: unknown } | undefined)?.id;
  if (typeof first !== "string" || first === "") return undefined;
  return {
    run: { ...run, messages: kept },
    historyBefore: first,
  };
}

/** `send`, with the runs it posts sent by reference wherever the server says it takes them. */
export function partsByReference(send: Fetch, queries: QueryClient): Fetch {
  if (wrapped.has(send)) return send;
  const existing = wrappers.get(send);
  if (existing) return existing;
  const sending: Fetch = async (url, init) => {
    const asked = runOf(url, init);
    const fromCut = withoutCutResults(url, asked);
    const run = fromCut?.run ?? asked;
    const request = fromCut
      ? { ...init, body: JSON.stringify(fromCut.run) }
      : init;
    const capabilities = queries.getQueryData<DeploymentCapabilities>(
      deploymentKeys.capabilities(),
    );
    const offered = capabilities?.runPartsByReference === true;
    // Part of its conversation, and the first message to put the rest back in front of.
    const historyBefore = fromCut?.historyBefore ?? partialHistoryOf(url, run);
    /*
     * A run carrying part of its conversation, to a server that can't put the rest back, goes with
     * the whole history this page reads first, or not at all (see `partOfHistory`).
     */
    const sendWhole = async (): Promise<Response> => {
      if (!run || historyBefore === undefined) return send(url, request);
      const whole = await withWholeHistory(url, run);
      if (!whole)
        throw new Error(
          i18n.t(
            "This conversation's history couldn't be read. Try again in a moment.",
          ),
        );
      return send(url, { ...request, body: JSON.stringify(whole) });
    };
    if (!run || !offered || formRefused) return sendWhole();
    // The state this page holds is the state a run ended on, which the server kept as it ended.
    const stateHeld =
      capabilities?.runStateByReference === true ? () => true : undefined;
    const historyTaken = capabilities?.runHistoryByReference === true;
    if (historyBefore !== undefined && !historyTaken) return sendWhole();
    const post = async (whole: boolean, input = run) => {
      const { body, carried } = await byReference(
        input,
        (hash) => held.has(hash),
        {
          whole,
          ...(stateHeld ? { stateHeld } : {}),
          ...(input === run && historyBefore !== undefined
            ? { historyBefore }
            : {}),
        },
      );
      const response = await send(url, {
        ...request,
        body: JSON.stringify(body),
      });
      if (response.ok) for (const hash of carried) held.add(hash);
      return response;
    };
    const response = await post(false);
    if (response.ok) return response;
    const refusal = await refusalOf(response);
    if (refusal === "needed") {
      held.clear();
      /*
       * THE HISTORY STAYS BY REFERENCE ON THE FIRST RETRY. The server fills a run's parts before it
       * reads the history, so a run refused for a part it no longer held goes through once every
       * part is carried; reading the whole conversation here, every time, was the second read of
       * 109 MB. Only a run refused again with every part carried is refused for its history (the
       * store doesn't hold its first message), and only then does the page read all of it.
       */
      const again = await post(true);
      if (historyBefore === undefined || again.ok) return again;
      if ((await refusalOf(again)) !== "needed") return again;
      const whole = await withWholeHistory(url, run);
      if (!whole)
        throw new Error(
          i18n.t(
            "This conversation's history couldn't be read. Try again in a moment.",
          ),
        );
      return post(true, whole);
    }
    if (refusal === "form") {
      formRefused = true;
      return sendWhole();
    }
    return response;
  };
  wrapped.add(sending);
  wrappers.set(send, sending);
  return sending;
}

/** The agents already given this. */
const given = new WeakSet<AbstractAgent>();

/**
 * Send this agent's runs with their parts by reference, wherever the server says it takes them.
 * Given once per agent, beside its offer (`offerItsOwnTools`).
 */
export function sendPartsByReference(
  agent: AbstractAgent,
  queries: QueryClient,
): void {
  if (given.has(agent)) return;
  given.add(agent);
  const wrap = (send: unknown) =>
    typeof send === "function"
      ? partsByReference(send as Fetch, queries)
      : send;
  let current = wrap((agent as unknown as { fetch?: unknown }).fetch);
  Object.defineProperty(agent, "fetch", {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (send: unknown) => {
      current = wrap(send);
    },
  });
}

/** For tests: forget what this page knows, as a fresh page would. */
export function forgetHeldRunParts(): void {
  held.clear();
  formRefused = false;
  partOfHistory.clear();
}
