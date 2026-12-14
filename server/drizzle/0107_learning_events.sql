CREATE TABLE "agent_hermes_memory_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"bot_id" text NOT NULL,
	"file" text NOT NULL,
	"position" integer NOT NULL,
	"hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"seq" bigserial NOT NULL,
	"thread_id" text NOT NULL,
	"run_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"after_message_id" text,
	"type" text NOT NULL,
	"version" integer NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_hermes_run_snapshot" ADD COLUMN "memories" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_hermes_memory_entry_position_idx" ON "agent_hermes_memory_entry" USING btree ("bot_id","file","position");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_events_dedupe_idx" ON "learning_events" USING btree ("bot_id","type","dedupe_key");--> statement-breakpoint
CREATE INDEX "learning_events_thread_seq_idx" ON "learning_events" USING btree ("thread_id","seq");