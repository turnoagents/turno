ALTER TABLE "subagent_runs" ADD COLUMN "lease_owner" text;--> statement-breakpoint
ALTER TABLE "subagent_runs" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "subagent_runs_status_lease_idx" ON "subagent_runs" USING btree ("status","lease_expires_at");