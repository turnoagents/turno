CREATE TABLE "delivery_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"owner_type" text NOT NULL,
	"agent_id" text,
	"transport" text NOT NULL,
	"mode" text NOT NULL,
	"external_id" text NOT NULL,
	"label" text NOT NULL,
	"credential_id" uuid,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pairing' NOT NULL,
	"last_error_code" text,
	"last_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "delivery_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"address" text NOT NULL,
	"address_alt" text,
	"display_name" text,
	"first_inbound_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"last_outbound_at" timestamp with time zone,
	"last_text_hash" text,
	"last_text_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"opted_out_at" timestamp with time zone,
	"opt_in_source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "delivery_bindings" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "delivery_bindings" ADD COLUMN "audience" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "delivery_challenges" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "delivery_inbox" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "delivery_inbox" ADD COLUMN "contact_id" text;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD COLUMN "contact_id" text;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD COLUMN "text_hash" text;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD COLUMN "error_code" text;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD COLUMN "payload" jsonb;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD COLUMN "guard_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_accounts" ADD CONSTRAINT "delivery_accounts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_accounts" ADD CONSTRAINT "delivery_accounts_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_accounts" ADD CONSTRAINT "delivery_accounts_credential_id_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_contacts" ADD CONSTRAINT "delivery_contacts_account_id_delivery_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."delivery_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_contacts" ADD CONSTRAINT "delivery_contacts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_account_external_idx" ON "delivery_accounts" USING btree ("transport","external_id");--> statement-breakpoint
CREATE INDEX "delivery_accounts_owner_idx" ON "delivery_accounts" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "delivery_accounts_status_idx" ON "delivery_accounts" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_contact_address_idx" ON "delivery_contacts" USING btree ("account_id","address");--> statement-breakpoint
CREATE INDEX "delivery_contacts_owner_idx" ON "delivery_contacts" USING btree ("owner_user_id","verified_at");--> statement-breakpoint
CREATE INDEX "delivery_contacts_inbound_idx" ON "delivery_contacts" USING btree ("account_id","last_inbound_at");--> statement-breakpoint
CREATE INDEX "delivery_contacts_optout_idx" ON "delivery_contacts" USING btree ("account_id","opted_out_at");--> statement-breakpoint
ALTER TABLE "delivery_bindings" ADD CONSTRAINT "delivery_bindings_account_id_delivery_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."delivery_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_challenges" ADD CONSTRAINT "delivery_challenges_account_id_delivery_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."delivery_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_inbox" ADD CONSTRAINT "delivery_inbox_account_id_delivery_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."delivery_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_inbox" ADD CONSTRAINT "delivery_inbox_contact_id_delivery_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."delivery_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD CONSTRAINT "delivery_outbox_account_id_delivery_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."delivery_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_outbox" ADD CONSTRAINT "delivery_outbox_contact_id_delivery_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."delivery_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_bindings_account_idx" ON "delivery_bindings" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "delivery_inbox_account_idx" ON "delivery_inbox" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "delivery_outbox_account_idx" ON "delivery_outbox" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "delivery_outbox_contact_idx" ON "delivery_outbox" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE INDEX "delivery_outbox_guard_idx" ON "delivery_outbox" USING btree ("account_id","contact_id","guard_checked_at");--> statement-breakpoint
CREATE INDEX "delivery_outbox_hash_idx" ON "delivery_outbox" USING btree ("account_id","text_hash","created_at");