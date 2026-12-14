ALTER TABLE "pages" DROP CONSTRAINT "pages_owner_scope_check";--> statement-breakpoint
ALTER TABLE "pages" DROP CONSTRAINT "pages_project_scope_consistency";--> statement-breakpoint
ALTER TABLE "page_versions" ADD COLUMN "source" text DEFAULT 'person' NOT NULL;--> statement-breakpoint
ALTER TABLE "page_versions" ADD COLUMN "actor_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "page_versions" ADD COLUMN "tokens_used" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "status" text DEFAULT 'saved' NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "channel_id" text;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "thread_id" text;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "automation_id" text;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_owner_scope_check" CHECK ("pages"."owner_scope" in ('project', 'business', 'draft'));--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_project_scope_consistency" CHECK (("pages"."owner_scope" = 'project' and "pages"."project_id" is not null) or ("pages"."owner_scope" in ('business', 'draft') and "pages"."project_id" is null));