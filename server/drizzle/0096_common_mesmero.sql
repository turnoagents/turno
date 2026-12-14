ALTER TABLE "agent_budgets" ADD COLUMN "limit_currency" text DEFAULT 'usd' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_budgets" ADD COLUMN "limit_original_micro" bigint;--> statement-breakpoint
ALTER TABLE "agent_budgets" ADD COLUMN "limit_fx_e4" integer;--> statement-breakpoint
ALTER TABLE "model_calls" ADD COLUMN "fx_day" text;--> statement-breakpoint
ALTER TABLE "model_cost_daily" ADD COLUMN "fx_day" text;