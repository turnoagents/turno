CREATE TABLE IF NOT EXISTS "onboarding_profile" (
	"user_id" text PRIMARY KEY NOT NULL,
	"segment" text,
	"usage" text,
	"wants_business" boolean DEFAULT false NOT NULL,
	"central_synced_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_profile_usage_check" CHECK ("onboarding_profile"."usage" IS NULL OR "onboarding_profile"."usage" IN ('solo', 'team'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "onboarding_profile" ADD CONSTRAINT "onboarding_profile_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
