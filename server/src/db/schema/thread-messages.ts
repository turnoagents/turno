import {
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/**
 * One row per message in a local conversation (#249).
 *
 * THE SNAPSHOT WAS THE CONVERSATION, AND IT WAS COPIED EVERY TURN. `local_thread_run.messages`
 * holds the whole conversation as one JSON array, and the runner wrote it at the end of every turn,
 * so a conversation of N messages cost O(N^2) bytes over its lifetime. This table keeps one row per
 * message instead: a turn writes only what changed, and storage grows linearly.
 *
 * `ordinal` is the position inside the conversation and the index below serves the paged read. The
 * payload is the AG-UI message exactly as the app and the model receive it, so a reader needs no
 * translation layer. `run_id`, `user_id` and `agent_id` say who wrote it and in which turn; the
 * created_at is the first time the server saw that message.
 *
 * LEGACY SNAPSHOTS ARE STILL READABLE. A thread that has no rows here yet is read from
 * `local_thread_run.messages`, and the background backfill fills this table in batches. This release
 * never deletes the old snapshots.
 */
export const localThreadMessage = pgTable(
  "local_thread_message",
  {
    threadId: text("thread_id").notNull(),
    messageId: text("message_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    runId: text("run_id").notNull(),
    userId: text("user_id").notNull(),
    agentId: text("agent_id").notNull(),
    role: text("role").notNull(),
    payload: jsonb("payload").notNull(),
    payloadHash: text("payload_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.messageId] }),
    index("local_thread_message_thread_ordinal_idx").on(
      table.threadId,
      table.ordinal,
    ),
  ],
);
