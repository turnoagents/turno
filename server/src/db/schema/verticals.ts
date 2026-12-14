import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./core";

/**
 * One approved follow-up, recorded by a vertical's own tool. A row exists only because the server's
 * approval service carried out an approved action; there is no HTTP write route beside it.
 *
 * `approved_by` is the person who decided, not the person who asked the Bot. It is nullable because
 * an action carried out outside a live approval execution may not know the decider; the approval
 * row and its `approval.person_decided` trail row still hold it. A deployment that knows the
 * decider writes it here too, so a leads screen does not need to join the audit table.
 */
export const verticalFollowups = pgTable(
  "vertical_followups",
  {
    id: text("id").primaryKey(),
    verticalId: text("vertical_id").notNull(),
    leadId: text("lead_id").notNull(),
    leadName: text("lead_name").notNull(),
    vehicle: text("vehicle").notNull(),
    message: text("message").notNull(),
    status: text("status").notNull().default("approved_for_send"),
    approvedBy: text("approved_by").references(() => users.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    threadId: text("thread_id"),
    runId: text("run_id"),
    toolCallId: text("tool_call_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("vertical_followups_lead_idx").on(
      table.verticalId,
      table.leadId,
      table.approvedAt,
    ),
  ],
);
