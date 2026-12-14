ALTER TABLE "channels" ADD COLUMN "goal_status" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "goal_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "goal_completed_by" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "every_n_weeks" integer;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "anchor_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_goal_completed_by_users_id_fk" FOREIGN KEY ("goal_completed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_goal_status_check" CHECK ("channels"."goal_status" in ('open', 'done'));