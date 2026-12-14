CREATE SEQUENCE "board_items_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
ALTER TABLE "board_items" DROP CONSTRAINT "board_items_priority_check";--> statement-breakpoint
ALTER TABLE "board_items" ADD COLUMN "assignee_kind" text;--> statement-breakpoint
ALTER TABLE "board_items" ADD COLUMN "assignee_id" text;--> statement-breakpoint
ALTER TABLE "board_items" ADD COLUMN "status" text DEFAULT 'backlog' NOT NULL;--> statement-breakpoint
ALTER TABLE "board_items" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "board_items" ADD COLUMN "estimate" smallint;--> statement-breakpoint
ALTER TABLE "board_items" ADD COLUMN "labels" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "board_items" ADD COLUMN "seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "board_items" ADD COLUMN "shared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "board_items" SET "assignee_kind" = 'agent', "assignee_id" = "assignee_agent_id" WHERE "assignee_agent_id" IS NOT NULL;--> statement-breakpoint
UPDATE "board_items" SET "status" = 'done' WHERE "task_id" IS NOT NULL AND EXISTS (SELECT 1 FROM "bot_tasks" WHERE "bot_tasks"."id" = "board_items"."task_id" AND "bot_tasks"."resolved_at" IS NOT NULL);--> statement-breakpoint
UPDATE "board_items" SET "status" = 'in_progress' WHERE "task_id" IS NOT NULL AND "status" = 'backlog';--> statement-breakpoint
WITH numbered AS (SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS n FROM "board_items") UPDATE "board_items" SET "seq" = numbered.n FROM numbered WHERE "board_items"."id" = numbered."id";--> statement-breakpoint
WITH missing AS (
  SELECT t."id", t."owner_user_id", t."agent_id", t."title", coalesce(t."why", '') AS "why",
         t."resolved_at", t."created_at", c."project_id",
         row_number() OVER (ORDER BY t."created_at", t."id") AS n
  FROM "bot_tasks" t
  LEFT JOIN "channels" c ON c."id" = t."channel_id"
  WHERE t."origin" = 'check_in'
    AND NOT EXISTS (SELECT 1 FROM "board_items" b WHERE b."task_id" = t."id")
), maxseq AS (SELECT coalesce(max("seq"), 0) AS m FROM "board_items")
INSERT INTO "board_items" (
  "id", "owner_user_id", "project_id", "title", "body_md", "created_by_kind", "created_by_id",
  "assignee_agent_id", "assignee_kind", "assignee_id", "status", "priority", "position",
  "task_id", "started_at", "seq", "shared", "labels", "created_at", "updated_at"
)
SELECT gen_random_uuid()::text, m."owner_user_id", m."project_id", m."title", m."why",
       'agent', m."agent_id", m."agent_id", 'agent', m."agent_id",
       CASE WHEN m."resolved_at" IS NOT NULL THEN 'done' ELSE 'in_progress' END,
       'media', 1, m."id", m."created_at", mx.m + m.n, false, '{}'::text[], m."created_at", m."created_at"
FROM missing m CROSS JOIN maxseq mx;--> statement-breakpoint
SELECT setval('board_items_seq_seq', coalesce(max("seq"), 1), max("seq") IS NOT NULL) FROM "board_items";--> statement-breakpoint
ALTER TABLE "board_items" ALTER COLUMN "seq" SET DEFAULT nextval('board_items_seq_seq');--> statement-breakpoint
ALTER SEQUENCE "board_items_seq_seq" OWNED BY "board_items"."seq";--> statement-breakpoint
CREATE INDEX "board_items_status_position_idx" ON "board_items" USING btree ("status","position");--> statement-breakpoint
CREATE INDEX "board_items_assignee_idx" ON "board_items" USING btree ("assignee_kind","assignee_id");--> statement-breakpoint
CREATE INDEX "board_items_labels_idx" ON "board_items" USING gin ("labels");--> statement-breakpoint
CREATE UNIQUE INDEX "board_items_seq_idx" ON "board_items" USING btree ("seq");--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_status_check" CHECK ("board_items"."status" IN ('backlog', 'todo', 'in_progress', 'in_review', 'done'));--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_assignee_check" CHECK (("board_items"."assignee_kind" IS NULL AND "board_items"."assignee_id" IS NULL) OR ("board_items"."assignee_kind" IN ('agent', 'person') AND "board_items"."assignee_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_labels_check" CHECK (coalesce(array_length("board_items"."labels", 1), 0) <= 5);--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_estimate_check" CHECK ("board_items"."estimate" IS NULL OR "board_items"."estimate" BETWEEN 0 AND 999);--> statement-breakpoint
ALTER TABLE "board_items" ADD CONSTRAINT "board_items_priority_check" CHECK ("board_items"."priority" IN ('urgente', 'alta', 'media', 'baixa', 'nenhuma'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "board_items_follow_task"() RETURNS trigger AS $$
BEGIN
  IF NEW."resolved_at" IS DISTINCT FROM OLD."resolved_at" THEN
    UPDATE "board_items"
       SET "status" = CASE WHEN NEW."resolved_at" IS NOT NULL THEN 'done' ELSE 'in_review' END,
           "updated_at" = now()
     WHERE "task_id" = NEW."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "board_items_follow_task_trigger" AFTER UPDATE OF "resolved_at" ON "bot_tasks" FOR EACH ROW EXECUTE FUNCTION "board_items_follow_task"();
