import { type ClientOptions, tryClient } from "@/lib/client";
import { newId } from "../new-id";

/**
 * A run that has gone quiet, and whether it is still a run.
 *
 * FOUND IN TESTING, with the service that carries a conversation's events stalled mid-run. The Bot's
 * reply stopped half written and the step under it said "Running", with Stop up, for as long as
 * anybody watched. The server had given the run up after a minute. Nothing told this browser,
 * because a run's events reach it by that same service, and a run that ends without its last event
 * looks exactly like one that is thinking.
 *
 * SILENCE IS NOT THE SIGNAL. A Bot can think, or wait on an app, for minutes. After
 * {@link QUIET_RUN_MS} with nothing arriving, the runtime is ASKED whether the conversation still
 * has a run going, and asked again every {@link QUIET_RUN_MS} while it says yes. Only its answer
 * ends the turn: no run going, or no answer at all.
 */

/** How long nothing may arrive from a run before the runtime is asked about it. */
export const QUIET_RUN_MS = 45_000;

/**
 * The quiet period the conversation screen watches with. Always {@link QUIET_RUN_MS}; a test of the
 * whole screen shortens it, since nothing else can wait out three quarters of a minute.
 */
export const quietRunPeriod = { ms: QUIET_RUN_MS };

/** How long the runtime is given to answer. Past this it has not answered. */
export const LIVENESS_ANSWER_MS = 15_000;

/**
 * What the runtime said: the conversation has a run going, it has none, or it could not say (it
 * refused, failed, or did not answer in time).
 */
export type RunLiveness = "live" | "over" | "unreachable";

/**
 * The run a RUN_STARTED names: its `runId`, which is the id the server keeps its ending under. Null
 * for a subagent's start, which is part of a run and not a run of its own.
 */
export function startedRunId(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const { runId, subagentRunId } = event as {
    runId?: unknown;
    subagentRunId?: unknown;
  };
  if (subagentRunId) return null;
  return typeof runId === "string" && runId ? runId : null;
}

/**
 * How a quiet watch ends: the run is over, the server can't be asked, or (for a watch told to look
 * for it, `silentAfter`) the run is going on the server while nothing of it reaches this browser.
 */
export type QuietEnding = Exclude<RunLiveness, "live"> | "silent";

/**
 * A RUN GOING THAT THIS BROWSER CANNOT HEAR IS JOINED AGAIN. A run's events reach the page through
 * a service that can stop sending them without closing the stream: the page asks the server whether
 * the run is still going, hears yes, and goes on waiting on a stream that will bring nothing more.
 * Waiting is no remedy, so the watch ends `silent` and the caller joins the conversation's thread
 * again: what it missed is replayed and the rest streams in. Joining again is harmless when the run
 * was only thinking or waiting on an app: nothing is replayed, and the join carries the run.
 *
 * Ported from CopilotKit/OpenBot, #2419 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
export const SILENT_AFTER_ASKS = 1;

/** Said under a turn whose run ended without telling this browser. Its work stands. */
export const RUN_ENDED_UNHEARD =
  "The agent stopped before it finished. What it saved is shown here.";

/**
 * Said under a turn whose run could not be asked about. It does not say the message was sent: a
 * run that never started goes quiet the same way, and nothing here can tell the two apart.
 */
export const RUN_UNREACHABLE =
  "Lost touch with the agent before it finished. Carry on once the server is back.";

/**
 * Ask the runtime whether this conversation has a run going, by the call a conversation is joined
 * with: it answers the live run's id when there is one, and none when there is not.
 */
export async function askRunLiveness(
  agentId: string,
  threadId: string,
  options: {
    request?: (path: string, options: ClientOptions) => Promise<Response>;
    answerMs?: number;
  } = {},
): Promise<RunLiveness> {
  return (await askRunGoing(agentId, threadId, options)).liveness;
}

/**
 * The same ask, with the run it names: the run going in the conversation, when there is one. A run
 * the server carries a turn on in is a run of its own, started on the server, so a browser that
 * knows which run it last heard can tell the server's next run from its own (`carried-turn.ts`).
 *
 * Ported from CopilotKit/OpenBot, #2287 (MIT).
 */
