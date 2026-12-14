CREATE TABLE "sidebar_preferences" (
	"user_id" text NOT NULL,
	"workspace" text NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sidebar_preferences_user_id_workspace_pk" PRIMARY KEY("user_id","workspace"),
	CONSTRAINT "sidebar_preferences_workspace_check" CHECK ("sidebar_preferences"."workspace" IN ('solo', 'company'))
);
--> statement-breakpoint
ALTER TABLE "sidebar_preferences" ADD CONSTRAINT "sidebar_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;