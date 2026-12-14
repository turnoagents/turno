CREATE TABLE "message_reactions" (
	"thread_id" text,
	"channel_id" text,
	"message_id" text NOT NULL,
	"user_id" text,
	"agent_id" text,
	"emoji" text NOT NULL,
	"shown_to_run" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_reactions_one_author" CHECK (("user_id" is null) <> ("agent_id" is null)),
	CONSTRAINT "message_reactions_one_conversation" CHECK (("thread_id" is null) <> ("channel_id" is null))
);
--> statement-breakpoint
ALTER TABLE "message_reactions" ADD CONSTRAINT "message_reactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_reactions_thread_person_unique" ON "message_reactions" USING btree ("thread_id","message_id","user_id","emoji") WHERE "thread_id" is not null and "user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "message_reactions_thread_agent_unique" ON "message_reactions" USING btree ("thread_id","message_id","agent_id","emoji") WHERE "thread_id" is not null and "agent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "message_reactions_channel_person_unique" ON "message_reactions" USING btree ("channel_id","message_id","user_id","emoji") WHERE "channel_id" is not null and "user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "message_reactions_channel_agent_unique" ON "message_reactions" USING btree ("channel_id","message_id","agent_id","emoji") WHERE "channel_id" is not null and "agent_id" is not null;--> statement-breakpoint
CREATE INDEX "message_reactions_thread_idx" ON "message_reactions" USING btree ("thread_id","message_id") WHERE "thread_id" is not null;--> statement-breakpoint
CREATE INDEX "message_reactions_channel_idx" ON "message_reactions" USING btree ("channel_id","message_id") WHERE "channel_id" is not null;
