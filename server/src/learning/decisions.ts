/**
 * Where the person's decisions are actually observed (§ LEARN-LOOP, #115, fatia 2).
 *
 * THE FOUR GESTURES THAT ALREADY EXIST, and what each one means as evidence:
 *
 * - **Allow or deny an approval** — the person said yes or no to an action a Bot asked for. This is
 *   the strongest signal in the product: an explicit answer about one named action.
 * - **Undo a skill revision** — the person put the previous text back. A `correct`: what the Bot
 *   proposed was not what they wanted.
 * - **Edit or undo a routine** — the person changed or reverted what the Bot set up.
 *
 * WHAT A GESTURE MUST CARRY TO BECOME A SIGNAL: a conversation and a run. The distiller reads that
 * run's events to know what actually happened, so a signal without one is evidence of nothing. An
 * approval row carries both. A skill revision carries the conversation, and the run is resolved from
 * it. **A routine changed from the routines page carries neither** — that page is a list, not a
 * conversation — so those gestures record nothing today, deliberately: the alternative was writing a
 * row that points at no evidence, which would teach the distiller to guess. Routine changes made
 * inside a conversation can be recorded once that path passes the thread it already holds.
 *
 * WHAT THIS FILE DOES NOT DO, deliberately: it does not decide whether to keep anything. `record`
 * owns the opt-in, the closed field list and the refusal, and this file only names the decision. A
 * second place that decided what was worth keeping would be a second policy.
 *
 * IT NEVER THROWS INTO ITS CALLER. Recording is a side effect of somebody else's gesture — approving
 * an action, undoing a skill — and a failure to note the decision must never fail the decision. Every
 * entry point catches and logs; the gesture that called it answers exactly as it did before.
 */
import type { LearningSignalKind, LearningSignals } from "./signals";

/** The subject for a tool the person decided about, in the closed shape `signals.ts` accepts. */
export function toolSubject(toolRef: string): string | null {
  /*
   * The refs approvals carry are `<server>/<tool>` or a bare tool name, and the closed shape allows
   * one token of letters, digits and `._-` — so an underscore is already legal and is KEPT. Only what
   * the shape forbids (spaces, slashes, parentheses) becomes a dash: rewriting a legal character
   * would make the subject disagree with the tool's own name.
   */
  const last = toolRef.split("/").filter(Boolean).at(-1) ?? "";
  const cleaned = last
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (!cleaned) return null;
  const subject = `tool:${cleaned.slice(0, 80).replace(/[-.]+$/g, "")}`;
  return subject.length > 5 ? subject : null;
}

/** The subject for a skill's version, which is the hash the row already carries. */
export function skillSubject(slug: string, version: string): string | null {
  const name = slug
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const hash = version.toLowerCase();
  if (!name || !/^[0-9a-f]{64}$/.test(hash)) return null;
  return `skill:${name}@${hash}`;
}

/** The subject for a routine, whose ids are already one token. */
export function routineSubject(routineId: string): string | null {
  return /^[A-Za-z0-9_-]{1,64}$/.test(routineId)
    ? `routine:${routineId}`
    : null;
}

export type DecisionObserver = {
  /**
   * The person answered an approval. `allow` covers every way of saying yes (`allow_once`,
   * `allow_conversation`, `allow_always`) and `handled` is the person doing it themselves — both are
   * the person accepting what the Bot asked; only `deny` is a refusal.
   */
  approvalDecided: (input: {
    ownerUserId: string;
    botId: string;
    threadId: string;
    runId: string;
    toolRef: string;
    decision: "allow" | "deny" | "handled";
  }) => Promise<boolean>;
  /** A skill revision was undone: the person put the previous text back. */
  skillRevisionUndone: (input: {
    ownerUserId: string;
    botId: string;
    threadId: string | null;
    runId: string | null;
    slug: string;
    /** The version that was undone — the revision the Bot produced. */
    version: string;
  }) => Promise<boolean>;
  /** A routine the Bot set up was edited or undone by the person. */
  routineChanged: (input: {
    ownerUserId: string;
    botId: string;
    threadId: string | null;
    runId: string | null;
    routineId: string;
    kind: "edit" | "undo";
  }) => Promise<boolean>;
};

export function createDecisionObserver(options: {
  signals: Pick<LearningSignals, "record">;
  /**
   * The most recent run of a conversation, or the run a revision belongs to.
   *
   * NEEDED BECAUSE TWO OF THE FOUR GESTURES DO NOT CARRY A RUN. An approval row does (`action.runId`);
   * a skill revision and a routine carry only the conversation they happened in. The signal's whole
   * value is pointing at the events that show what the Bot did, so the run is resolved here from the
   * thread rather than invented — and when no run is found, nothing is written, because a signal
   * pointing at no evidence teaches nothing.
   */
  latestRun?: (threadId: string) => Promise<string | null>;
  log?: (line: Record<string, unknown>) => void;
}): DecisionObserver {
  const log =
    options.log ??
    ((line: Record<string, unknown>) =>
      console.info(
        JSON.stringify({ type: "learning-signal-not-recorded", ...line }),
      ));

  /**
   * One write, with every reason it cannot happen answered as `false`.
   *
   * `runId` and `threadId` are REQUIRED BY THE TABLE, and a gesture that happens outside a run — an
   * approval decided from a page rather than from the conversation, an old routine edited from a
   * list — has neither. Such a gesture is not recorded, because a signal pointing at no run would be
   * evidence of nothing: the distiller reads the run's events to know what happened. That is why the
   * callers pass what they have and this refuses politely rather than writing a half row.
   */
  async function write(input: {
    ownerUserId: string;
    botId: string;
    threadId: string | null;
    runId: string | null;
    kind: LearningSignalKind;
    subject: string | null;
    ok?: boolean;
    gesture: string;
  }): Promise<boolean> {
    if (!input.subject || !input.threadId) return false;
    /*
     * The run, given or resolved from the conversation. A gesture that names neither is not
     * recorded: the distiller reads the run's events, so a row without a run is evidence of nothing.
     */
    const runId =
      input.runId ??
      (await options.latestRun?.(input.threadId).catch(() => null)) ??
      null;
    if (!runId) return false;
    try {
      return await options.signals.record({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        threadId: input.threadId,
        runId,
        kind: input.kind,
        subject: input.subject,
        ...(input.ok === undefined ? {} : { ok: input.ok }),
      });
    } catch (error) {
      log({
        gesture: input.gesture,
        error: error instanceof Error ? error.name : "UnknownError",
      });
      return false;
    }
  }

  return {
    async approvalDecided(input) {
      return write({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        threadId: input.threadId,
        runId: input.runId,
        // `allow_*` and `handled` are both acceptance; only `deny` is a refusal.
        kind: input.decision === "deny" ? "deny" : "approve",
        subject: toolSubject(input.toolRef),
        gesture: "approval",
      });
    },
    async skillRevisionUndone(input) {
      return write({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        threadId: input.threadId,
        runId: input.runId,
        kind: "undo",
        subject: skillSubject(input.slug, input.version),
        gesture: "skill_undo",
      });
    },
    async routineChanged(input) {
      return write({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        threadId: input.threadId,
        runId: input.runId,
        kind: input.kind,
        subject: routineSubject(input.routineId),
        gesture: "routine_change",
      });
    },
  };
}
