import {
  finishCheckSignal,
  type UnfinishedTurnReport,
  unfinishedTurnSignal,
} from "@openbot/shared/run-notices";
import { useEffect, useState } from "react";
import i18n from "@/i18n";
import {
  type ProviderRefusal,
  proxyRefusal,
  refusalBlocksCarryOn,
  refusalTracker,
} from "@/lib/copilot/provider-refusal";
import { type AbstractAgent, useAgent } from "@/lib/turno-chat";
import { startedRunId } from "./quiet-run";

/**
 * Why the last turn ended without an answer, for a surface that has to say so itself.
 *
 * A run can end three ways. It finishes, which needs no explanation. It fails in the browser, which
 * arrives as an error. Or the Bot's own stream stops producing anything and this deployment ends the
 * turn for it, which arrives as a RUN_ERROR carrying the sentence the server wrote (see
 * server/src/channels/stall-guard.ts). The last two both leave the same hole on screen: the composer
 * unlocks, the spinner disappears, and nothing says what happened.
 *
 * The reason is kept as a sentence rather than a flag because the reasons are not interchangeable. A
 * Bot that refused, a Bot whose endpoint is down and a Bot that simply stopped talking are three
 * different things to be told, and only the thing that ended the turn knows which one it was.
 */

/**
 * The sentence to show, in the words of whatever ended the turn.
 *
 * Falls back only when there is genuinely nothing to pass on. Saying "the Bot stopped without saying
 * why" is honest about that; inventing a cause would not be, and this is the one moment a person has
 * no other way to find out what went wrong.
 */
export const MODEL_MISSING =
  "This agent has no AI connected yet. Choose a model so it can answer.";

/**
 * A run that used tools and then ended with nothing to say (#608 r2). The finish check also came
 * back empty; the steps stand, and this is the notice the transcript draws under them.
 */
export const STOPPED_WITHOUT_REASON = "The agent stopped without saying why.";

/** The server's own sentence for an agent with no model credential: raw English, not for people. */
export function isModelMissing(said: unknown): boolean {
  const text = said instanceof Error ? said.message : said;
  return (
    typeof text === "string" &&
    /^Model credential is not configured\b/.test(text)
  );
}

/**
 * A billing refusal is the turn's answer, not a stale event: the model never ran, so the
 * conversation has nothing else under the person's message. It is shown even when the turn's
 * local bookkeeping has already closed (#558).
 */
export function billingFailureIsShown(code: unknown): boolean {
  return code === "provider_out_of_credit";
}

export function stoppedReason(reported: unknown): string {
  const said =
    reported instanceof Error
      ? reported.message
      : typeof reported === "string"
        ? reported
        : "";
  if (isModelMissing(said)) return i18n.t(MODEL_MISSING);
  if (RUNNER_DROPPED.test(said.trim())) return i18n.t(TURN_INTERRUPTED);
  const unreachable = backEndUnreachable(said);
  if (unreachable) return unreachable;
  return said.trim() || i18n.t(STOPPED_WITHOUT_REASON);
}

/**
 * Said under a turn cut off part way because the server stopped answering. Its work stands.
 *
 * A KEY, like every sentence that reaches a screen from here: the transcript draws what it is given,
 * so an English constant would show up in Portuguese (the same reason `STREAM_BROKE` is one).
 */
export const TURN_CUT_OFF =
  "The agent stopped before it finished because the server stopped answering. What it saved is shown here.";

/**
 * Said under a turn whose run went away under it: the server running it stopped part way, and the
 * back end ended the run for it ("Runner connection dropped"). Its work stands.
 *
 * NOT "STOPPED ANSWERING". Ported from CopilotKit/OpenBot #2658 (MIT); see NOTICE and
 * LICENSE-MIT-COPLOTKIT. On OpenBot Cloud on 2026-12-01 the server carrying a long turn ran out of
 * memory and was restarted, the back end ended the run "Runner connection dropped", and the person
 * read that the back end had stopped answering. It had not: it was answering, and ended the run
 * itself. What the person needs to know is that the Bot did not choose to stop, and that what it
 * did is kept.
 */
export const TURN_INTERRUPTED =
  "The Bot was interrupted before it finished. What it saved is shown here.";

/**
 * How the back end's event store ends a run whose server went away under it, word for word. Found
 * with the server killed and started again in the middle of a long turn: the conversation, opened
 * again, said only "Runner connection dropped", in words nobody using the app can act on.
 */
const RUNNER_DROPPED = /^Runner connection dropped\.?$/i;

/** Whether a run ended because something here aborted it: Stop, Send now, or a step held for a person. */
function aborted(reported: unknown): boolean {
  if (!reported || typeof reported !== "object") return false;
  const name = (reported as { name?: unknown }).name;
  const message = (reported as { message?: unknown }).message;
  return (
    name === "AbortError" ||
    (typeof message === "string" && /\baborted\b/i.test(message))
  );
}

