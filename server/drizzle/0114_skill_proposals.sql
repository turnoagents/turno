ALTER TABLE "skills" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
CREATE INDEX "skills_owner_status_idx" ON "skills" USING btree ("owner_user_id","status");