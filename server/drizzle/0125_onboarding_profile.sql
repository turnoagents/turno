CREATE TABLE "user_profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"mode" text DEFAULT 'solo' NOT NULL,
	"focus" text[] DEFAULT '{}' NOT NULL,
	"photo" text,
	"avatar" text,
	"origins" text[] DEFAULT '{}' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_profiles_mode_check" CHECK ("user_profiles"."mode" IN ('solo', 'company'))
);
--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
INSERT INTO "user_profiles" ("user_id", "mode") SELECT "id", 'solo' FROM "users" ON CONFLICT ("user_id") DO NOTHING;
