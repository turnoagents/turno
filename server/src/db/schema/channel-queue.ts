import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { channels, users } from "./core";

export type QueuedMessageState = "queued" | "sending" | "sent" | "cancelled";

/**
 * Messages queued by a person while a channel turn is running.
 *
 * State machine:
 *   queued -> sending (claimed_by, claimed_at) -> sent
 *   sending -> queued (released on error or recovered after >2 min without a live turn)
 *   queued -> cancelled (cancelled by author)
 *
 * Ordered deterministically by (created_at, id) so concurrent enqueues never collide on a
 * computed integer position.
 */
export const channelQueuedMessages = pgTable(
  "channel_queued_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    attachmentIds: jsonb("attachment_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    commandIds: jsonb("command_ids").$type<string[]>().notNull().default([]),
    connectionKeys: jsonb("connection_keys")
      .$type<string[]>()
      .notNull()
      .default([]),
    agentId: text("agent_id"),
    state: text("state")
      .$type<QueuedMessageState>()
      .notNull()
      .default("queued"),
    claimedBy: text("claimed_by"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("channel_queued_messages_channel_state_order_idx").on(
      table.channelId,
      table.state,
      table.createdAt,
      table.id,
    ),
    index("channel_queued_messages_sending_claimed_idx").on(
      table.state,
      table.claimedAt,
    ),
  ],
);
