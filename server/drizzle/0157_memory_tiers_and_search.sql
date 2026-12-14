ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "essential" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "tsv" tsvector GENERATED ALWAYS AS (
  to_tsvector('portuguese'::regconfig, openbot_unaccent("content")) ||
  to_tsvector('english'::regconfig, openbot_unaccent("content"))
) STORED;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personal_memories_tsv_idx" ON "personal_memories" USING gin ("tsv");
