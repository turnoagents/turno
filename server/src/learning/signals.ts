/**
 * What the person decided about what a Bot did (§ LEARN-LOOP, #115, fatia 1).
 *
 * THE EVIDENCE IS TWO HALVES, KEPT IN TWO PLACES. The agent's half is already stored: every finished
 * run's AG-UI events and snapshot live in `local_thread_run`, written by the runner. This module owns
 * only the person's half — the decisions nothing records today — in {@link learningSignals}, tied to
 * that run by `runId`. `readRunEvidence` in `learning/run-evidence.ts` is the only way a pass reads the
 * other half, and it projects the events onto a shape with no room for text.
 *
 * THREE RULES THIS FILE EXISTS TO ENFORCE, and each is a test:
 *
 * 1. A ROW CARRIES NO CONTENT. `record` takes a closed shape and refuses anything else by name — a
 *    field dropped silently would let a caller believe its message text was stored.
 * 2. NOTHING IS STORED UNLESS THE PERSON OPTED IN. The preference starts OFF and is read from the
 *    server's own copy, never from anything a client sends. There is no administrative setter.
 * 3. EVERY READ IS THE OWNER'S. A signal is listed, counted and forgotten for its `ownerUserId`, and a
 *    caller asking about somebody else's sees exactly what a nonexistent row looks like.
 */
import { and, eq, lt, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { learningSignalKind, learningSignals } from "../db/schema";
import type { UserPreferencesStore } from "../user-preferences";

/** How long a signal is kept. The skill it produces outlives it; the raw decision does not. */
export const SIGNAL_RETENTION_DAYS = 30;

export type LearningSignalKind = (typeof learningSignalKind.enumValues)[number];

/**
 * The subject shapes, as the same three regular expressions the database's CHECK uses. Kept here so a
 * caller gets a refusal naming the value instead of a constraint violation, and tested against the
 * database so the two cannot drift.
 */
export const LEARNING_SUBJECTS = [
  /^tool:[a-z0-9][a-z0-9_.-]{0,79}$/,
  /^skill:[a-z0-9][a-z0-9-]{0,63}@[0-9a-f]{64}$/,
  /^routine:[A-Za-z0-9_-]{1,64}$/,
] as const;

export function isLearningSubject(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 160) return false;
  return LEARNING_SUBJECTS.some((shape) => shape.test(value));
}

/**
 * What may be recorded. A closed type, not a bag of fields: adding one is a decision made here, in
 * review, rather than a caller slipping a message body in.
 */
export type LearningSignalInput = {
  ownerUserId: string;
  botId: string;
  threadId: string;
  runId: string;
  kind: LearningSignalKind;
  /** `tool:<name>`, `skill:<slug>@<version>` or `routine:<id>`. */
  subject: string;
  /** Whether the action the subject names succeeded, where the caller knows. */
  ok?: boolean;
};

/**
 * Fields a caller might try to add, named so the refusal can say WHICH one and the test can prove the
 * refusal rather than trusting the type.
 */
export const FORBIDDEN_SIGNAL_FIELDS = [
  "text",
  "content",
  "message",
  "messages",
  "prompt",
  "completion",
  "arguments",
  "args",
  "result",
  "output",
  "token",
  "credential",
  "secret",
  "password",
] as const;

export class LearningSignalRefused extends Error {
  constructor(
    readonly reason: "forbidden_field" | "invalid_subject" | "invalid_kind",
    readonly detail?: string,
  ) {
    super(`learning signal refused: ${reason}${detail ? ` (${detail})` : ""}`);
    this.name = "LearningSignalRefused";
  }
}

const ALLOWED_KEYS = new Set([
  "ownerUserId",
  "botId",
  "threadId",
  "runId",
  "kind",
  "subject",
  "ok",
]);

const KINDS: ReadonlySet<string> = new Set(learningSignalKind.enumValues);

/**
 * A signal, or a refusal. The type says what a well-behaved caller passes; this says what happens when
 * one is not: the row is REFUSED, never written with the extra field dropped silently — dropping it
 * would let a caller believe its content was stored.
 */
export function checkedSignal(
  input: Record<string, unknown>,
): LearningSignalInput {
  for (const key of Object.keys(input))
    if (!ALLOWED_KEYS.has(key))
      throw new LearningSignalRefused("forbidden_field", key);
  const value = input as unknown as LearningSignalInput;
  if (!KINDS.has(value.kind))
    throw new LearningSignalRefused("invalid_kind", String(value.kind));
  if (!isLearningSubject(value.subject))
    throw new LearningSignalRefused("invalid_subject", value.subject);
  for (const id of ["ownerUserId", "botId", "threadId", "runId"] as const)
    if (typeof value[id] !== "string" || !value[id].trim())
      throw new LearningSignalRefused("invalid_subject", `missing ${id}`);
  if (value.ok !== undefined && typeof value.ok !== "boolean")
    throw new LearningSignalRefused("invalid_subject", "ok");
  return value;
}

