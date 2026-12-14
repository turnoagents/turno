CREATE TABLE "proactive_bot_learning" (
	"owner_user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"note_edited_by_user_at" timestamp with time zone,
	"last_reaction_at" timestamp with time zone,
	"paused_for_inactivity_at" timestamp with time zone,
	"pause_notified_at" timestamp with time zone,
	"resumed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proactive_bot_learning_pk" PRIMARY KEY("owner_user_id","agent_id"),
	CONSTRAINT "proactive_bot_learning_note_check" CHECK (char_length("proactive_bot_learning"."note") <= 1500)
);
--> statement-breakpoint
ALTER TABLE "proactive_runs" DROP CONSTRAINT "proactive_runs_skip_reason_check";--> statement-breakpoint
ALTER TABLE "proactive_suggestions" ADD COLUMN "feedback" text;--> statement-breakpoint
ALTER TABLE "proactive_suggestions" ADD COLUMN "feedback_reason" text;--> statement-breakpoint
ALTER TABLE "proactive_suggestions" ADD COLUMN "feedback_note" text;--> statement-breakpoint
ALTER TABLE "proactive_suggestions" ADD COLUMN "feedback_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "proactive_bot_learning" ADD CONSTRAINT "proactive_bot_learning_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proactive_bot_learning" ADD CONSTRAINT "proactive_bot_learning_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "proactive_bot_learning_owner_idx" ON "proactive_bot_learning" USING btree ("owner_user_id");--> statement-breakpoint
ALTER TABLE "proactive_runs" ADD CONSTRAINT "proactive_runs_skip_reason_check" CHECK (("proactive_runs"."outcome" = 'skipped' AND "proactive_runs"."skip_reason" IS NOT NULL AND "proactive_runs"."skip_reason" IN ('off_admin', 'off_person', 'paused', 'capped', 'unreachable', 'no_sources', 'busy', 'ignored')) OR ("proactive_runs"."outcome" <> 'skipped' AND "proactive_runs"."skip_reason" IS NULL));--> statement-breakpoint
ALTER TABLE "proactive_suggestions" ADD CONSTRAINT "proactive_suggestions_feedback_check" CHECK ("proactive_suggestions"."feedback" IS NULL OR "proactive_suggestions"."feedback" IN ('useful', 'not_useful'));--> statement-breakpoint
ALTER TABLE "proactive_suggestions" ADD CONSTRAINT "proactive_suggestions_feedback_reason_check" CHECK ("proactive_suggestions"."feedback_reason" IS NULL OR "proactive_suggestions"."feedback_reason" IN ('already_knew', 'not_my_job', 'too_small'));--> statement-breakpoint
ALTER TABLE "proactive_suggestions" ADD CONSTRAINT "proactive_suggestions_feedback_note_check" CHECK ("proactive_suggestions"."feedback_note" IS NULL OR char_length("proactive_suggestions"."feedback_note") <= 280);