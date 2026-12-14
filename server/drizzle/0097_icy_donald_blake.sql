CREATE TABLE "model_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_type" text NOT NULL,
	"owner_user_id" text,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"pool_entry_id" text NOT NULL,
	"priority" integer NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_accounts_owner_check" CHECK (("model_accounts"."owner_type" = 'person' AND "model_accounts"."owner_user_id" IS NOT NULL) OR ("model_accounts"."owner_type" = 'company' AND "model_accounts"."owner_user_id" IS NULL)),
	CONSTRAINT "model_accounts_kind_check" CHECK ("model_accounts"."kind" = 'api_key')
);
--> statement-breakpoint
ALTER TABLE "model_accounts" ADD CONSTRAINT "model_accounts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "model_accounts_person_idx" ON "model_accounts" USING btree ("owner_user_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "model_accounts_pool_person_idx" ON "model_accounts" USING btree ("owner_user_id","provider","pool_entry_id") WHERE "model_accounts"."owner_type" = 'person';--> statement-breakpoint
CREATE UNIQUE INDEX "model_accounts_pool_company_idx" ON "model_accounts" USING btree ("provider","pool_entry_id") WHERE "model_accounts"."owner_type" = 'company';