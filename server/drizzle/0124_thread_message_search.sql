CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
/*
 * The immutable wrapper the generated tsv columns and their indexes need. Migration 0102 created it
 * for knowledge; this repeats it so a database restored or built from a different journal still has
 * the function before these generated columns are evaluated.
 */
CREATE OR REPLACE FUNCTION openbot_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
STRICT
AS $$ SELECT public.unaccent('public.unaccent', $1) $$;--> statement-breakpoint
CREATE TABLE "thread_message_search" (
	"thread_id" text NOT NULL,
	"message_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('portuguese'::regconfig, openbot_unaccent("text"))) STORED,
	CONSTRAINT "thread_message_search_thread_id_message_id_pk" PRIMARY KEY("thread_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "group_messages" ADD COLUMN "tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('portuguese'::regconfig, openbot_unaccent("text"))) STORED;--> statement-breakpoint
CREATE INDEX "thread_message_search_thread_idx" ON "thread_message_search" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "thread_message_search_tsv_idx" ON "thread_message_search" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "group_messages_tsv_idx" ON "group_messages" USING gin ("tsv");