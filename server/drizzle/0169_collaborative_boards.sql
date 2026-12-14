CREATE TABLE "board_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"node_id" text NOT NULL,
	"parent_id" text,
	"author_id" text NOT NULL,
	"author_kind" text DEFAULT 'person' NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"applied_version" integer,
	"error" text,
	"resolved_at" timestamp with time zone,
	"agent_triggered" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "board_comments_status_check" CHECK ("board_comments"."status" in ('open', 'applying', 'applied', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "board_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"version" integer NOT NULL,
	"document" jsonb NOT NULL,
	"author_kind" text NOT NULL,
	"author_id" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "board_versions_author_kind_check" CHECK ("board_versions"."author_kind" in ('person', 'agent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "boards" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"title" text NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" text NOT NULL,
	"last_edited_by_kind" text DEFAULT 'person' NOT NULL,
	"last_edited_by_id" text DEFAULT '' NOT NULL,
	"last_edited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "boards_created_by_kind_check" CHECK ("boards"."created_by_kind" in ('person', 'agent', 'system')),
	CONSTRAINT "boards_title_length_check" CHECK (char_length("boards"."title") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "board_comments" ADD CONSTRAINT "board_comments_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_comments" ADD CONSTRAINT "board_comments_parent_id_board_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."board_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_comments" ADD CONSTRAINT "board_comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_versions" ADD CONSTRAINT "board_versions_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boards" ADD CONSTRAINT "boards_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_comments_board_created_idx" ON "board_comments" USING btree ("board_id","created_at");--> statement-breakpoint
CREATE INDEX "board_comments_parent_idx" ON "board_comments" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "board_comments_node_open_idx" ON "board_comments" USING btree ("board_id","node_id") WHERE "resolved_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "board_versions_board_version_idx" ON "board_versions" USING btree ("board_id","version");--> statement-breakpoint
CREATE INDEX "board_versions_board_created_idx" ON "board_versions" USING btree ("board_id","created_at");--> statement-breakpoint
CREATE INDEX "boards_project_idx" ON "boards" USING btree ("project_id","archived_at");--> statement-breakpoint
CREATE INDEX "boards_updated_idx" ON "boards" USING btree ("updated_at");