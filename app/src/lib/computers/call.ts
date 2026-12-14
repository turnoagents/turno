import { OUTCOME_UNKNOWN } from "@openbot/shared/approval-outcomes";
import {
  COMPUTER_START_WAIT_MS,
  START_ASK_AGAIN_MS,
} from "@openbot/shared/computer-start";
import { tryClient } from "@/lib/client";
import {
  reportComputerActivity,
  withdrawComputerActivity,
} from "@/lib/copilot/computer-activity";

export type ToolOutcome = Record<string, unknown> & { ok: boolean };

/** Time, as the start wait reads it. A test hands its own, so it need not wait minutes. */
export type StartClock = {
  now(): number;
  /** Resolves after `ms`, or at once when `signal` is aborted. */
  pause(ms: number, signal?: AbortSignal): Promise<void>;
};

const REAL_CLOCK: StartClock = {
  now: () => Date.now(),
  pause: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal?.addEventListener("abort", done, { once: true });
    }),
};

/**
 * The calls that never reach the Bot's screen.
 *
 * Reading a file or running a command happens on the computer, not on the display, so announcing
 * them opened the live screen on whatever still page was already there — a pane that arrived for an
 * action nobody could see, which is indistinguishable from one that arrived for no reason.
 *
 * A LIST OF EXCEPTIONS, NOT A LIST OF PERMITS, and deliberately so: a browser path added later and
 * never added here goes on announcing itself, which is what every browser path already does. The
 * failure mode of forgetting this list is a pane that opens, not one that silently stops.
 */
const OFF_SCREEN_PATHS = new Set([
  "/files/list",
  "/files/read",
  "/files/write",
  "/exec",
]);

/**
 * The Bot's tool call a computer call answers: its conversation's thread and the call's id.
 *
 * SENT WITH EVERY CALL A BOT MAKES, so the server runs the step once, whoever asks for it. The server
 * runs a Bot's computer steps itself, and a page that asks for one it has already run, or is running
 * (an older page, a second tab, a reload part way through), is answered with that run's result, or
 * told it is still going, and nothing is done a second time. Both or neither: one without the other
 * names no step.
 *
 * Ported from CopilotKit/OpenBot, #2287 (MIT).
 */
export type StepIds = { threadId: string; toolCallId: string };

/** The step a tool call's context names, when it names both its thread and its call. */
export function stepOf(context: {
  agent?: { threadId?: string };
  toolCall?: { id?: string };
}): StepIds | undefined {
  const threadId = context.agent?.threadId;
  const toolCallId = context.toolCall?.id;
  return threadId && toolCallId ? { threadId, toolCallId } : undefined;
}

/**
 * Exported for the test that covers what a Bot is told when a call is refused.
 *
 * The distinctions this draws from a status and a body decide the model's next step, and they are
 * drawn nowhere else, so they are worth pinning without standing up the tool registrations and the
 * runtime around them.
 */
export async function callComputer(
  botId: string,
  path: string,
  /*
   * A body, not a `RequestInit`. The client serialises it, so a caller that stringified first would
   * send a JSON string of a JSON string — which is what happened, briefly, when this moved over.
   */
  init?: { method?: string; body?: unknown; step?: StepIds },
  signal?: AbortSignal,
  clock: StartClock = REAL_CLOCK,
): Promise<ToolOutcome> {
  // Announce before the call so the screen can open while the action is running.
  const run = OFF_SCREEN_PATHS.has(path) ? null : reportComputerActivity(botId);
  // The step the call answers, named in its body so the server runs it once whoever asks.
  const sent = {
    ...init,
    body: init?.step
      ? {
          ...(init.body && typeof init.body === "object" ? init.body : {}),
          ...init.step,
        }
      : init?.body,
  };
  /*
   * ASKED AGAIN WHILE THE COMPUTER IS STILL STARTING, until COMPUTER_START_WAIT_MS has gone.
   * Ported from CopilotKit/OpenBot #2033 (MIT).
   *
   * One request is answered inside what an edge in front of the server lets it wait, which is less
   * than a cold computer can take to come up. Its answer then says the computer is still starting
   * and nothing was done, so asking again cannot do the thing twice. Asked again here, the Bot's call
   * waits for the computer as long as a Bot's own turn does, and the line keeps saying the step is
   * under way, rather than the model being told to try again and a plan reading that as a failure.
   */
  const startedAt = clock.now();
  for (;;) {
    const outcome = await callOnce(botId, path, run, sent, signal);
    /*
     * A STEP THE SERVER IS RUNNING ALREADY is not run here: it is asked about again, with the same
     * step, until the server's run of it answers, and its answer is this call's. As long as it takes:
     * the step is under way, as a command that runs for minutes is. The start wait is not restarted.
     */
    if (outcome.stepRunning === true) {
      await clock.pause(START_ASK_AGAIN_MS, signal);
      if (signal?.aborted)
        return { ok: false, reason: "Stopped.", stopped: true };
      continue;
    }
    if (outcome.starting !== true) return outcome;
    const left = COMPUTER_START_WAIT_MS - (clock.now() - startedAt);
    if (left <= 0) return outcome;
    await clock.pause(Math.min(START_ASK_AGAIN_MS, left), signal);
    if (signal?.aborted)
      return { ok: false, reason: "Stopped.", stopped: true };
  }
}

