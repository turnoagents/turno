CREATE TABLE "agent_hermes_profile_lease" (
	"bot_id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"renewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"waiting_for_approval" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_hermes_run_snapshot" (
	"run_id" text PRIMARY KEY NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"message_id" text,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_hermes_run_snapshot_bot_idx" ON "agent_hermes_run_snapshot" USING btree ("bot_id","taken_at");