import i18n from "@/i18n";
import { type ChannelSummary, channelKeys } from "@/lib/channels/queries";
import { pendingHostApproval } from "@/lib/computers/host-access";
import { STREAM_BROKE } from "@/lib/copilot/broken-stream";
import {
  askRunGoing,
  RUN_ENDED_UNHEARD,
  RUN_UNREACHABLE,
  type RunLiveness,
} from "@/lib/copilot/quiet-run";
import { TURN_CUT_OFF, TURN_INTERRUPTED } from "@/lib/copilot/stopped-turn";
import { publishedSandboxedQueryOptions } from "@/lib/sandboxed/queries";
import { queryClient } from "@/query-client";

/**
 * How long a stalled thread join is worth waiting for before it is ended.
 *
 * Ended, not outrun. See `lib/copilot/join-thread.ts` for what a connect left in flight does to the
 * next message sent.
 */
export const JOIN_DEADLINE_MS = 1500;

/**
 * How long the runtime is given to say whether a turn the roster reports can still be heard, before
 * the join is ended. Shorter than a quiet run's ask: the conversation shows nothing while it waits.
 */
export const JOIN_LIVENESS_MS = 5_000;

/**
 * Backstop for a message typed before the runtime agent exists; it must not be discarded.
 */
export const SEND_WITHOUT_RUNTIME_AFTER_MS = 1500;

/**
 * How long a message waits for the opening's history before it goes anyway (#578 r2).
 *
 * A SHORT HISTORY IS IN BEFORE THE FIRST MESSAGE, AND A LONG ONE MUST NOT HOLD IT. The run's context
 * is the browser's messages, so waiting for the stored rows is worth a moment; but a conversation
 * whose history takes the store seconds to build used to hold every message behind it. This is the
 * 1.5 s a send can afford, not the 15 s the read itself is now allowed.
 */
export const HISTORY_BEFORE_SEND_MS = 1500;

/** What a Stop the server didn't take says, under the turn that goes on. */
export const STOP_FAILED = "Couldn't stop the Bot. Try again.";

/** What a turn that never left the browser says, with the person's words back in the box. */
export const NOT_SENT = "Your message wasn't sent. Try again.";

/** What Carry on sends, as the person. */
export const CARRY_ON = "Please carry on where you stopped.";

/**
 * How long, once the thread is in, the conversation waits for its voice chats before showing
 * without them. A slow or failing voice service must not hold up text chat; cards that arrive after
 * this join the transcript where they belong.
 */
export const VOICE_WAIT_MS = 1500;

/**
 * How long a failed read of what's new waits before each try again: doubling from a second, three
 * times, as TanStack Query retries a failed query by default (1 s, 2 s, 4 s). Only then is the
 * failure said, with Try again.
 *
 * Ported from CopilotKit/OpenBot #3872 (MIT).
 */
export const NEWS_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

/** How long a read that answered without the line the list announced waits to ask again, twice. */
export const LAG_RETRY_DELAYS_MS = [750, 1_500] as const;

/** A shared file's card is written after its words: how long the same read waits for it (#546). */
export const FILE_RETRY_DELAYS_MS = [250, 750, 1_500, 3_000] as const;

/**
 * The notices of a turn cut off part way, which Carry on can pick up.
 *
 * ASKED OF THE RUN ERROR, NOT OF A SET BUILT AT LOAD. The sentences are translated, and the
 * interface's language is chosen long after this module is read, so a set of translated strings
 * would hold the language the bundle happened to load with. A notice is one of these when the text
 * it carries is the current translation of one of these keys.
 */
const CUT_OFF_KEYS = [
  TURN_CUT_OFF,
  TURN_INTERRUPTED,
  RUN_ENDED_UNHEARD,
  RUN_UNREACHABLE,
  STREAM_BROKE,
] as const;

/** Whether a notice is one of the turn-cut-off ones, in whatever language it is being read. */
export function isCutOffNotice(said: string | null): boolean {
  if (said === null) return false;
  return CUT_OFF_KEYS.some((key) => i18n.t(key) === said);
}

