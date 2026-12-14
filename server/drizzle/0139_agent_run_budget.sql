ALTER TABLE "agent_budgets" ADD COLUMN "run_limit_micro_usd" bigint;--> statement-breakpoint
ALTER TABLE "agent_budgets" ADD COLUMN "run_limit_enabled" boolean DEFAULT false NOT NULL;