CREATE TABLE "agent_model_settings" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"model" jsonb,
	"fallback" jsonb,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_model_settings" ADD CONSTRAINT "agent_model_settings_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;