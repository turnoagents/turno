CREATE TABLE "secret_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text,
	"name" text NOT NULL,
	"title" text NOT NULL,
	"scope" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"tool_call_id" text,
	"continuation" jsonb,
	"secret_id" uuid,
	"file_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "secret_requests_status_check" CHECK ("secret_requests"."status" IN ('pending', 'saved', 'skipped', 'expired', 'superseded')),
	CONSTRAINT "secret_requests_scope_check" CHECK ("secret_requests"."scope" IN ('person', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"agent_id" text,
	"name" text NOT NULL,
	"title" text NOT NULL,
	"encrypted_value" text NOT NULL,
	"key_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "secrets_name_check" CHECK ("secrets"."name" ~ '^[A-Z][A-Z0-9_]{1,63}$')
);
--> statement-breakpoint
ALTER TABLE "secret_requests" ADD CONSTRAINT "secret_requests_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "secret_requests_owner_idx" ON "secret_requests" USING btree ("owner_user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "secret_requests_open_idx" ON "secret_requests" USING btree ("owner_user_id","bot_id","name") WHERE "secret_requests"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "secrets_live_idx" ON "secrets" USING btree ("owner_user_id",COALESCE("agent_id", ''),"name") WHERE "secrets"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "secrets_owner_idx" ON "secrets" USING btree ("owner_user_id");