CREATE TYPE "public"."learning_signal_kind" AS ENUM('approve', 'deny', 'correct', 'undo', 'edit');--> statement-breakpoint
CREATE TABLE "learning_signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"run_id" text NOT NULL,
	"kind" "learning_signal_kind" NOT NULL,
	"subject" text NOT NULL,
	"ok" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_signals_subject_shape" CHECK ((
  "subject" ~ '^tool:[a-z0-9][a-z0-9_.-]{0,79}$'
  or "subject" ~ '^skill:[a-z0-9][a-z0-9-]{0,63}@[0-9a-f]{64}$'
  or "subject" ~ '^routine:[A-Za-z0-9_-]{1,64}$'
))
);
--> statement-breakpoint
ALTER TABLE "learning_signals" ADD CONSTRAINT "learning_signals_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "learning_signals_bot_time_idx" ON "learning_signals" USING btree ("bot_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "learning_signals_created_idx" ON "learning_signals" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "learning_signals_thread_idx" ON "learning_signals" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "learning_signals_owner_time_idx" ON "learning_signals" USING btree ("owner_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "learning_signals_unique_idx" ON "learning_signals" USING btree ("run_id","kind","subject");