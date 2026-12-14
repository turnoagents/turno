CREATE TABLE "file_deletions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"storage_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "attachments" ALTER COLUMN "bytes" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "storage" text DEFAULT 'postgres' NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "storage_key" text;--> statement-breakpoint
CREATE INDEX "file_deletions_pending_idx" ON "file_deletions" USING btree ("created_at") WHERE "file_deletions"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_storage_key_idx" ON "attachments" USING btree ("storage_key") WHERE "attachments"."storage_key" is not null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_one_home" CHECK (("attachments"."storage" = 'postgres' and "attachments"."bytes" is not null and "attachments"."storage_key" is null) or ("attachments"."storage" = 's3' and "attachments"."bytes" is null and "attachments"."storage_key" is not null));--> statement-breakpoint
CREATE OR REPLACE FUNCTION queue_attachment_object_deletion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.storage_key IS NOT NULL THEN
    INSERT INTO file_deletions (storage_key) VALUES (OLD.storage_key);
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS attachments_queue_object_deletion ON attachments;--> statement-breakpoint
CREATE TRIGGER attachments_queue_object_deletion
AFTER DELETE ON attachments
FOR EACH ROW EXECUTE FUNCTION queue_attachment_object_deletion();
