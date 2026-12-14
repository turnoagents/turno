CREATE TABLE "agent_list_preferences" (
	"user_id" text NOT NULL,
	"workspace" text NOT NULL,
	"sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"order" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_list_preferences_user_id_workspace_pk" PRIMARY KEY("user_id","workspace"),
	CONSTRAINT "agent_list_preferences_workspace_check" CHECK ("agent_list_preferences"."workspace" IN ('solo', 'company'))
);
--> statement-breakpoint
ALTER TABLE "agent_list_preferences" ADD CONSTRAINT "agent_list_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;