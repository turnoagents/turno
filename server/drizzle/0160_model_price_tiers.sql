ALTER TABLE "model_prices" ADD COLUMN "tiers" jsonb DEFAULT '[]'::jsonb NOT NULL;
