CREATE TABLE "model_account_strategies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_key" text NOT NULL,
	"owner_user_id" text,
	"provider" text NOT NULL,
	"strategy" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_account_strategies_strategy_check" CHECK ("model_account_strategies"."strategy" IN ('fill_first', 'round_robin', 'least_used'))
);
--> statement-breakpoint
ALTER TABLE "model_account_strategies" ADD CONSTRAINT "model_account_strategies_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "model_account_strategies_scope_provider_idx" ON "model_account_strategies" USING btree ("scope_key","provider");