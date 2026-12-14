CREATE TABLE "waitlist_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"entry_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "profile" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "area" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "objectives" text[];--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "ai_tools" text[];--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "channel" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "utm_source" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "utm_medium" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "utm_campaign" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "utm_content" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "waitlist_tokens" ADD CONSTRAINT "waitlist_tokens_entry_id_waitlist_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."waitlist_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "waitlist_tokens_entry_idx" ON "waitlist_tokens" USING btree ("entry_id");