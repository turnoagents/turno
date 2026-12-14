import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { users } from "./core";

/**
 * One emoji on one message, from one person or from one Bot.
 *
 * WHY A TABLE AND NOT A FIELD ON THE MESSAGE. A one-Bot conversation keeps its messages as a JSON
 * snapshot per run (`local_thread_run.messages`), and a group keeps one row per message
 * (`group_messages`). Neither is a place for a growing list that several people write to at once:
 * the same message can carry a reaction from each of six people, and two of them pressing at the same
 * moment must both land.
 *
 * TWO KINDS OF CONVERSATION, ONE TABLE. A one-Bot conversation is addressed by `thread_id` (the id
 * the transcript already uses, and the id a person's own thread carries); a group is addressed by
 * `channel_id`. Exactly one of the two is set — the check below says so — because a message belongs
 * to one conversation and a conversation is one of the two kinds.
 *
 * THE KEY IS (conversation, message, author, emoji). A person may put the same emoji on a message
 * once and taking it back removes the row; the same person may put three different emoji on it. Two
 * partial unique indexes say that, one per conversation kind, because a unique index over a nullable
 * pair would allow the same row twice when the other column is null.
 *
 * THE AUTHOR IS ONE OF TWO KINDS, and never both: `user_id` for a person, `agent_id` for a Bot. A row
 * with neither is not a reaction by anybody, and a row with both would make "who reacted" unanswerable.
 */
export const messageReactions = pgTable(
  "message_reactions",
  {
    /** The one-Bot conversation the message is in; null for a group. */
    threadId: text("thread_id"),
    /** The group conversation the message is in; null for a one-Bot conversation. */
    channelId: text("channel_id"),
    /** The message the reaction is on: the same id the transcript draws. */
    messageId: text("message_id").notNull(),
    /** The person who reacted, when a person did. */
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** The Bot that reacted, when a Bot did. */
    agentId: text("agent_id"),
    /** The emoji itself: the picker offers a fixed list, never typed free text. */
    emoji: text("emoji").notNull(),
    /**
     * The turn that has already been told about it, or null (#474).
     *
     * A REACTION IS SHOWN TO THE BOT ONCE. The next turn reads every reaction not yet marked and
     * writes this on the same row, so the Emoji is said once and never again; a reaction taken back
     * simply disappears, because the row does. Without this the same emoji would be repeated in every
     * turn for ever, which is how a "what people reacted with" line becomes noise.
     */
    shownToRun: text("shown_to_run"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    /** One reaction per (message, author, emoji), in a one-Bot conversation. */
    uniqueIndex("message_reactions_thread_person_unique")
      .on(table.threadId, table.messageId, table.userId, table.emoji)
      .where(
        sql`${table.threadId} is not null and ${table.userId} is not null`,
      ),
    /** The same, for a Bot's own reaction in a one-Bot conversation. */
    uniqueIndex("message_reactions_thread_agent_unique")
      .on(table.threadId, table.messageId, table.agentId, table.emoji)
      .where(
        sql`${table.threadId} is not null and ${table.agentId} is not null`,
      ),
    /** The same two, for a group. */
    uniqueIndex("message_reactions_channel_person_unique")
      .on(table.channelId, table.messageId, table.userId, table.emoji)
      .where(
        sql`${table.channelId} is not null and ${table.userId} is not null`,
      ),
    uniqueIndex("message_reactions_channel_agent_unique")
      .on(table.channelId, table.messageId, table.agentId, table.emoji)
      .where(
        sql`${table.channelId} is not null and ${table.agentId} is not null`,
      ),
    /** Reading one conversation's reactions: by the column that names it. */
    index("message_reactions_thread_idx")
      .on(table.threadId, table.messageId)
      .where(sql`${table.threadId} is not null`),
    index("message_reactions_channel_idx")
      .on(table.channelId, table.messageId)
      .where(sql`${table.channelId} is not null`),
    /** A reaction belongs to exactly one author. */
    check(
      "message_reactions_one_author",
      sql`(${table.userId} is null) <> (${table.agentId} is null)`,
    ),
    /** And to exactly one kind of conversation. */
    check(
      "message_reactions_one_conversation",
      sql`(${table.threadId} is null) <> (${table.channelId} is null)`,
    ),
  ],
);
