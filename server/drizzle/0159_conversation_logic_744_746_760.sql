CREATE TABLE "conversation_context_settings" (
	"thread_id" text NOT NULL,
	"bot_id" text DEFAULT 'default' NOT NULL,
	"custom_limit_tokens" integer,
	"state_path" text,
	"state_markdown" text,
	"hysteresis_anchor_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_context_settings_thread_id_bot_id_pk" PRIMARY KEY("thread_id","bot_id")
);
--> statement-breakpoint
CREATE TABLE "approval_full_access_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"channel_id" text,
	"bot_id" text NOT NULL,
	"reason" text NOT NULL,
	"blocked_action" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"previous_mode" text DEFAULT 'auto' NOT NULL,
	"effective_mode" text DEFAULT 'auto' NOT NULL,
	"decided_by_user_id" text,
	"decided_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	"blocked_by_admin" jsonb,
	"user_turns_at_request" text DEFAULT '0' NOT NULL,
	"user_turns_at_decision" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_full_access_requests_status_check" CHECK ("approval_full_access_requests"."status" IN ('pending', 'approved', 'denied', 'ended', 'blocked_by_admin')),
	CONSTRAINT "approval_full_access_requests_prev_mode_check" CHECK ("approval_full_access_requests"."previous_mode" IN ('auto', 'manual', 'full')),
	CONSTRAINT "approval_full_access_requests_eff_mode_check" CHECK ("approval_full_access_requests"."effective_mode" IN ('auto', 'manual', 'full'))
);
--> statement-breakpoint
ALTER TABLE "approval_full_access_requests" ADD CONSTRAINT "approval_full_access_requests_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_full_access_requests" ADD CONSTRAINT "approval_full_access_requests_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_context_settings_bot_idx" ON "conversation_context_settings" USING btree ("bot_id","thread_id");--> statement-breakpoint
CREATE INDEX "approval_full_access_requests_conv_idx" ON "approval_full_access_requests" USING btree ("owner_user_id","thread_id","bot_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_full_access_requests_one_pending_idx" ON "approval_full_access_requests" USING btree ("owner_user_id","thread_id","bot_id") WHERE "approval_full_access_requests"."status" = 'pending';