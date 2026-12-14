-- #627: aprovações por modo (Auto / Manual), Desfazer persistente e cache do revisor.
--
-- `mode` is the setting the gate reads from now on. `enabled` and `auto_review` stay only as the
-- mirrors an older client reads and as what this migration starts from: `enabled: true` is the
-- person who asked to review every change, so it becomes `manual`; everyone else becomes `auto`.
--
-- `host_commands` used to be ask/allow/never. Following the mode is the new choice: `never` stays
-- `never`, and both `ask` and `allow` become `follow`. The admin's cap (`host_commands_cap`) is not
-- touched and still narrows whatever the member chose.
CREATE TABLE "approval_reviewer_checks" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"tool_ref" text NOT NULL,
	"effect" text NOT NULL,
	"scope" text NOT NULL,
	"kind" text,
	"signature" text NOT NULL,
	"label" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_reviewer_checks_kind_check" CHECK ("approval_reviewer_checks"."kind" IS NULL OR "approval_reviewer_checks"."kind" IN ('deleting', 'sending', 'sharing', 'publishing', 'payments', 'credentials', 'security_settings'))
);
--> statement-breakpoint
CREATE TABLE "approval_undos" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text,
	"label" text NOT NULL,
	"files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'available' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_undos_state_check" CHECK ("approval_undos"."state" IN ('available', 'restoring', 'restored', 'gone'))
);
--> statement-breakpoint
ALTER TABLE "approval_preferences" DROP CONSTRAINT "approval_preferences_host_commands_check";--> statement-breakpoint
ALTER TABLE "approval_preferences" ALTER COLUMN "host_commands" SET DEFAULT 'follow';--> statement-breakpoint
ALTER TABLE "approval_preferences" ADD COLUMN "mode" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
UPDATE "approval_preferences"
SET "mode" = CASE WHEN "enabled" THEN 'manual' ELSE 'auto' END;--> statement-breakpoint
UPDATE "approval_preferences"
SET "enabled" = ("mode" = 'manual'),
    "auto_review" = ("mode" = 'auto');--> statement-breakpoint
UPDATE "approval_preferences"
SET "host_commands" = CASE
  WHEN "host_commands" = 'never' THEN 'never'
  ELSE 'follow'
END;--> statement-breakpoint
ALTER TABLE "approval_reviewer_checks" ADD CONSTRAINT "approval_reviewer_checks_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_undos" ADD CONSTRAINT "approval_undos_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_reviewer_checks_thread_signature_idx" ON "approval_reviewer_checks" USING btree ("owner_user_id","thread_id","signature");--> statement-breakpoint
CREATE INDEX "approval_reviewer_checks_owner_idx" ON "approval_reviewer_checks" USING btree ("owner_user_id","last_used_at");--> statement-breakpoint
CREATE INDEX "approval_undos_owner_idx" ON "approval_undos" USING btree ("owner_user_id","created_at");--> statement-breakpoint
ALTER TABLE "approval_preferences" ADD CONSTRAINT "approval_preferences_mode_check" CHECK ("approval_preferences"."mode" IN ('auto', 'manual'));--> statement-breakpoint
ALTER TABLE "approval_preferences" ADD CONSTRAINT "approval_preferences_host_commands_check" CHECK ("approval_preferences"."host_commands" IN ('follow', 'never'));