/**
 * Why a later run of a turn failed in this browser, or null when there is nothing to say.
 *
 * A TURN THAT TOUCHES THE BROWSER IS SEVERAL RUNS. The first ends on a step the browser takes (it
 * saves a file), and the next run is started from here carrying that step's result. Found on a
 * person's 1.1.2 Desktop: the server stopped and started again in the middle of a long turn of file
 * saves, the next run's request was never made, and the turn ended with nothing said. Its last save
 * was drawn "Not run" only once they wrote again. A failure there was dropped as if it were Stop.
 *
 * So it is said, unless something here stopped it. A request that never reached the server does not
 * say "your message wasn't sent", as it would for a first run: the message went, and the agent
 * worked on it, so what it did is kept and the person is told the turn was cut off.
 */
export function laterRunFailure(reported: unknown): string | null {
  if (aborted(reported)) return null;
  const said =
    reported instanceof Error
      ? reported.message
      : typeof reported === "string"
        ? reported
        : "";
  if (
    REST_REQUEST_FAILED.test(said.trim()) ||
    /failed to fetch|load failed|networkerror|network connection/i.test(said)
  ) {
    console.warn(
      "The app couldn't reach its server part way through a turn.",
      said,
    );
    return i18n.t(TURN_CUT_OFF);
  }
  return stoppedReason(reported);
}

/**
 * The one reason that is NOT passed on in its own words: the browser couldn't reach the runtime.
 *
 * The platform's agent writes it as `REST <mode> request failed: <whatever came back>`,
 * and what came back is the server's raw body, JSON included (`{"error":"Failed to resolve Learning
 * Container"}`). Nothing in it is the person's to act on, so they are told what happened in their
 * terms and the original goes to the console for whoever is debugging.
 */
const REST_REQUEST_FAILED = /^REST (\w+) request failed\b/;

function backEndUnreachable(said: string): string | null {
  const match = REST_REQUEST_FAILED.exec(said.trim());
  if (!match) return null;
  console.warn(i18n.t("The app couldn't reach its server."), said);
  return match[1] === "run"
    ? i18n.t(
        "The app couldn't reach its server, so your message wasn't sent. Try again, or quit and reopen the app.",
      )
    : i18n.t(
        "The app couldn't reach its server. Try again, or quit and reopen the app.",
      );
}

/**
 * Format an unfinished-turn summary (#718) in the active UI locale.
 */
export function formatUnfinishedTurn(report: UnfinishedTurnReport): string {
  const reasonLine =
    report.reason === "steps"
      ? i18n.t("The turn reached the step limit before concluding.")
      : report.reason === "time"
        ? i18n.t("The turn reached the time limit before concluding.")
        : report.reason === "context"
          ? i18n.t("The turn ran out of context window room before concluding.")
          : i18n.t(
              "The turn was interrupted by a provider error before concluding.",
            );
  const doneLine =
    report.done.length > 0
      ? i18n.t("Done before stopping: {{done}}.", {
          done: report.done.join(", "),
        })
      : i18n.t("No tool steps completed before stopping.");
  const leftLine = i18n.t("Still left to do: {{left}}", {
    left: report.left,
  });
  return `${reasonLine} ${doneLine} ${leftLine}`;
}

/**
 * How the last run in a thread's history ended, heard while the history is replayed.
 *
 * THE FAILURE IS NOT IN THE MESSAGES. A run that fails ends with a RUN_ERROR, which is an event, and
 * a thread's stored messages are only what was said. So a reload, or coming back later, showed the
 * person's message with nothing under it and no sign the run had failed.
 *
 * THE EVENT IS KEPT, THOUGH. The runtime stores every run's events, its terminal one included, and
 * joining the thread replays them to this browser run after run: the Intelligence gateway from its
 * event store, the in-memory runner from its own. That replay is the record of how each run ended,
 * in the words that ended it, so it is read here rather than kept a second time somewhere else.
 *
 * ONLY THE LAST RUN COUNTS. A run that started after a failure supersedes it, whatever came of it:
 * one that answered makes the failure old news, and one still going is not over yet.
 *
 * A STOP IS NOT A FAILURE, and needs nothing special: a run the person stopped ends with
 * RUN_FINISHED, outcome cancelled, as the runtime records it.
 *
 * NOTHING WHEN THE REPLAY BROKE. A connect that failed part way may have stopped after an old failure
 * and before the run that answered it, and a stale failure is worse than none. The caller drops the
 * answer the same way when the join ran out of time.
 *
 * STILL GOING IS HEARD TOO. A run the replay started and has not ended is a turn the Bot is answering
 * now, and the join is what carries the rest of it to this screen (see `joinWithin`).
 *
 * Subscribe before the connect starts: the agent hands a connect the subscribers it has then.
 */
