CREATE TABLE "computer_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"token_hash" text NOT NULL,
	"confirmed_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "computer_devices" ADD CONSTRAINT "computer_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "computer_devices_user_idx" ON "computer_devices" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_devices_token_idx" ON "computer_devices" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_devices_user_label_idx" ON "computer_devices" USING btree ("user_id","name") WHERE "computer_devices"."revoked_at" is null;