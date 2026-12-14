ALTER TABLE "model_accounts" ADD COLUMN "quota_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "model_accounts" ADD COLUMN "quota_fetched_at" timestamp with time zone;