export function followLastRun(agent: Pick<AbstractAgent, "subscribe">): {
  /** The last run's failure, in its own words, or null when it did not fail. */
  failure: () => string | null;
  /** Whether the last run the join has heard of started and has not ended yet. */
  running: () => boolean;
  /** The id of the last run the join heard start, to ask the server how it ended. */
  runId: () => string | null;
  /** The provider refusal's stable code, when the failure was one (#720). */
  code: () => string | null;
  accounts: () => boolean;
  stop: () => void;
} {
  let failure: string | null = null;
  let broken = false;
  let running = false;
  let runId: string | null = null;
  let code: string | null = null;
  let accounts = false;
  /** The last run's finish check came back without a word; its notice outlives the terminal event. */
  let emptyCheck = false;
  let unfinishedReport: UnfinishedTurnReport | null = null;
  const tracker = refusalTracker();
  const subscription = agent.subscribe({
    onRunStartedEvent: ({ event }) => {
      failure = null;
      emptyCheck = false;
      unfinishedReport = null;
      code = null;
      accounts = false;
      tracker.reset();
      running = true;
      runId = startedRunId(event) ?? runId;
    },
    onRunFinishedEvent: () => {
      failure = unfinishedReport
        ? formatUnfinishedTurn(unfinishedReport)
        : emptyCheck
          ? i18n.t(STOPPED_WITHOUT_REASON)
          : null;
      running = false;
    },
    onCustomEvent: ({ event }) => {
      tracker.onCustom(event);
      if (finishCheckSignal(event)?.empty) emptyCheck = true;
      const report = unfinishedTurnSignal(event);
      if (report) unfinishedReport = report;
    },
    onRunErrorEvent: ({ event }) => {
      const refusal = tracker.take();
      failure =
        refusal?.message ??
        (unfinishedReport
          ? formatUnfinishedTurn(unfinishedReport)
          : stoppedReason(event?.message));
      code = refusal?.code ?? null;
      accounts = refusal?.accounts ?? false;
      running = false;
    },
    onRunFailed: () => {
      broken = true;
      running = false;
    },
  });
  return {
    failure: () => (broken ? null : failure),
    running: () => !broken && running,
    runId: () => runId,
    code: () => (broken ? null : code),
    accounts: () => !broken && accounts,
    stop: () => subscription.unsubscribe(),
  };
}

/**
 * Watch one Bot's runs and hold on to the reason the last one ended, if it ended badly.
 *
 * Bound by agent id rather than handed an agent, so a caller that only renders the packaged chat
 * does not have to reach for one: `useAgent` returns the same shared instance the chat itself binds
 * to, so this watches exactly the runs that chat starts.
 *
 * Cleared when the next run begins rather than on a timer. A sentence about a turn that is over
 * should stay until there is something newer to look at, and the person deciding when that is is the
 * one who sends the next message.
 */
export function useStoppedTurn(agentId: string): ProviderRefusal | null {
  const { agent } = useAgent({ agentId });
  const [stopped, setStopped] = useState<ProviderRefusal | null>(null);

  useEffect(() => {
    const tracker = refusalTracker();
    const subscription = agent.subscribe?.({
      onRunInitialized: () => {
        tracker.reset();
        setStopped(null);
      },
      onCustomEvent: ({ event }) => {
        tracker.onCustom(event);
        const report = unfinishedTurnSignal(event);
        if (report) {
          setStopped({
            message: formatUnfinishedTurn(report),
            accounts: false,
          });
          return;
        }
        // The check that also came back empty is a turn that ended without an answer (#608 r2).
        if (finishCheckSignal(event)?.empty)
          setStopped({
            message: i18n.t(STOPPED_WITHOUT_REASON),
            accounts: false,
          });
      },
      onRunErrorEvent: ({ event }) =>
        setStopped(
          (current) =>
            tracker.take() ??
            current ?? {
              message: stoppedReason(event?.message),
              accounts: false,
            },
        ),
      onRunFailed: ({ error }) =>
        setStopped(
          (current) =>
            current ??
            proxyRefusal(error) ?? {
              message: stoppedReason(error),
              accounts: false,
            },
        ),
    });
    return () => subscription?.unsubscribe();
  }, [agent]);

  return stopped;
}

/**
 * Whether a notice offers Carry on. A turn cut off part way always does (#422); so does any other
 * notice for a turn the server accepted (#707): the work exists and can be picked up. A message that
 * never left this browser has nothing to carry on, and keeps going back to the composer. A model
 * refusal is answered by another model, so it offers Retry alone, never two buttons for one turn.
 */
export function offersCarryOn({
  notice,
  cutOff,
  started,
  code,
}: {
  notice: string | null;
  cutOff: boolean;
  started: boolean;
  /** The notice's stable code: a refusal that would repeat offers Retry instead (#720). */
  code?: string | null;
}): boolean {
  if (refusalBlocksCarryOn(code)) return false;
  return notice !== null && (cutOff || started);
}
