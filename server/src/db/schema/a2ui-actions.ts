import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * Persistent idempotency ledger for interactive A2UI actions (`sendId`, #798).
 *
 * Scoped by `(person_id, thread_id, send_id)` so:
 * - double-clicks, reconnect retries, and server restarts never replay the same action twice;
 * - different people sharing a thread never collide on the same `send_id`;
 * - expired entries (`expires_at <= now()`) can be pruned or reclaimed cleanly.
 */
export const a2uiActionDedup = pgTable(
  "a2ui_action_dedup",
  {
    personId: text("person_id").notNull(),
    threadId: text("thread_id").notNull(),
    sendId: text("send_id").notNull(),
    resultJson: jsonb("result_json"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("a2ui_action_dedup_person_thread_send_idx").on(
      table.personId,
      table.threadId,
      table.sendId,
    ),
    index("a2ui_action_dedup_expires_at_idx").on(table.expiresAt),
  ],
);
