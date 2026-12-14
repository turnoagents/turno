CREATE TABLE "automation_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"automation_id" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"action_kind" text NOT NULL,
	"outcome" text NOT NULL,
	"summary" text NOT NULL,
	"tokens_used" integer DEFAULT 0 NOT NULL,
	"cost_micro_usd" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"project_id" text,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"trigger_type" text NOT NULL,
	"filter" jsonb NOT NULL,
	"actions" jsonb NOT NULL,
	"board_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_idempotency_idx" ON "automation_runs" USING btree ("automation_id","event_id","action_kind");--> statement-breakpoint
CREATE INDEX "automation_runs_auto_created_idx" ON "automation_runs" USING btree ("automation_id","created_at");--> statement-breakpoint
CREATE INDEX "automations_trigger_enabled_idx" ON "automations" USING btree ("trigger_type","enabled");--> statement-breakpoint
CREATE INDEX "automations_project_idx" ON "automations" USING btree ("project_id");