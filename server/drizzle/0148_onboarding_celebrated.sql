ALTER TABLE "users" ADD COLUMN "onboarding_celebrated_at" timestamp with time zone;--> statement-breakpoint
UPDATE "users" SET "onboarding_celebrated_at" = now() WHERE "onboarding_celebrated_at" IS NULL AND "onboarding_completed_at" IS NOT NULL;
