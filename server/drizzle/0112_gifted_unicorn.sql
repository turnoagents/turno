ALTER TABLE "channels" ADD COLUMN "main_agent_id" text;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "main_owner_user_id" text;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_main_agent_id_agents_id_fk" FOREIGN KEY ("main_agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_main_owner_user_id_users_id_fk" FOREIGN KEY ("main_owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channels_main_per_person_bot_idx" ON "channels" USING btree ("main_owner_user_id","main_agent_id") WHERE "channels"."main_agent_id" is not null and "channels"."deleted_at" is null;
--> statement-breakpoint
/*
 * THE CONVERSATION EACH PERSON ALREADY TREATS AS THE BOT'S OWN (§ CHAT-MAIN, Atlas 15/11).
 *
 * Only conversations that qualify as a "direct" one: the person is a member, the roster is exactly
 * one Bot, it is not a task's conversation, and it is not deleted. That is the same test
 * `channelStore.direct()` makes at run time, so the backfill cannot crown a conversation the code
 * would then refuse to reuse.
 *
 * THE MAIN ONE IS THE ONE WHOSE LAST MESSAGE IS MOST RECENT. Atlas: "é onde está o contexto vivo".
 *
 * `last_message_at` alone, NOT `coalesce(last_message_at, created_at)`: a conversation created last
 * week and never used would otherwise outrank one that was used in March, which is the opposite of
 * "where the live context is". A conversation with no message at all sorts last, and among those the
 * oldest wins — a tie-break that also covers two conversations made in the same second by the very
 * race `direct()`'s lock exists for, so the pick is never arbitrary.
 *
 * NOTHING IS CREATED AND NOTHING IS DELETED: pairs with no such conversation get no main, and the
 * conversation it does not choose keeps its title and becomes a subject conversation.
 *
 * IDEMPOTENT, AND NOT ONLY BY THE `main_agent_id is null` FILTER. With two conversations for one
 * pair, filtering the already-marked one out leaves the OTHER as a candidate, and a second run would
 * then try to mark that one too and collide with the unique index. So a pair that already has a main
 * is excluded as a pair. (A migration is run once; this is what makes it safe to run again after a
 * partial failure, which is the only reason to make it idempotent at all.)
 */
WITH direct_conversations AS (
  SELECT
    c.id AS channel_id,
    m.user_id AS owner_user_id,
    a.agent_id,
    c.last_message_at,
    c.created_at
  FROM channels c
  JOIN channel_memberships m ON m.channel_id = c.id
  JOIN channel_agents a ON a.channel_id = c.id
  WHERE c.deleted_at IS NULL
    AND c.main_agent_id IS NULL
    AND (SELECT count(*) FROM channel_agents ca WHERE ca.channel_id = c.id) = 1
    -- One person's conversation: a main has exactly one owner (Atlas review, #98).
    AND (SELECT count(*) FROM channel_memberships cm WHERE cm.channel_id = c.id) = 1
    AND NOT EXISTS (SELECT 1 FROM bot_tasks t WHERE t.channel_id = c.id)
    -- A pair that already has a main conversation is finished; see the note above.
    AND NOT EXISTS (
      SELECT 1 FROM channels main
      WHERE main.main_owner_user_id = m.user_id
        AND main.main_agent_id = a.agent_id
        AND main.deleted_at IS NULL
    )
),
chosen AS (
  SELECT DISTINCT ON (owner_user_id, agent_id)
    channel_id, owner_user_id, agent_id
  FROM direct_conversations
  ORDER BY owner_user_id, agent_id,
           last_message_at DESC NULLS LAST,
           created_at ASC,
           channel_id ASC
)
UPDATE channels c
SET main_agent_id = chosen.agent_id,
    main_owner_user_id = chosen.owner_user_id,
    updated_at = now()
FROM chosen
WHERE c.id = chosen.channel_id;
