import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { groupMessages } from "../db/schema/group";
import { messageReactions } from "../db/schema/reactions";

/**
 * The emoji a person may put on a message.
 *
 * A FIXED LIST, and deliberately small: the picker draws these and nothing else, so a reaction is
 * always one of a handful the product has decided to show. A free emoji field would be a new piece of
 * text on the wire, would need a picker library (which the fast deploy does not take), and would let
 * one person's reaction become an image the next person has to render. Eight is what the picker holds
 * without wrapping, in the app's own Popover, at 390.
 */
export const REACTIONS = [
  "👍",
  "❤️",
  "😂",
  "🎉",
  "👀",
  "🔥",
  "✅",
  "🙏",
  "😮",
  "😢",
  "👏",
  "💯",
  "🤔",
  "🚀",
  "👎",
  "😅",
  "🙌",
  "⭐",
] as const;

export type Reaction = (typeof REACTIONS)[number];

const ALLOWED = new Set<string>(REACTIONS);

export function isReaction(value: unknown): value is Reaction {
  return typeof value === "string" && ALLOWED.has(value);
}

/**
 * Which conversation a message belongs to: a one-Bot thread, or a group channel.
 *
 * ONE OR THE OTHER, never both, which is what the table's own check says. The two are addressed by
 * different ids because they are different things: a one-Bot conversation is a thread the deployer
 * minted and whose messages live in a run snapshot; a group is a channel whose messages are rows.
 */
export type ConversationRef =
  | { kind: "thread"; threadId: string }
  | { kind: "channel"; channelId: string };

/** The column pair a conversation is addressed by, for a query. */
function whereOf(conversation: ConversationRef) {
  return conversation.kind === "thread"
    ? { threadId: conversation.threadId, channelId: null }
    : { threadId: null, channelId: conversation.channelId };
}

/** One message's reactions, as the transcript draws them: grouped, with who and how many. */
export type ReactionGroup = {
  emoji: string;
  /** How many people and Bots put it there. */
  count: number;
  /** The people who did, by name, for the tooltip. Bots are counted but not named. */
  people: string[];
  /** Whether the person reading is one of them, so the chip can be drawn pressed. */
  mine: boolean;
};

/** A conversation's reactions, keyed by the message they are on. */
export type ReactionsByMessage = Map<string, ReactionGroup[]>;

/**
 * How many reactions one note lists. A conversation can hold hundreds, and a prompt is not a log: the
 * latest are said, and the note says how many it left out.
 */
const NOTE_LIMIT = 20;

/**
 * Reading, writing and counting the reactions of a conversation.
 *
 * MEMBERSHIP IS THE CALLER'S TO CHECK, not this module's: the routes resolve whether the person may
 * read the conversation before they hand its id here, and the ownership check is the same one they
 * already apply to the messages. What this adds is the shape of the answer and the uniqueness rules,
 * which live in the table (partial unique indexes) so two presses in the same millisecond cannot both
 * land.
 */
