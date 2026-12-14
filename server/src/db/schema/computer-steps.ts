/**
 * One computer step, keyed so it runs once (#501).
 *
 * THE KEY IS THE PERSON, THE BOT, THE CONVERSATION AND THE TOOL CALL. A reconnection can send the
 * same tool call again; the page can retry; a run can be carried on in another process. All of them
 * arrive with the same four values, and the unique index is what makes the second one find the
 * first instead of clicking twice.
 *
 * THE OUTCOME IS ENCRYPTED, not merely redacted. A computer step's result can carry page text, a
 * command's output or a file; the row is not a transcript and must not become a second, plaintext
 * copy of one. It is sealed with the deployment's key-encryption key, kept under the same retention
 * as the audit trail, and read only by the step runner that needs it to answer a repeat. The audit
 * redaction is applied before sealing as a second layer.
 */
import {
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";

export const COMPUTER_STEP_STATUSES = [
  "running",
  "done",
  "failed",
  "unknown",
] as const;

export type ComputerStepStatus = (typeof COMPUTER_STEP_STATUSES)[number];

export const computerSteps = pgTable(
  "computer_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id").notNull(),
    threadId: text("thread_id").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    runId: text("run_id").notNull(),
    tool: text("tool").notNull(),
    status: text("status").$type<ComputerStepStatus>().notNull(),
    /** The sealed `{ok, result|error}` the first run produced. Never plaintext. */
    outcomeCiphertext: text("outcome_ciphertext"),
    /** The process that claimed it; only that owner may finish it. */
    owner: text("owner").notNull(),
    /** When a `running` row is old enough that its owner may be gone. */
    leaseUntil: timestamp("lease_until", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("computer_steps_key_idx").on(
      table.userId,
      table.botId,
      table.threadId,
      table.toolCallId,
    ),
    index("computer_steps_status_lease_idx").on(table.status, table.leaseUntil),
    index("computer_steps_created_idx").on(table.createdAt),
  ],
);
