ALTER TABLE "user_profiles" ADD COLUMN "area" text;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "area_other" text;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "goals" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "goal_other" text;