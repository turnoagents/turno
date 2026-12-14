/**
 * What the run harness says to the model when a run is about to end unfinished.
 *
 * Adapted from CopilotKit/OpenBot 2cbef09a139ae1034b46f9a80c58b8e334a05a35 (#2959, MIT).
 *
 * Every sentence the harness itself puts in front of the model lives here and nowhere else, so the
 * wording can be changed in one place without touching the mechanism that decides when to send it.
 * Each one is sent as a one-turn message: it is added to what the Bot is sent for the run it is for
 * and never written to the conversation, so the person never sees it and the next turn never
 * inherits it. A send-back reaches every Bot the same way, whatever engine it runs on and wherever it
 * is hosted: as a user message on its next AG-UI run.
 */

/**
 * Sent with a run's last step, which goes to the model with its tools switched off.
 *
 * Before this the step was silent: the model was handed no tools and no reason, and a routine
 * twenty lookups deep ended "I'll fetch the rest now" on a step where it could fetch nothing.
 */
export const LAST_STEP_NOTICE =
  "You have reached the step limit for this run, so your tools are now off. Answer now from what you already have: give the result first, then say what you did not get to and why.";

/**
 * Sent when a turn ended in words alone with the work it was given not done: it handed a step back
 * to the person that the Bot could take with its own tools, it announced a step and made no call to
 * take it, it asked something it could settle itself, or, with nobody watching, it left part of the
 * job undone and named nothing blocking it. `left` is what a separate check of the turn found still
 * owed, said to the Bot in a sentence or two.
 *
 * It never sends the Bot to ask the person: a send-back that ended in a question the Bot could
 * settle would trade one stop for another.
 *
 * The shape of Anthropic's own continuation for an agent that ends a turn with work open ("Your task
 * list still has open items: ... Continue with them. If one is blocked, say what is blocking it."),
 * and of Claude Code's Stop hook, which hands Claude the reason it may not stop yet. It ends on the
 * way out, so a turn that truly cannot go on says why rather than being sent back again.
 */
export function sendBackNotice(left: string): string {
  return `Your turn ended before the work you were given was done. ${left.trim()} Carry on with it now, with your own tools. Don't hand it back as a question: where a choice can be undone, make it and say what you assumed. If something truly blocks you, say what it is and what the person needs to do.`;
}

/**
 * Sent when a run's answer ends on a promise of work it did not do: "I'll fetch the rest now", and
 * no call after it. `promise` is the model's own sentence, quoted back as it wrote it.
 */
export function promiseNudge(promise: string): string {
  return `You said "${promise}" but made no tool call. Do it now, or finish with the result and what is missing.`;
}

/** One part of a routine's checklist, by its number, as a nudge lists it. */
export type OpenPart = { number: number; text: string };

/** Sent when a routine's answer leaves parts of its checklist open, alone or after a promise. */
export function openPartsNudge(open: readonly OpenPart[]): string {
  const listed = open.map((part) => `${part.number}. ${part.text}`).join("; ");
  return `These parts of the routine are still open: ${listed}. Do them now, or close each one by its number as Done, Blocked (with the reason) or Skipped (with the reason).`;
}

/**
 * The checklist a multi-part routine's firing carries, added under the instruction for the model.
 * The parts are the instruction's own list items, numbered as the model is asked to close them.
 */
export function checklistNotice(parts: readonly string[]): string {
  return [
    `This routine has ${parts.length} parts. Before you finish, close every one by its number: Done, Blocked (with the reason) or Skipped (with the reason).`,
    ...parts.map((part, index) => `${index + 1}. ${part}`),
  ].join("\n");
}

/**
 * Sent once when a run used tools and then ended without a word, so the person saw steps and no
 * answer. The check is bounded (one continuation, 30 s) and tools are off: the model answers from
 * the results it already has rather than repeating the work.
 */
export const NO_ANSWER_FINISH_CHECK =
  "You used tools but did not give the person an answer, and they saw no result. Using what you already have, write the answer now. Do not call tools.";

