CREATE TABLE "subagent_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"parent_thread_id" text NOT NULL,
	"parent_run_id" text,
	"thread_id" text NOT NULL,
	"workspace_dir" text,
	"task" text NOT NULL,
	"answer_wanted" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"interrupt_reason" text,
	"error" text,
	"last_step" text,
	"steps" integer DEFAULT 0 NOT NULL,
	"resume_count" integer DEFAULT 0 NOT NULL,
	"max_resumes" integer DEFAULT 2 NOT NULL,
	"auto_resume" boolean DEFAULT true NOT NULL,
	"partial_output" text,
	"final_answer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "subagent_runs_status_check" CHECK ("subagent_runs"."status" IN ('running', 'interrupted', 'completed', 'failed', 'handed_back')),
	CONSTRAINT "subagent_runs_interrupt_reason_check" CHECK ("subagent_runs"."interrupt_reason" IS NULL OR "subagent_runs"."interrupt_reason" IN ('restart', 'crash', 'rate_limit', 'inactivity', 'error'))
);
--> statement-breakpoint
ALTER TABLE "subagent_runs" ADD CONSTRAINT "subagent_runs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subagent_runs" ADD CONSTRAINT "subagent_runs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subagent_runs_owner_parent_idx" ON "subagent_runs" USING btree ("owner_user_id","parent_thread_id","created_at");--> statement-breakpoint
CREATE INDEX "subagent_runs_status_resume_idx" ON "subagent_runs" USING btree ("status","auto_resume");