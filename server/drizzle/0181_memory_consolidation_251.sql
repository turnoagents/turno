CREATE TABLE "memory_consolidation_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'completed' NOT NULL,
	"scanned_count" integer DEFAULT 0 NOT NULL,
	"merged_count" integer DEFAULT 0 NOT NULL,
	"superseded_count" integer DEFAULT 0 NOT NULL,
	"trimmed_count" integer DEFAULT 0 NOT NULL,
	"cost_units" integer DEFAULT 0 NOT NULL,
	"cost_ceiling" integer DEFAULT 100 NOT NULL,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "memory_merges" ADD COLUMN "source_memory_id" text;--> statement-breakpoint
ALTER TABLE "memory_merges" ADD COLUMN "kind" text DEFAULT 'merge' NOT NULL;--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN "superseded_by_id" text;--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN "superseded_reason" text;--> statement-breakpoint
ALTER TABLE "memory_consolidation_runs" ADD CONSTRAINT "memory_consolidation_runs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_consolidation_runs" ADD CONSTRAINT "memory_consolidation_runs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_consolidation_runs_owner_agent_idx" ON "memory_consolidation_runs" USING btree ("owner_user_id","agent_id","started_at");--> statement-breakpoint
ALTER TABLE "memory_merges" ADD CONSTRAINT "memory_merges_source_memory_id_personal_memories_id_fk" FOREIGN KEY ("source_memory_id") REFERENCES "public"."personal_memories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_memories" ADD CONSTRAINT "personal_memories_superseded_by_id_personal_memories_id_fk" FOREIGN KEY ("superseded_by_id") REFERENCES "public"."personal_memories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "personal_memories_owner_active_idx" ON "personal_memories" USING btree ("owner_user_id","enabled") WHERE "personal_memories"."deleted_at" IS NULL AND "personal_memories"."superseded_at" IS NULL;
