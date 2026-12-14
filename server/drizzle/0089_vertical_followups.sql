CREATE TABLE "vertical_followups" (
	"id" text PRIMARY KEY NOT NULL,
	"vertical_id" text NOT NULL,
	"lead_id" text NOT NULL,
	"lead_name" text NOT NULL,
	"vehicle" text NOT NULL,
	"message" text NOT NULL,
	"status" text DEFAULT 'approved_for_send' NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"thread_id" text,
	"run_id" text,
	"tool_call_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vertical_followups" ADD CONSTRAINT "vertical_followups_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vertical_followups_lead_idx" ON "vertical_followups" USING btree ("vertical_id","lead_id","approved_at");