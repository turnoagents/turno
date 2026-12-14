import {
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/**
 * When each message in a local thread arrived, as the server saw it (#490).
 *
 * THE CONVERSATION STORE HAS NO PER-MESSAGE CLOCK. `local_thread_run.messages` is one JSON snapshot
 * per run and `local_thread_run.created_at` is the run's start; the snapshot's AG-UI `Message` has
 * no timestamp. A run can hold the person's question and several Bot turns, so using the run's time
 * for all of them would be the turn's time wearing the message's name.
 *
 * THIS TABLE IS THE SIDECAR. One row per (thread, message), written the first time the server sees
 * the message; `ON CONFLICT DO NOTHING` keeps the first clock. It holds no text, no role and no
 * token: only the id and when the server received it. The JSON snapshot and every model request are
 * untouched, which is what keeps this a read/telemetry concern rather than a change to the protocol.
 *
 * OLD MESSAGES HAVE NO ROW. Absence is honest: the history returns no time for them rather than a
 * run time or the device's clock. A conversation deleted or a person revoked removes its rows with
 * the same cleanup that removes the search copy.
 */
export const threadMessageTime = pgTable(
  "thread_message_time",
  {
    threadId: text("thread_id").notNull(),
    messageId: text("message_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    source: text("source").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.messageId] }),
    index("thread_message_time_thread_idx").on(table.threadId, table.at),
  ],
);