export async function askRunGoing(
  agentId: string,
  threadId: string,
  options: {
    request?: (path: string, options: ClientOptions) => Promise<Response>;
    answerMs?: number;
  } = {},
): Promise<{ liveness: RunLiveness; runId: string | null }> {
  const request = options.request ?? tryClient;
  const answerMs = options.answerMs ?? LIVENESS_ANSWER_MS;
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), answerMs);
  try {
    const response = await Promise.race([
      request(`/api/runtime/agent/${encodeURIComponent(agentId)}/connect`, {
        method: "POST",
        body: {
          threadId,
          runId: newId(),
          messages: [],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        },
        signal: giveUp.signal,
      }),
      // A request that ignores its signal has still not answered.
      new Promise<null>((resolve) => {
        giveUp.signal.addEventListener("abort", () => resolve(null), {
          once: true,
        });
      }),
    ]);
    if (response === null) return { liveness: "unreachable", runId: null };
    if (response.status === 204) return { liveness: "over", runId: null };
    if (!response.ok) return { liveness: "unreachable", runId: null };
    const body: unknown = await response.json().catch(() => null);
    if (body === null || typeof body !== "object")
      return { liveness: "unreachable", runId: null };
    const runId = (body as { runId?: unknown }).runId;
    return typeof runId === "string"
      ? { liveness: "live", runId: runId || null }
      : { liveness: "over", runId: null };
  } catch {
    return { liveness: "unreachable", runId: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Watch a run for quiet. `heard` is called for everything that arrives from it, and `rest` when
 * the server's run ends with the turn still going here. After `quietMs`
 * with nothing, `ask` is asked, and again each `quietMs` while it answers "live". The first other
 * answer settles `over`, once, and the watch stops. `stop` ends it with nothing settled.
 *
 * RESTING IS STILL WATCHED, FOR THE SERVER ITSELF. Between two runs of a turn the browser takes a
 * step of its own (it saves a file, runs a command), and that step is a request to the server. Found
 * on a person's 1.1.2 Desktop: the server stopped in the middle of such a step and Docker started it
 * again, and the step's request never came back, so the turn sat on "Thinking" for good with the
 * person's next message queued behind it. No run is expected while resting, so "over" and "live"
 * both mean the server is there and the step is still its own. Only "unreachable" ends a rest.
 */
export function watchQuietRun(options: {
  ask: () => Promise<RunLiveness>;
  quietMs?: number;
  /**
   * How many asks in a row may answer that the run is going, with nothing of it heard here, before
   * the watch ends `silent` so the caller can join the thread again (`SILENT_AFTER_ASKS`). Unset,
   * a run going is waited on for as long as the server says so.
   */
  silentAfter?: number;
}): {
  heard: () => void;
  /**
   * The run on the server has ended and the turn is this browser's for now (a step it takes
   * itself, a card the person answers): no run is expected until `heard`, so only a server that
   * stops answering ends the watch.
   */
  rest: () => void;
  stop: () => void;
  over: Promise<QuietEnding>;
} {
  const quietMs = options.quietMs ?? QUIET_RUN_MS;
  const silentAfter = options.silentAfter;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let asking = false;
  let resting = false;
  // The asks in a row that said the run is going, with nothing of it heard here in between.
  let goingUnheard = 0;
  // Whether anything arrived (or the run came to rest) while the server was being asked: its
  // answer is then about a moment that has passed.
  let heardSince = false;
  let settle: (outcome: QuietEnding) => void = () => {};
  const over = new Promise<QuietEnding>((resolve) => {
    settle = resolve;
  });
  const wait = () => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => {
      asking = true;
      heardSince = false;
      const askedResting = resting;
      void options
        .ask()
        .catch(() => "unreachable" as const)
        .then((answer) => {
          asking = false;
          if (stopped) return;
          if (heardSince) {
            goingUnheard = 0;
            return wait();
          }
          // While resting no run is expected: a server that answers at all is still taking the step.
          if (askedResting && (answer === "live" || answer === "over")) {
            goingUnheard = 0;
            return wait();
          }
          // A run going that this browser has not heard a word of since: see `SILENT_AFTER_ASKS`.
          if (answer === "live") {
            if (silentAfter === undefined || ++goingUnheard < silentAfter)
              return wait();
            stopped = true;
            settle("silent");
            return;
          }
          stopped = true;
          settle(answer);
        });
    }, quietMs);
  };
  wait();
  return {
    // Something arrived: the quiet starts again, and an answer on its way is about a run that
    // has since spoken, so it is not taken.
    heard: () => {
      resting = false;
      goingUnheard = 0;
      if (asking) heardSince = true;
      else wait();
    },
    rest: () => {
      resting = true;
      goingUnheard = 0;
      if (asking) heardSince = true;
      else wait();
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
    over,
  };
}
