CREATE TABLE "beta_invites" (
	"email" text PRIMARY KEY NOT NULL,
	"invited_by" text NOT NULL,
	"note" text,
	"token_hash" text,
	"token_expires_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "beta_invites_token_idx" ON "beta_invites" USING btree ("token_hash");