export function createReactions(database: Database) {
  const conversationOf = (conversation: ConversationRef) =>
    conversation.kind === "thread"
      ? eq(messageReactions.threadId, conversation.threadId)
      : eq(messageReactions.channelId, conversation.channelId);

  return {
    /**
     * Every reaction on a conversation's messages, keyed by message.
     *
     * ONE QUERY FOR THE WHOLE CONVERSATION rather than one per message: the transcript draws all of
     * them, and a conversation of forty messages would otherwise be forty round trips on every open.
     */
    async forConversation(
      conversation: ConversationRef,
      viewerId: string,
      messageIds?: readonly string[],
    ): Promise<ReactionsByMessage> {
      const where =
        messageIds && messageIds.length > 0
          ? and(
              conversationOf(conversation),
              inArray(messageReactions.messageId, [...messageIds]),
            )
          : conversationOf(conversation);
      const rows = await database
        .select({
          messageId: messageReactions.messageId,
          emoji: messageReactions.emoji,
          userId: messageReactions.userId,
          name: sql<
            string | null
          >`(select ${sql.identifier("name")} from users where users.id = ${messageReactions.userId})`,
        })
        .from(messageReactions)
        .where(where)
        .orderBy(asc(messageReactions.createdAt));
      const byMessage = new Map<string, Map<string, ReactionGroup>>();
      for (const row of rows) {
        const groups =
          byMessage.get(row.messageId) ?? new Map<string, ReactionGroup>();
        const group = groups.get(row.emoji) ?? {
          emoji: row.emoji,
          count: 0,
          people: [],
          mine: false,
        };
        group.count += 1;
        if (row.userId) {
          if (row.userId === viewerId) group.mine = true;
          if (row.name) group.people.push(row.name);
        }
        groups.set(row.emoji, group);
        byMessage.set(row.messageId, groups);
      }
      const out: ReactionsByMessage = new Map();
      for (const [messageId, groups] of byMessage)
        out.set(messageId, [...groups.values()]);
      return out;
    },

    /**
     * Put an emoji on a message, or leave the message as it was.
     *
     * A REPEAT IS NOT AN ERROR AND NOT A SECOND CHIP: pressing the same emoji twice is one reaction,
     * which is why the insert says `on conflict do nothing` against the table's own unique index.
     */
    async add(input: {
      conversation: ConversationRef;
      messageId: string;
      userId: string;
      emoji: string;
    }): Promise<void> {
      await database
        .insert(messageReactions)
        .values({
          ...whereOf(input.conversation),
          messageId: input.messageId,
          userId: input.userId,
          emoji: input.emoji,
        })
        .onConflictDoNothing();
    },

    /** Take the caller's own emoji off a message. Somebody else's is not theirs to remove. */
    async remove(input: {
      conversation: ConversationRef;
      messageId: string;
      userId: string;
      emoji: string;
    }): Promise<void> {
      await database
        .delete(messageReactions)
        .where(
          and(
            conversationOf(input.conversation),
            eq(messageReactions.messageId, input.messageId),
            eq(messageReactions.userId, input.userId),
            eq(messageReactions.emoji, input.emoji),
          ),
        );
    },

    /**
     * Whether a conversation holds a message with this id (#474 review).
     *
     * A MESSAGE IS INSIDE A RUN'S SNAPSHOT for a one-Bot conversation and a row for a group, so the
     * two are asked differently. This exists so a reaction cannot be written against an id nobody
     * can reach: a wrong id would otherwise become a row that every later read carried for ever.
     */
    async hasMessage(
      conversation: ConversationRef,
      messageId: string,
    ): Promise<boolean> {
      if (!messageId || messageId.length > 160) return false;
      if (conversation.kind === "channel") {
        const [row] = await database
          .select({ one: sql<number>`1` })
          .from(groupMessages)
          .where(
            and(
              eq(groupMessages.id, messageId),
              eq(groupMessages.channelId, conversation.channelId),
            ),
          )
          .limit(1);
        return row !== undefined;
      }
      const appendOnlyRows = (await database.execute(sql`
        select 1
        from local_thread_message
        where thread_id = ${conversation.threadId}
          and message_id = ${messageId}
        limit 1`)) as unknown as unknown[];
      if (appendOnlyRows.length > 0) return true;
      const rows = (await database.execute(sql`
        select 1
        from local_thread_run run
        where run.thread_id = ${conversation.threadId}
          and exists (
            select 1 from jsonb_array_elements(run.messages) as message
            where message->>'id' = ${messageId}
          )
        limit 1`)) as unknown as unknown[];
      return rows.length > 0;
    },

    /**
     * What people reacted with that no turn has been told yet (#474): the emoji, who put it there and
     * a short piece of the message it is on. An emoji alone does not say what was liked.
     *
     * READ ONLY, AND THAT IS THE POINT. Asking changes no row, so whoever asks — a run that is
     * starting, a test, a screen — leaves the reactions as they were; `markTold` is what records them
     * said, and only the run that said them calls it, once it has finished. The first version marked
     * on the read: opening a conversation consumed the reactions before any model saw them, and a run
     * that failed lost them.
     *
     * The key comes back with each one because the table has no id: the mark names the same rows the
     * read answered, and a reaction put there in between is not among them.
     */
    async unsaid(
      conversation: ConversationRef,
      messageText: (
        messageId: string,
      ) => string | undefined | Promise<string | undefined>,
    ): Promise<UnsaidReaction[]> {
      const rows = await database
        .select({
          key: reactionKey(),
          messageId: messageReactions.messageId,
          emoji: messageReactions.emoji,
          person: sql<
            string | null
          >`(select ${sql.identifier("name")} from users where users.id = ${messageReactions.userId})`,
        })
        .from(messageReactions)
        .where(
          and(
            conversationOf(conversation),
            isNull(messageReactions.shownToRun),
            isNull(messageReactions.agentId),
          ),
        )
        .orderBy(asc(messageReactions.createdAt));
      /*
       * THE WORDS ARE LOOKED UP FOR THE LATEST ONLY. Finding a message's text reads the thread's runs,
       * and only the last `NOTE_LIMIT` reactions are ever said (see `reactionSentence`): asking for the
       * words of the rest would be hundreds of reads for text nobody sees.
       */
      const said = new Map<string, string>();
      const out: UnsaidReaction[] = [];
      for (const [index, row] of rows.entries()) {
        if (index >= rows.length - NOTE_LIMIT && !said.has(row.messageId)) {
          const words = await messageText(row.messageId);
          said.set(
            row.messageId,
            (words ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
          );
        }
        out.push({
          key: row.key,
          emoji: row.emoji,
          person: row.person,
          said: said.get(row.messageId) ?? "",
        });
      }
      return out;
    },

    /**
     * The run that said these reactions has finished: they are told, and never said again (#474).
     *
     * ONLY THE ROWS NAMED, and only the ones still untold: a reaction put there while the run was
     * going is not in `keys` and is said on the next turn. The run's id is written so a row says
     * which turn told it.
     */
    async markTold(keys: readonly string[], runId: string): Promise<void> {
      if (keys.length === 0) return;
      await database.execute(sql`
        update message_reactions
        set shown_to_run = ${runId}
        where shown_to_run is null
          and ${reactionKey()} in (${sql.join(
            keys.map((key) => sql`${key}`),
            sql`, `,
          )})`);
    },

    /**
     * Remove every reaction of a conversation that is being deleted.
     *
     * A DELETED CONVERSATION MUST NOT LEAVE ITS EMOJI BEHIND. `thread_id` and `channel_id` carry no
     * foreign key on purpose — a one-Bot thread is not a row `message_reactions` can point at, since
     * the local thread tables are created by the persistence DDL and cleanup is by id — so the
     * deletion path calls this rather than relying on a cascade. Returns how many went.
     */
    async forget(conversation: ConversationRef): Promise<number> {
      const removed = await database
        .delete(messageReactions)
        .where(conversationOf(conversation))
        .returning({ messageId: messageReactions.messageId });
      return removed.length;
    },
  };
}

export type Reactions = ReturnType<typeof createReactions>;

/**
 * The sentence a Bot is told about reactions no turn has said yet (#474), or null when there are none.
 *
 * The emoji, who put it there and the first words of the message it is on, one reaction to a line, the
 * latest last. In English because it is for the model, like every other line the server writes into a
 * prompt; the words quoted are the conversation's own.
 */
export function reactionSentence(
  fresh: readonly UnsaidReaction[],
): string | null {
  if (fresh.length === 0) return null;
  const listed = fresh.slice(-NOTE_LIMIT);
  const lines = listed.map((one) => {
    const who = one.person ?? "Somebody";
    return one.said
      ? `${who} reacted ${one.emoji} to "${one.said}"`
      : `${who} reacted ${one.emoji}`;
  });
  const left = fresh.length - listed.length;
  if (left > 0) lines.unshift(`(${left} earlier reactions are not listed)`);
  return `Since your last turn, in this conversation:\n${lines.join("\n")}`;
}

/** A reaction no turn has been told about yet, with the words of the message it is on. */
export type UnsaidReaction = {
  /** The row's identity, which `markTold` names. See `reactionKey`. */
  key: string;
  emoji: string;
  /** The person who put it there, by name, or null when the person has no name. */
  person: string | null;
  /** The first words of the message it is on; empty for all but the latest `NOTE_LIMIT`, which are counted, not said. */
  said: string;
};

/**
 * One reaction row's identity, as a string (#474).
 *
 * THE TABLE HAS NO `id`: a reaction is identified by its conversation, its message, who put it there
 * and which emoji. This is that key, in one expression both the read and the mark can use.
 */
function reactionKey() {
  return sql<string>`coalesce(message_reactions.thread_id, message_reactions.channel_id, '') || ':' || message_reactions.message_id || ':' || coalesce(message_reactions.user_id, '') || ':' || message_reactions.emoji`;
}
