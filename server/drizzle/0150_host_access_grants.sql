CREATE TABLE "host_access_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"member_name" text NOT NULL,
	"bot_id" text NOT NULL,
	"bot_name" text NOT NULL,
	"display_name" text NOT NULL,
	"writable" boolean DEFAULT false NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" text,
	"ended_reason" text,
	CONSTRAINT "host_access_grants_ended_reason_check" CHECK ("host_access_grants"."ended_reason" is null or "host_access_grants"."ended_reason" in ('revoked', 'stopped', 'not_restored', 'member_removed', 'bot_deleted'))
);
--> statement-breakpoint
CREATE INDEX "host_access_grants_live_idx" ON "host_access_grants" USING btree ("granted_at") WHERE "host_access_grants"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "host_access_grants_owner_idx" ON "host_access_grants" USING btree ("owner_user_id","granted_at");--> statement-breakpoint
CREATE INDEX "host_access_grants_bot_idx" ON "host_access_grants" USING btree ("bot_id");