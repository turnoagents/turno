CREATE TABLE "a2ui_action_dedup" (
	"person_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"send_id" text NOT NULL,
	"result_json" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "a2ui_action_dedup_person_thread_send_idx" ON "a2ui_action_dedup" USING btree ("person_id","thread_id","send_id");--> statement-breakpoint
CREATE INDEX "a2ui_action_dedup_expires_at_idx" ON "a2ui_action_dedup" USING btree ("expires_at");