export function createLearningSignals(options: {
  database: Database;
  preferences: Pick<UserPreferencesStore, "read">;
  now?: () => number;
}) {
  const { database, preferences } = options;
  const now = options.now ?? Date.now;

  /** Whether this person allowed their decisions to be recorded. Read on the server, never sent. */
  async function optedIn(ownerUserId: string): Promise<boolean> {
    const stored = await preferences.read(ownerUserId).catch(() => null);
    return stored?.learningSignalsOptIn === true;
  }

  /**
   * Record one signal. Returns whether a row was written: `false` for somebody who did not opt in, and
   * that is not an error — it is the normal case.
   */
  async function record(input: LearningSignalInput): Promise<boolean> {
    const signal = checkedSignal(input as unknown as Record<string, unknown>);
    if (!(await optedIn(signal.ownerUserId))) return false;
    const inserted = await database
      .insert(learningSignals)
      .values({
        ownerUserId: signal.ownerUserId,
        botId: signal.botId,
        threadId: signal.threadId,
        runId: signal.runId,
        kind: signal.kind,
        subject: signal.subject,
        ok: signal.ok ?? null,
      })
      // The same decision about the same thing in one run is one event, whichever replica writes it.
      .onConflictDoNothing()
      .returning({ id: learningSignals.id });
    return inserted.length > 0;
  }

  /** This person's signals, newest first. Scoped: another person's answers as an empty list. */
  async function list(
    ownerUserId: string,
    limit = 100,
  ): Promise<
    Array<{
      id: string;
      botId: string;
      runId: string;
      kind: LearningSignalKind;
      subject: string;
      ok: boolean | null;
      createdAt: Date;
    }>
  > {
    return await database
      .select({
        id: learningSignals.id,
        botId: learningSignals.botId,
        runId: learningSignals.runId,
        kind: learningSignals.kind,
        subject: learningSignals.subject,
        ok: learningSignals.ok,
        createdAt: learningSignals.createdAt,
      })
      .from(learningSignals)
      .where(eq(learningSignals.ownerUserId, ownerUserId))
      .orderBy(sql`${learningSignals.createdAt} desc`)
      .limit(Math.min(Math.max(limit, 1), 500));
  }

  /**
   * How many signals a distillation would read for one Bot since a moment, for this person only.
   * `since` is what makes it "since the last pass"; without it the whole window is counted.
   */
  async function since(
    ownerUserId: string,
    botId: string,
    since: Date | null,
  ): Promise<number> {
    const [row] = await database
      .select({ count: sql<number>`count(*)::int` })
      .from(learningSignals)
      .where(
        and(
          eq(learningSignals.ownerUserId, ownerUserId),
          eq(learningSignals.botId, botId),
          since ? sql`${learningSignals.createdAt} > ${since}` : undefined,
        ),
      );
    return row?.count ?? 0;
  }

  /**
   * The retention sweep: every signal older than the window, for everybody.
   *
   * Not scoped to a person on purpose — it is maintenance, not a read of anybody's evidence, and it
   * returns a count rather than rows.
   */
  async function sweepRetention(
    olderThanDays = SIGNAL_RETENTION_DAYS,
  ): Promise<number> {
    const cutoff = new Date(now() - olderThanDays * 24 * 60 * 60 * 1000);
    const removed = await database
      .delete(learningSignals)
      .where(lt(learningSignals.createdAt, cutoff))
      .returning({ id: learningSignals.id });
    return removed.length;
  }

  /**
   * A conversation is gone, so its evidence goes with it.
   *
   * Called from the channel's own delete path, because deleting a conversation is a SOFT delete
   * (`channels.deletedAt`) and a foreign key would never fire.
   */
  async function forgetConversation(threadId: string): Promise<number> {
    const removed = await database
      .delete(learningSignals)
      .where(eq(learningSignals.threadId, threadId))
      .returning({ id: learningSignals.id });
    return removed.length;
  }

  /**
   * The same cleanup on a TRANSACTION the caller already holds: the conversation's delete path, so the
   * evidence goes in the same commit and a rolled-back delete leaves both.
   */
  async function forgetConversationOn(
    transaction: unknown,
    threadId: string,
  ): Promise<number> {
    const handle = transaction as unknown as Pick<Database, "delete">;
    const removed = await handle
      .delete(learningSignals)
      .where(eq(learningSignals.threadId, threadId))
      .returning({ id: learningSignals.id });
    return removed.length;
  }

  /**
   * "Forget what you learned about me": every signal this person has, plus — through the caller that
   * owns proposals and usage — their proposals and telemetry. A skill they wrote themselves is NOT
   * touched: that is theirs, not something learned about them.
   */
  async function forgetPerson(ownerUserId: string): Promise<number> {
    const removed = await database
      .delete(learningSignals)
      .where(eq(learningSignals.ownerUserId, ownerUserId))
      .returning({ id: learningSignals.id });
    return removed.length;
  }

  return {
    record,
    list,
    since,
    sweepRetention,
    forgetConversation,
    forgetConversationOn,
    forgetPerson,
    optedIn,
  };
}

export type LearningSignals = ReturnType<typeof createLearningSignals>;
