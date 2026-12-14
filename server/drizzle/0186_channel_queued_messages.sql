CREATE TABLE "channel_queued_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" text NOT NULL,
	"user_id" text NOT NULL,
	"content" text NOT NULL,
	"attachment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"command_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"connection_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"claimed_by" text,
	"claimed_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_queued_messages" ADD CONSTRAINT "channel_queued_messages_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_queued_messages" ADD CONSTRAINT "channel_queued_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_queued_messages_channel_state_order_idx" ON "channel_queued_messages" USING btree ("channel_id","state","created_at","id");--> statement-breakpoint
CREATE INDEX "channel_queued_messages_sending_claimed_idx" ON "channel_queued_messages" USING btree ("state","claimed_at");