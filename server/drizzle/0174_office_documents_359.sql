CREATE TABLE "office_document_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"parent_id" text,
	"author_id" text NOT NULL,
	"author_name" text NOT NULL,
	"author_kind" text NOT NULL,
	"body" text NOT NULL,
	"mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"anchor" jsonb,
	"resolved" boolean DEFAULT false NOT NULL,
	"resolved_by" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "office_document_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" text NOT NULL,
	"scope_label" text NOT NULL,
	"role" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "office_document_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"version_number" integer NOT NULL,
	"actor_id" text NOT NULL,
	"actor_name" text NOT NULL,
	"actor_kind" text NOT NULL,
	"summary" text NOT NULL,
	"diff" jsonb NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "office_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"title" text NOT NULL,
	"file_name" text NOT NULL,
	"kind" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer DEFAULT 0 NOT NULL,
	"read_only" boolean DEFAULT false NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"snapshot" jsonb NOT NULL,
	"yjs_state_base64" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "office_sheet_locks" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"sheet_id" text NOT NULL,
	"holder_id" text NOT NULL,
	"holder_name" text NOT NULL,
	"holder_kind" text NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"requested_by" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "office_document_comments" ADD CONSTRAINT "office_document_comments_document_id_office_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."office_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_document_shares" ADD CONSTRAINT "office_document_shares_document_id_office_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."office_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_document_versions" ADD CONSTRAINT "office_document_versions_document_id_office_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."office_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_sheet_locks" ADD CONSTRAINT "office_sheet_locks_document_id_office_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."office_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "office_document_comments_doc_idx" ON "office_document_comments" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "office_document_shares_unique_idx" ON "office_document_shares" USING btree ("document_id","scope_type","scope_id");--> statement-breakpoint
CREATE INDEX "office_document_shares_scope_idx" ON "office_document_shares" USING btree ("scope_type","scope_id");--> statement-breakpoint
CREATE UNIQUE INDEX "office_document_versions_doc_ver_idx" ON "office_document_versions" USING btree ("document_id","version_number");--> statement-breakpoint
CREATE UNIQUE INDEX "office_documents_file_id_idx" ON "office_documents" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "office_documents_owner_idx" ON "office_documents" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "office_sheet_locks_doc_sheet_idx" ON "office_sheet_locks" USING btree ("document_id","sheet_id");