/**
 * The conversation that a server thread id belongs to, from the roster the app already holds. The
 * server names a conversation by its thread, and the link opens the conversation by its channel id.
 */
export function conversationOfThread(
  threadId: string,
): ChannelSummary | undefined {
  return queryClient
    .getQueryData<{ pages: { channels: ChannelSummary[] }[] }>(
      channelKeys.list(),
    )
    ?.pages.flatMap((page) => page.channels)
    .find((channel) => channel.threadId === threadId);
}

/**
 * Whether the roster says a turn is running in this conversation now: one this tab started from a
 * chat it has since left, or work the server runs with no browser attached.
 */
export function rosterSaysWorking(channelId: string): boolean {
  const row = queryClient
    .getQueryData<{ pages: { channels: ChannelSummary[] }[] }>(
      channelKeys.list(),
    )
    ?.pages.flatMap((page) => page.channels)
    .find((channel) => channel.id === channelId);
  return (row?.busy ?? false) || (row?.work?.length ?? 0) > 0;
}

/**
 * Whether the composer must hold a message: the turn is in flight, not the history replaying.
 *
 * `agent.isRunning` is true for the whole replay of a thread's history, as the send gate at
 * `deliver` already knows (`agent.isRunning && !replaying`). Passing it raw parked messages the
 * moment a long conversation was opened; the queue then had no turn to wait for and never drained.
 *
 * Ported from the Pixel/Nexus diagnosis of #683.
 */
export function composerIsBusy({
  agentRunning,
  replaying,
  turnsInFlight,
  turnsAway,
  carryingOn,
  carriedByServer = false,
  runAway = false,
}: {
  agentRunning: boolean;
  replaying: boolean;
  turnsInFlight: number;
  turnsAway: number;
  carryingOn: boolean;
  /** The server is carrying the person's turn on, between runs too (#2287). */
  carriedByServer?: boolean;
  /** A run is going here now, heard from the channel for a second device (#706). */
  runAway?: boolean;
}): boolean {
  return (
    (agentRunning && !replaying) ||
    turnsInFlight > 0 ||
    turnsAway > 0 ||
    carryingOn ||
    carriedByServer ||
    runAway
  );
}

/**
 * Whether the composer may still offer Stop. A person who pressed it has stopped the turn on this
 * screen already; the provider's answer can take seconds, and the button must not wait for it (#723).
 */
export function composerStoppable({
  stoppedByPerson,
  shownRunError,
  agentRunning,
  replaying,
  runsInFlight,
  carriedByServer = false,
  runAway = false,
}: {
  stoppedByPerson: boolean;
  shownRunError: string | null;
  agentRunning: boolean;
  replaying: boolean;
  runsInFlight: number;
  carriedByServer?: boolean;
  /** A run going on another device (#706): this tab follows it, and Stop reaches it. */
  runAway?: boolean;
}): boolean {
  return (
    !stoppedByPerson &&
    !shownRunError &&
    ((agentRunning && !replaying) ||
      runsInFlight > 0 ||
      carriedByServer ||
      runAway)
  );
}

/**
 * The runtime's answer about a quiet turn, with the native approval taken into account (#562).
 *
 * `connect` does not answer while the desktop's approval sheet is open, so a turn doing exactly
 * what it should looked unreachable; the screen then stopped its own run, and the Allow the person
 * pressed had nowhere to arrive. A pending folder operation for this Bot is a live turn. The
 * remaining time is returned so the screen can say it, and is `null` when the server gave none.
 */
export async function askRunOrHostApproval(
  runtimeAgentId: string,
  threadId: string,
  options: { answerMs?: number } = {},
): Promise<{
  outcome: RunLiveness;
  waiting: { until: number | null } | null;
  /** The run going, when there is one: what tells the server's own run from this browser's. */
  runId: string | null;
}> {
  const going = await askRunGoing(runtimeAgentId, threadId, options);
  if (going.liveness === "live")
    return { outcome: "live", waiting: null, runId: going.runId };
  const pending = await pendingHostApproval(runtimeAgentId);
  return pending
    ? { outcome: "live", waiting: { until: pending.expiresAt }, runId: null }
    : { outcome: going.liveness, waiting: null, runId: going.runId };
}

