CREATE TABLE "library_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library_placements" (
	"owner_user_id" text NOT NULL,
	"sha256" text NOT NULL,
	"folder_id" uuid NOT NULL,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_placements_owner_user_id_sha256_pk" PRIMARY KEY("owner_user_id","sha256")
);
--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "sha256" text;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "library_folders" ADD CONSTRAINT "library_folders_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_folders" ADD CONSTRAINT "library_folders_parent_id_library_folders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."library_folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_placements" ADD CONSTRAINT "library_placements_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_placements" ADD CONSTRAINT "library_placements_folder_id_library_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."library_folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "library_folders_owner_parent_idx" ON "library_folders" USING btree ("owner_user_id","parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "library_folders_root_name_idx" ON "library_folders" USING btree ("owner_user_id",lower("name")) WHERE "library_folders"."parent_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "library_folders_child_name_idx" ON "library_folders" USING btree ("owner_user_id","parent_id",lower("name")) WHERE "library_folders"."parent_id" is not null;--> statement-breakpoint
CREATE INDEX "library_placements_folder_idx" ON "library_placements" USING btree ("owner_user_id","folder_id");--> statement-breakpoint
CREATE INDEX "attachments_sha256_idx" ON "attachments" USING btree ("sha256") WHERE "attachments"."attached_at" is not null;--> statement-breakpoint
CREATE INDEX "attachments_library_recent_idx" ON "attachments" USING btree ("attached_at","id") WHERE "attachments"."attached_at" is not null and "attachments"."sha256" is not null;