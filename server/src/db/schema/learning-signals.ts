/**
 * The person's side of a run, as evidence for a proposed skill (§ LEARN-LOOP, #115, fatia 1).
 *
 * WHY THERE IS NO TRAJECTORY TABLE. The agent's half already lives in `local_thread_run`
 * (`server/src/persistence/schema.ts`): every finished run's AG-UI events and message snapshot, with
 * the same `run_id`. A second table copying those events would be the most sensitive data in the
 * product stored twice. So this table holds only what nothing records today — which decision the
 * person made about what the Bot did — and points at the run by id.
 *
 * WHY A CLOSED LIST AND NOT A COPY OF THE DECISION. A row holding the person's words, the tool's
 * arguments or a credential teaches nothing extra: the lesson in a refusal is *which action was
 * refused*. `kind` is an enum, `subject` is one of three fixed shapes, and there is nowhere to put
 * text. A test proves the refusal rather than trusting the type.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";

/** What the person decided about what the Bot did. Never free text. */
export const learningSignalKind = pgEnum("learning_signal_kind", [
  "approve",
  "deny",
  "correct",
  "undo",
  "edit",
]);

/**
 * The shapes a subject may take: `tool:send_email`, `skill:weekly-report@<sha256>`,
 * `routine:<id>`. An anchored, bounded pattern rather than a CHECK with `like`, so the database and
 * the TypeScript refuse exactly the same strings. Kept as SQL here and as regular expressions in
 * `learning/signals.ts`; both are tested against the same table of cases.
 */
const SUBJECT_SHAPE = sql`(
  "subject" ~ '^tool:[a-z0-9][a-z0-9_.-]{0,79}$'
  or "subject" ~ '^skill:[a-z0-9][a-z0-9-]{0,63}@[0-9a-f]{64}$'
  or "subject" ~ '^routine:[A-Za-z0-9_-]{1,64}$'
)`;

export const learningSignals = pgTable(
  "learning_signals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * Whose run this is. Every read filters on it: one person's decisions are not another's to list,
     * to forget, or to learn from.
     */
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id").notNull(),
    /**
     * The conversation this happened in. Deliberately NOT a foreign key: deleting a conversation is
     * a soft delete (`channels.deletedAt`), so a cascade would never fire and the cleanup has to run
     * in the delete path itself. See `forgetConversation` in `learning/signals.ts`.
     */
    threadId: text("thread_id").notNull(),
    /**
     * The run whose events are the agent's half, in `local_thread_run`. A plain column for the same
     * reason: that table is created by runtime DDL (`LOCAL_PERSISTENCE_DDL`), not by a migration, so
     * no foreign key can be declared against it from here.
     */
    runId: text("run_id").notNull(),
    kind: learningSignalKind("kind").notNull(),
    /** `tool:<name>`, `skill:<slug>@<version>` or `routine:<id>`; see `SUBJECT_SHAPE`. */
    subject: text("subject").notNull(),
    /** Whether the action the subject names succeeded, where the caller knows. */
    ok: boolean("ok"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    /*
     * The distillation's read: "this Bot's signals since the last pass". Without it that query scans
     * a table that grows one row per decision.
     */
    index("learning_signals_bot_time_idx").on(
      table.botId,
      table.createdAt.desc(),
    ),
    /*
     * The retention sweep reads by age across every person, and the conversation delete reads by
     * thread; each gets its own index so neither is a scan.
     */
    index("learning_signals_created_idx").on(table.createdAt),
    index("learning_signals_thread_idx").on(table.threadId),
    /*
     * The owner's read, which is every read a person makes: their own evidence, newest first.
     */
    index("learning_signals_owner_time_idx").on(
      table.ownerUserId,
      table.createdAt.desc(),
    ),
    // One row per decision: the same run deciding the same thing twice is one event.
    uniqueIndex("learning_signals_unique_idx").on(
      table.runId,
      table.kind,
      table.subject,
    ),
    // Enforced by the database too, not only by the TypeScript that writes it.
    check("learning_signals_subject_shape", SUBJECT_SHAPE),
  ],
);