/**
 * Sent when the run is repeating the same tool call with the same result, in a cycle of one, two or
 * three actions three times in a row. The harness then takes the tools away, so the model has to
 * answer from what it has instead of going round again.
 */
export const LOOP_NOTICE =
  "You are repeating the same action with the same result. Stop and report what is blocking you and what you have already done.";

/** The cycle the harness found, for the host's report: the tool whose call closed the cycle. */
export type LoopSignal = { tool: string; times: number };

/** The event that carries {@link LoopSignal} out of the model wrapper to the host. */
export const LOOP_EVENT = "openbot.loop";

/**
 * The harness's own signal that a run is in its one finish check (#608 r2).
 *
 * A run that used tools and then stopped without a word gets one more model call, with tools off.
 * The check is invisible in the conversation while it happens, and the person's next message used
 * to wait behind it: the queue parked the message until the whole run ended, then delivered the old
 * answer first. This event starts and ends the window in which a new message may end the check.
 * `empty` marks a check that itself came back without a word, so the chat can draw its no-answer
 * notice instead of leaving the turn silent.
 */
export const FINISH_CHECK_EVENT = "openbot.finish_check";

/** What {@link FINISH_CHECK_EVENT} carries. */
export type FinishCheckSignal = { checking: boolean; empty?: boolean };

/** Whether an event is the finish check's signal, and what it says. */
export function finishCheckSignal(
  event: { name?: unknown; value?: unknown } | null | undefined,
): FinishCheckSignal | null {
  if (!event || event.name !== FINISH_CHECK_EVENT) return null;
  const value = event.value;
  if (!value || typeof value !== "object") return null;
  const checking = (value as { checking?: unknown }).checking;
  if (typeof checking !== "boolean") return null;
  return {
    checking,
    ...((value as { empty?: unknown }).empty === true ? { empty: true } : {}),
  };
}

/**
 * Why a turn terminated before completing the work (#718 / upstream #2959).
 */
export type UnfinishedTurnReason = "steps" | "time" | "context" | "provider";

/**
 * Structured report of what a turn accomplished and what remains when it ends without concluding
 * (step limit, time limit, context limit, or provider error), across every engine.
 */
export type UnfinishedTurnReport = {
  reason: UnfinishedTurnReason;
  done: readonly string[];
  left: string;
};

/** The CUSTOM event carrying {@link UnfinishedTurnReport} to the surface before RUN_ERROR. */
export const UNFINISHED_TURN_EVENT = "openbot.unfinished_turn";

/** Whether a CUSTOM event is an {@link UnfinishedTurnReport}, and its payload. */
export function unfinishedTurnSignal(
  event: { name?: unknown; value?: unknown } | null | undefined,
): UnfinishedTurnReport | null {
  if (!event || event.name !== UNFINISHED_TURN_EVENT) return null;
  const value = event.value;
  if (!value || typeof value !== "object") return null;
  const { reason, done, left } = value as {
    reason?: unknown;
    done?: unknown;
    left?: unknown;
  };
  if (
    (reason !== "steps" &&
      reason !== "time" &&
      reason !== "context" &&
      reason !== "provider") ||
    !Array.isArray(done) ||
    typeof left !== "string"
  ) {
    return null;
  }
  return {
    reason,
    done: done.filter((item): item is string => typeof item === "string"),
    left,
  };
}

/**
 * Plain-language summary returned to the person when a turn ends without finishing, naming why it
 * stopped, what was completed, and what is still left to do.
 */
export function unfinishedTurnSummary(report: UnfinishedTurnReport): string {
  const whyText =
    report.reason === "steps"
      ? "This turn stopped because it reached the step limit."
      : report.reason === "time"
        ? "This turn stopped because it reached the time limit."
        : report.reason === "context"
          ? "This turn stopped because it reached the context limit."
          : "This turn stopped because the model provider returned an error.";
  const doneText =
    report.done.length > 0
      ? `What was done: ${report.done.join(", ")}.`
      : "What was done: no steps completed before the turn stopped.";
  const leftText = `What is left: ${report.left.trim() || "continue the remaining request."}`;
  return `${whyText} ${doneText} ${leftText}`;
}