/** One request for the call, and what the Bot is told about its answer. */
async function callOnce(
  botId: string,
  path: string,
  run: ReturnType<typeof reportComputerActivity> | null,
  init: { method?: string; body?: unknown } | undefined,
  signal: AbortSignal | undefined,
): Promise<ToolOutcome> {
  let response: Response;
  try {
    response = await tryClient(`/api/computers/${botId}${path}`, {
      method: init?.method,
      body: init?.body,
      // Abort cancels the request and prevents later actions, but cannot undo browser work already executing.
      signal,
    });
  } catch (error) {
    // An abort is a stopped run, not a computer failure.
    if (error instanceof DOMException && error.name === "AbortError") {
      return { ok: false, reason: "Stopped.", stopped: true };
    }
    return {
      ok: false,
      reason: "The assistant's computer could not be reached.",
    };
  }

  const body = (await response.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  if (!response.ok) {
    /*
     * A REFUSAL IS AN INTENTION, NOT AN ACTION. 403 is a policy, a capability switch or a network
     * rule saying no, and it says so before the browser is touched: there is nothing on the screen
     * to see, because nothing was done to it. Every other failure reached the computer and may have
     * moved it, so those keep the screen they opened.
     */
    if (response.status === 403 && run !== null)
      withdrawComputerActivity(botId, run);
    return failedComputerCall(response.status, body);
  }

  return { ok: true, ...(body ?? {}) };
}

/**
 * What a Bot is told when a computer call came back refused or failed.
 *
 * A result, never a thrown error. The SDK starts no follow-up run after a frontend tool throws, so a
 * throw ends the Bot's turn on the spot with nothing said; a result reaches the model, which can take
 * a fresh snapshot, pick another field, or tell the person what stopped it. Shared with the approval
 * gate's wrapper, which reaches the same computer by another route and must answer the same way.
 */
export function failedComputerCall(
  status: number,
  body: Record<string, unknown> | null,
): ToolOutcome {
  // The server is running this step already: asked about again, never run here (`callComputer`).
  if (body?.code === "COMPUTER_STEP_RUNNING")
    return { ok: false, stepRunning: true, notPerformed: true };
  /*
   * The server started this step once and was cut off before it answered, so nobody knows whether
   * it happened. Not run again: the Bot is told to check first, and the step reads "Didn't run".
   */
  if (
    body?.code === "COMPUTER_STEP_OUTCOME_UNKNOWN" ||
    (typeof body?.error === "string" &&
      body.error.startsWith("Outcome unknown:"))
  )
    return { ok: false, outcomeUnknown: true, reason: OUTCOME_UNKNOWN };
  /*
   * A cold start that outlasted the server's wait. Said as what it is: the computer is starting, this
   * call did nothing, and asking again shortly is the right next step. Kept apart from the failures
   * below so the line in the transcript reads as a wait, and so the model is not handed something
   * that looks like a broken computer and gives up on one seconds from ready.
   */
  if (body?.starting === true) {
    return {
      ok: false,
      starting: true,
      notPerformed: true,
      reason:
        typeof body.error === "string"
          ? body.error
          : "The computer is still starting. This call was not performed. Try it again in a moment.",
    };
  }
  /*
   * A COMPUTER THAT CAN'T START: it tried, and crashed each time or ran past its start deadline.
   * Final, unlike the cold start above: asking again gets the same answer, so the model is told
   * that, and to tell the person, instead of being sent round again for as long as a start can
   * take. Whether the person's Try again may work rides along.
   */
  if (body?.cantStart === true) {
    // The server's own sentence ("It stopped each time it started.").
    const said =
      typeof body.error === "string" && body.error.length > 0
        ? body.error
        : "The computer can't start.";
    const recoverable = body.recoverable === true;
    return {
      ok: false,
      cantStart: true,
      notPerformed: true,
      ...(typeof body.reasonCode === "string"
        ? { reasonCode: body.reasonCode }
        : {}),
      recoverable,
      reason: `${said}${
        recoverable
          ? " Don't try it again now: tell the person their computer can't start, and that Try again on its screen starts it afresh."
          : " Don't try it again: tell the person their computer can't start and why."
      }`,
    };
  }
  /*
   * A rule wants to ask about this call, and it went straight to the computer without its
   * conversation. Nothing was done. `useFrontendTool` in approval-tools sends it again through the
   * approval route, so this result only reaches the Bot from a surface with no conversation at all.
   */
  if (body?.needsConversation === true) {
    return {
      ok: false,
      needsConversation: true,
      notPerformed: true,
      reason:
        typeof body.error === "string"
          ? body.error
          : "This action needs your approval in a chat with this agent.",
    };
  }
  return {
    ok: false,
    reason: typeof body?.error === "string" ? body.error : "That did not work.",
    // Preserve refusal/stale-ref/control distinctions for the model's next step.
    ...(status === 403 ? { refused: true, rule: body?.rule ?? null } : {}),
    ...(status === 409
      ? body?.humanHasControl === true
        ? {
            humanHasControl: true,
            requestId: body?.requestId,
            handoff: body?.handoff,
          }
        : body?.snapshotRequired === true
          ? { staleRefs: true, snapshotRequired: true }
          : { staleRefs: true }
      : {}),
  };
}
