ALTER TABLE "model_accounts" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "model_accounts" ADD COLUMN "appeal_url" text;