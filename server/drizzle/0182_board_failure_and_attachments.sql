CREATE TABLE "board_item_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" text NOT NULL,
	"uploaded_by" text NOT NULL,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"bytes" "bytea",
	"storage" text DEFAULT 'postgres' NOT NULL,
	"storage_key" text,
	"sha256" text,
	"kind" text DEFAULT 'other' NOT NULL,
	"attached_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "board_item_events" ADD COLUMN "failure_reason" text;--> statement-breakpoint
ALTER TABLE "board_item_attachments" ADD CONSTRAINT "board_item_attachments_item_id_board_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."board_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_item_attachments" ADD CONSTRAINT "board_item_attachments_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_item_attachments_item_created_idx" ON "board_item_attachments" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "board_item_attachments_uploader_staged_idx" ON "board_item_attachments" USING btree ("uploaded_by","attached_at");--> statement-breakpoint
ALTER TABLE "board_item_events" ADD CONSTRAINT "board_item_events_failure_reason_check" CHECK ("board_item_events"."failure_reason" IS NULL OR "board_item_events"."failure_reason" IN ('model_outside_plan', 'quota_exceeded', 'computer_offline', 'timeout', 'unknown'));--> statement-breakpoint
CREATE TRIGGER board_item_attachments_queue_object_deletion
AFTER DELETE ON board_item_attachments
FOR EACH ROW EXECUTE FUNCTION queue_attachment_object_deletion();
