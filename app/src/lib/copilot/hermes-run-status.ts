import { useEffect, useState } from "react";
import type { AbstractAgent } from "@/lib/turno-chat";

/**
 * How a Hermes-engine run is going, as the bridge reports it.
 *
 * The bridge in front of the Bot emits a `hermes.run.status` custom event at every turn of a run:
 * it starts running, parks while it waits for the person's approval, and ends completed, cancelled,
 * failed or timed out. This is that event read for the screen, kept apart from the transcript so a
 * status can change without touching the messages.
 */
export const HERMES_RUN_STATUSES = [
  "running",
  "waiting_approval",
  "completed",
  "cancelled",
  "failed",
  "timeout",
] as const;

export type HermesRunStatus = (typeof HERMES_RUN_STATUSES)[number];

/** The status and which run it belongs to: two runs of one turn must not be confused. */
export type HermesRunStatusState = {
  status: HermesRunStatus;
  /** The bridge's run id, or the session when a status arrives without one. */
  runKey: string;
};

const TERMINAL: ReadonlySet<HermesRunStatus> = new Set([
  "completed",
  "cancelled",
  "failed",
  "timeout",
]);

/** What a subscriber receives for a custom event, as much of it as this reads. */
type CustomEventLike = { name?: unknown; value?: unknown };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The run status a custom event carries, or null for every other event. */
export function hermesRunStatusFromEvent(
  event: CustomEventLike | null | undefined,
): HermesRunStatusState | null {
  if (event?.name !== "hermes.run.status") return null;
  const value = record(event.value);
  const status = text(value?.status) as HermesRunStatus | null;
  if (!status || !HERMES_RUN_STATUSES.includes(status)) return null;
  return {
    status,
    runKey: text(value?.hermesRunId) ?? text(value?.sessionId) ?? "current",
  };
}

/**
 * The status to show after another one arrives.
 *
 * A TERMINAL STATUS IS NOT UNDONE BY A LATE "running" OF THE SAME RUN: the bridge reports cancelled
 * when the person stops a run, and a second "running" for that same run would put the working
 * spinner back on screen after the stop. Duplicates are dropped so a replayed event does not
 * re-announce a state it already showed.
 */
export function reduceHermesRunStatus(
  current: HermesRunStatusState | null,
  next: HermesRunStatusState,
): HermesRunStatusState {
  if (!current) return next;
  if (current.runKey === next.runKey) {
    if (current.status === next.status) return current;
    if (TERMINAL.has(current.status) && next.status === "running")
      return current;
  }
  return next;
}

/**
 * The status to show, given a stop the person just pressed.
 *
 * A stop closed the browser's stream, so the bridge's own cancelled event may never arrive here;
 * until a terminal status does, the row says Cancelled rather than the working state the abort
 * interrupted. A terminal status that did arrive — the run finished before the stop reached it —
 * is the truth and wins.
 */
export function visibleHermesRunStatus(
  stoppedByPerson: boolean,
  status: HermesRunStatus | null,
): HermesRunStatus | null {
  /*
   * A BOT OFF THE BRIDGE REPORTS NO STATUS AND ITS STOP IS STILL A STOP (#380). `status` is null for
   * any Bot that is not a Hermes one, and the person who pressed Stop on it was left with a bare
   * transcript: no word that it was cut short, no way to ask again. A stop the person pressed says
   * Cancelled whatever engine the Bot runs on; a terminal status that did arrive still wins.
   */
  if (stoppedByPerson && status === null) return "cancelled";
  return stoppedByPerson && status && !TERMINAL.has(status)
    ? "cancelled"
    : status;
}

/**
 * The failure sentence the transcript should draw, given the run status.
 *
 * A STOP IS ALREADY SAID. The runtime records an aborted run as an error whose sentence is "The
 * operation was aborted.", and on a reload that sentence is all the replay has: the run-status row
 * says Cancelled, and the same fact in the Bot's raw words underneath it reads as a second, scarier
 * failure. Nothing else is filtered: a genuine failure keeps its own words.
 */
export function visibleTurnFailure(
  failure: string | null,
  status: HermesRunStatus | null,
): string | null {
  return failure && status !== null && /abort/i.test(failure) ? null : failure;
}

/**
 * The latest Hermes run status for this conversation, or null when none was reported.
 *
 * Subscribed before the conversation's own join effect, so a replayed run's events are heard: the
 * hook is called near the top of the screen, and effects run in the order they were declared.
 */
export function useHermesRunStatus(
  agent: Pick<AbstractAgent, "subscribe"> | undefined,
): HermesRunStatus | null {
  const [state, setState] = useState<HermesRunStatusState | null>(null);

  useEffect(() => {
    setState(null);
    if (!agent?.subscribe) return;
    let sawHermes = false;
    const fallback = (status: HermesRunStatus) =>
      setState((current) =>
        current
          ? reduceHermesRunStatus(current, { status, runKey: current.runKey })
          : current,
      );
    const subscription = agent.subscribe({
      /*
       * A Bot with no bridge status has nothing to say about a run that starts, except that the run
       * it replaces is over: the "Cancelled" of a stopped one must not outlive the retry.
       */
      onRunStartedEvent: () => {
        if (!sawHermes) setState(null);
      },
      onCustomEvent: ({ event }) => {
        const next = hermesRunStatusFromEvent(event);
        if (!next) return;
        sawHermes = true;
        setState((current) => reduceHermesRunStatus(current, next));
      },
      /*
       * The bridge's own terminal event is the truth, but an aborted request can close the browser's
       * stream before it arrives — and a reload replays the run's events, where a stop is recorded
       * as an abort. These fallbacks settle the row on the state the run actually ended in, and
       * only for a conversation that showed a Hermes status in the first place.
       */
      onRunFinishedEvent: ({ event }) => {
        const outcome = (event as { outcome?: { type?: unknown } } | undefined)
          ?.outcome?.type;
        /*
         * Any Bot's stop is recorded as a run that finished cancelled, and a reload replays it, so
         * that is the one terminal state read without the bridge (#380). A run that simply finished
         * stays quiet: "Done" under every answer would be noise.
         */
        if (!sawHermes) {
          if (outcome === "cancelled")
            setState({ status: "cancelled", runKey: "stopped" });
          return;
        }
        fallback(
          outcome === "cancelled"
            ? "cancelled"
            : outcome === "interrupt"
              ? "waiting_approval"
              : "completed",
        );
      },
      onRunErrorEvent: ({ event }) => {
        if (!sawHermes) return;
        const code = (event as { code?: unknown } | undefined)?.code;
        const message = (event as { message?: unknown } | undefined)?.message;
        fallback(
          code === "timeout"
            ? "timeout"
            : typeof message === "string" && /abort/i.test(message)
              ? "cancelled"
              : "failed",
        );
      },
      onRunFailed: ({ error }) => {
        if (!sawHermes) return;
        fallback(
          error?.name === "AbortError" || /abort/i.test(error?.message ?? "")
            ? "cancelled"
            : "failed",
        );
      },
    });
    return () => subscription.unsubscribe();
  }, [agent]);

  return state?.status ?? null;
}
