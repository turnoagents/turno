CREATE TABLE "board_item_events" (
	"id" text PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"kind" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"body_md" text,
	"from_status" text,
	"to_status" text,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "board_item_events_kind_check" CHECK ("board_item_events"."kind" IN ('created', 'moved', 'agent_started', 'agent_comment', 'moved_to_review', 'approved', 'changes_requested', 'person_comment')),
	CONSTRAINT "board_item_events_actor_kind_check" CHECK ("board_item_events"."actor_kind" IN ('person', 'agent', 'system'))
);
--> statement-breakpoint
ALTER TABLE "board_item_events" ADD CONSTRAINT "board_item_events_item_id_board_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."board_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_item_events_item_created_idx" ON "board_item_events" USING btree ("item_id","created_at","id");--> statement-breakpoint
CREATE INDEX "board_item_events_item_kind_idx" ON "board_item_events" USING btree ("item_id","kind");