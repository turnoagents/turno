CREATE TABLE "board_items" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"project_id" text,
	"title" text NOT NULL,
	"body_md" text DEFAULT '' NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" text NOT NULL,
	"assignee_agent_id" text,
	"priority" text DEFAULT 'media' NOT NULL,
	"position" integer NOT NULL,
	"task_id" text,
	"started_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "board_items_priority_check" CHECK ("board_items"."priority" IN ('alta', 'media', 'baixa')),
	CONSTRAINT "board_items_created_by_kind_check" CHECK ("board_items"."created_by_kind" IN ('person', 'agent')),
	CONSTRAINT "board_items_title_length_check" CHECK (char_length("board_items"."title") BETWEEN 1 AND 200),
	CONSTRAINT "board_items_body_length_check" CHECK (char_length("board_items"."body_md") <= 20000)
);
--> statement-breakpoint
ALTER TABLE "bot_tasks" DROP CONSTRAINT "bot_tasks_origin_check";--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_assignee_agent_id_agents_id_fk" FOREIGN KEY ("assignee_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_task_id_bot_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."bot_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_items_owner_position_idx" ON "board_items" USING btree ("owner_user_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "board_items_task_idx" ON "board_items" USING btree ("task_id");--> statement-breakpoint
ALTER TABLE "bot_tasks" ADD CONSTRAINT "bot_tasks_origin_check" CHECK ("bot_tasks"."origin" IN ('check_in', 'board'));