export type ChannelActivitySignature = {
  agentId: string | null;
  at: string;
  text: string;
};

export function sameActivity(
  left: ChannelActivitySignature | null,
  right: ChannelActivitySignature | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.agentId === right.agentId &&
    left.at === right.at &&
    left.text === right.text
  );
}

/**
 * Whether the transcript still waits behind the placeholder.
 *
 * A channel opened from the roster waits for its whole history: the stored thread (`restoring`) and
 * its voice chats. A channel just started from the compose screen has no history; its first message
 * is already in hand and shows at once, not after a voice-chat request with nothing in it.
 *
 * Exported for its tests.
 */
export function historyIsLoading({
  restoring,
  seeded,
  voicePending,
  voiceWaitedOut = false,
}: {
  restoring: boolean;
  seeded: boolean;
  voicePending: boolean;
  /** The voice chats have had their `VOICE_WAIT_MS` since the thread came in. */
  voiceWaitedOut?: boolean;
}): boolean {
  return restoring || (!seeded && voicePending && !voiceWaitedOut);
}

export function channelHistoryNotice({
  restoring,
  messageCount,
  lastMessageAt,
  historyAvailability,
  historyReadFailed = false,
  unreadable,
}: {
  restoring: boolean;
  messageCount: number;
  lastMessageAt: string | null;
  historyAvailability: "ready" | "unavailable";
  historyReadFailed?: boolean;
  unreadable: number;
}): string | null {
  if (restoring) return null;

  if (
    historyAvailability === "unavailable" &&
    (historyReadFailed || (messageCount === 0 && lastMessageAt !== null))
  ) {
    return i18n.t(
      "Couldn't load earlier messages. You can keep using this conversation.",
    );
  }

  if (unreadable > 0) {
    return unreadable === 1
      ? i18n.t(
          "One earlier message couldn't be read, so it isn't shown. Everything else is here.",
        )
      : i18n.t(
          "{{count}} earlier messages couldn't be read, so they aren't shown. Everything else is here.",
          { count: unreadable },
        );
  }

  return null;
}

/** The components this deployment's people wrote, which a Bot draws as tools of those names. */
export function authoredComponents(): ReadonlySet<string> {
  return new Set(
    (
      queryClient.getQueryData(publishedSandboxedQueryOptions().queryKey) ?? []
    ).map((component) => component.name),
  );
}

/**
 * What a quoted reply is, and when it stops being one (#474 review).
 *
 * THE FIRST VERSION KEPT IT IN A REF READ INSIDE `deliver`. That ref was assigned on every render
 * from the composer's state (`replyToRef.current = replyTo`), so clearing it inside `deliver` was
 * undone by the very next render: the state still held the quote, the ref got it back, and every
 * message after a reply went out answering the same one. The second failure was timing: `deliver`
 * runs after the gates and after a queued drain, so a message queued under quote A could leave with
 * whatever was in the composer by then.
 *
 * Both are the same fix. The quote is taken ONCE, at submit, and travels as an argument with the
 * message it belongs to; the state is cleared in the same step. These two functions are that rule,
 * written out so it is testable without standing up the runtime.
 */

/**
 * The quote a submission carries, and the instruction to clear it.
 *
 * ALWAYS CLEARS, deliberately: a submission takes the draft's quote with it whether or not there was
 * one, and leaving it behind is precisely the bug this replaced.
 */
export function takeQuote<T>(current: T | undefined): {
  quoted: T | undefined;
  clear: true;
} {
  return { quoted: current, clear: true };
}

/**
 * The quote a message is sent with, seen from `deliver`'s side: it comes from what was captured at
 * submit, never from state read later.
 */
export function quoteOf(
  captured: { messageId: string; text: string } | undefined,
): string | undefined {
  return captured?.text;
}
