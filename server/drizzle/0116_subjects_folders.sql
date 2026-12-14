CREATE TABLE "agent_folder_member" (
	"owner_user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"folder_id" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_folder_member_owner_user_id_agent_id_pk" PRIMARY KEY("owner_user_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "agent_folder" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_folder_member" ADD CONSTRAINT "agent_folder_member_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_folder_member" ADD CONSTRAINT "agent_folder_member_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_folder_member" ADD CONSTRAINT "agent_folder_member_folder_id_agent_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."agent_folder"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_folder" ADD CONSTRAINT "agent_folder_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_folder_member_folder_idx" ON "agent_folder_member" USING btree ("folder_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_folder_owner_name_key" ON "agent_folder" USING btree ("owner_user_id",lower("name"));--> statement-breakpoint
CREATE INDEX "agent_folder_owner_position_idx" ON "agent_folder" USING btree ("owner_user_id","position");