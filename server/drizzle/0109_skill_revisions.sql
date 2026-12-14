CREATE TABLE "skill_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"version" text NOT NULL,
	"previous_version" text,
	"previous_title" text,
	"previous_summary" text,
	"previous_instructions" text,
	"revised_by" text NOT NULL,
	"thread_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "skill_revisions" ADD CONSTRAINT "skill_revisions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_revisions_version_key" ON "skill_revisions" USING btree ("slug","version");--> statement-breakpoint
CREATE INDEX "skill_revisions_owner_idx" ON "skill_revisions" USING btree ("owner_user_id","created_at");