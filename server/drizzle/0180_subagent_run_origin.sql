ALTER TABLE "subagent_runs" ADD COLUMN IF NOT EXISTS "run_origin" text;--> statement-breakpoint
ALTER TABLE "subagent_runs" ADD COLUMN IF NOT EXISTS "run_origin_channel" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "subagent_runs" ADD CONSTRAINT "subagent_runs_origin_check" CHECK ("subagent_runs"."run_origin" IS NULL OR "subagent_runs"."run_origin" IN ('owner', 'external'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
