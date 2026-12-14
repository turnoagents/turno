CREATE TABLE "skill_usage_loads" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"thread_id" text,
	"run_id" text,
	"slug" text NOT NULL,
	"source" text NOT NULL,
	"estimated_tokens" integer DEFAULT 0 NOT NULL,
	"loaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_usage_loads_source_check" CHECK ("skill_usage_loads"."source" IN ('tool', 'shell', 'auto')),
	CONSTRAINT "skill_usage_loads_tokens_check" CHECK ("skill_usage_loads"."estimated_tokens" >= 0)
);
--> statement-breakpoint
ALTER TABLE "skill_usage_loads" ADD CONSTRAINT "skill_usage_loads_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skill_usage_loads_owner_loaded_idx" ON "skill_usage_loads" USING btree ("owner_user_id","loaded_at");--> statement-breakpoint
CREATE INDEX "skill_usage_loads_agent_loaded_idx" ON "skill_usage_loads" USING btree ("agent_id","loaded_at");--> statement-breakpoint
CREATE INDEX "skill_usage_loads_slug_loaded_idx" ON "skill_usage_loads" USING btree ("slug","loaded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_usage_loads_run_slug_idx" ON "skill_usage_loads" USING btree ("run_id","slug") WHERE "skill_usage_loads"."run_id" IS NOT NULL;