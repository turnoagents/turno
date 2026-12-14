CREATE TABLE "server_ssh_host_keys" (
	"owner_user_id" text NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"known_host_line" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_ssh_host_keys_owner_user_id_host_port_pk" PRIMARY KEY("owner_user_id","host","port")
);
--> statement-breakpoint
ALTER TABLE "server_claims" ADD COLUMN "progress_step" text;--> statement-breakpoint
ALTER TABLE "server_claims" ADD COLUMN "progress_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_claims" ADD COLUMN "failed_code" text;--> statement-breakpoint
ALTER TABLE "server_claims" ADD COLUMN "failed_message" text;--> statement-breakpoint
ALTER TABLE "server_claims" ADD COLUMN "failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_ssh_host_keys" ADD CONSTRAINT "server_ssh_host_keys_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;