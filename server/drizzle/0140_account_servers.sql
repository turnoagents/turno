CREATE TABLE "account_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"version" text,
	"token_hash" text NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "server_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text,
	"claim_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"server_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account_servers" ADD CONSTRAINT "account_servers_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_claims" ADD CONSTRAINT "server_claims_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_claims" ADD CONSTRAINT "server_claims_server_id_account_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."account_servers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_servers_owner_idx" ON "account_servers" USING btree ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_servers_owner_address_idx" ON "account_servers" USING btree ("owner_user_id","address");--> statement-breakpoint
CREATE UNIQUE INDEX "server_claims_hash_idx" ON "server_claims" USING btree ("claim_hash");--> statement-breakpoint
CREATE INDEX "server_claims_owner_idx" ON "server_claims" USING btree ("owner_user_id","created_at");