CREATE TABLE "computer_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"tool_call_id" text NOT NULL,
	"run_id" text NOT NULL,
	"tool" text NOT NULL,
	"status" text NOT NULL,
	"outcome_ciphertext" text,
	"owner" text NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "computer_steps" ADD CONSTRAINT "computer_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "computer_steps_key_idx" ON "computer_steps" USING btree ("user_id","bot_id","thread_id","tool_call_id");--> statement-breakpoint
CREATE INDEX "computer_steps_status_lease_idx" ON "computer_steps" USING btree ("status","lease_until");--> statement-breakpoint
CREATE INDEX "computer_steps_created_idx" ON "computer_steps" USING btree ("created_at");