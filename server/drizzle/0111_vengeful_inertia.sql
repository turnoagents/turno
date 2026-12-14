CREATE TABLE "agent_team_members" (
	"team_id" text NOT NULL,
	"bot_id" text NOT NULL,
	CONSTRAINT "agent_team_members_team_id_bot_id_pk" PRIMARY KEY("team_id","bot_id")
);
--> statement-breakpoint
CREATE TABLE "agent_teams" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"leader_bot_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "created_by_agent_id" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "delegation_key" text;--> statement-breakpoint
ALTER TABLE "agent_team_members" ADD CONSTRAINT "agent_team_members_team_id_agent_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."agent_teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_team_members" ADD CONSTRAINT "agent_team_members_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_teams" ADD CONSTRAINT "agent_teams_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_teams" ADD CONSTRAINT "agent_teams_leader_bot_id_agents_id_fk" FOREIGN KEY ("leader_bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_teams_owner_idx" ON "agent_teams" USING btree ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "routines_delegation_key_idx" ON "routines" USING btree ("owner_user_id","delegation_key");