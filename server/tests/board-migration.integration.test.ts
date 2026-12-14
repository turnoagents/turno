import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();

/**
 * The 0123 migration against a schema holding the OLD tables.
 *
 * A migration is the one thing a normal integration test cannot reach: the test database has
 * already run it, so every row is written in the new shape. This file builds the legacy
 * `board_items`/`bot_tasks` in a scratch schema and runs the real SQL from `drizzle/`, in order,
 * then reads what a deployment would read after updating.
 */
describe.skipIf(!configured)("the board's 0123 migration", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const schema = `board_migration_${randomUUID().replaceAll("-", "")}`;

  afterAll(async () => {
    await database
      .execute(sql.raw(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`))
      .catch(() => undefined);
    await database.$client.close();
  });

  test("keeps the old Backlog, maps started tasks and gives check-in tasks a card", async () => {
    const path = join(import.meta.dir, "../drizzle/0123_melodic_mimic.sql");
    const statements = (await readFile(path, "utf8"))
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter(Boolean);

    const bot = `bot-${randomUUID()}`;
    const owner = `owner-${randomUUID()}`;
    const channel = `channel-${randomUUID()}`;
    const doneTask = `task-done-${randomUUID()}`;
    const workingTask = `task-working-${randomUUID()}`;
    const checkInTask = `task-checkin-${randomUUID()}`;
    const legacyBacklog = `legacy-${randomUUID()}`;
    const legacyDone = `legacy-done-${randomUUID()}`;
    const legacyWorking = `legacy-working-${randomUUID()}`;

    await database.execute(sql.raw(`CREATE SCHEMA "${schema}"`));
    await database.transaction(async (transaction) => {
      const run = (statement: string) =>
        transaction.execute(sql.raw(statement));
      await run(`SET LOCAL search_path TO "${schema}"`);
      await run(`CREATE TABLE users (id text PRIMARY KEY)`);
      await run(`CREATE TABLE agents (id text PRIMARY KEY)`);
      await run(`CREATE TABLE projects (id text PRIMARY KEY)`);
      await run(`CREATE TABLE channels (id text PRIMARY KEY, project_id text)`);
      await run(
        `CREATE TABLE bot_tasks (
          id text PRIMARY KEY,
          owner_user_id text NOT NULL,
          agent_id text NOT NULL,
          channel_id text NOT NULL,
          title text NOT NULL,
          why text,
          resolved_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          origin text NOT NULL
        )`,
      );
      await run(
        `CREATE TABLE board_items (
          id text PRIMARY KEY,
          owner_user_id text NOT NULL,
          project_id text,
          title text NOT NULL,
          body_md text NOT NULL DEFAULT '',
          created_by_kind text NOT NULL,
          created_by_id text NOT NULL,
          assignee_agent_id text,
          priority text NOT NULL DEFAULT 'media',
          position integer NOT NULL,
          task_id text,
          started_at timestamptz,
          archived_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT board_items_priority_check
            CHECK (priority IN ('alta','media','baixa'))
        )`,
      );
      await run(`INSERT INTO users (id) VALUES ('${owner}')`);
      await run(`INSERT INTO agents (id) VALUES ('${bot}')`);
      await run(
        `INSERT INTO channels (id, project_id) VALUES ('${channel}', NULL)`,
      );
      await run(
        `INSERT INTO bot_tasks (id, owner_user_id, agent_id, channel_id, title, resolved_at, created_at, origin)
         VALUES
         ('${doneTask}', '${owner}', '${bot}', '${channel}', 'Feita', now(), now() - interval '2 days', 'board'),
         ('${workingTask}', '${owner}', '${bot}', '${channel}', 'Andando', NULL, now() - interval '1 day', 'board'),
         ('${checkInTask}', '${owner}', '${bot}', '${channel}', 'Do check-in', NULL, now() - interval '3 hours', 'check_in')`,
      );
      await run(
        `INSERT INTO board_items (id, owner_user_id, title, body_md, created_by_kind, created_by_id, assignee_agent_id, priority, position, task_id, started_at, created_at)
         VALUES
         ('${legacyBacklog}', '${owner}', 'Antigo', 'Corpo antigo', 'person', '${owner}', '${bot}', 'alta', 1, NULL, NULL, now() - interval '4 days'),
         ('${legacyDone}', '${owner}', 'Feita', '', 'person', '${owner}', '${bot}', 'media', 1, '${doneTask}', now() - interval '2 days', now() - interval '2 days'),
         ('${legacyWorking}', '${owner}', 'Andando', '', 'person', '${owner}', '${bot}', 'baixa', 2, '${workingTask}', now() - interval '1 day', now() - interval '1 day')`,
      );

      for (const statement of statements) await run(statement);

      const cards = await transaction.execute<{
        id: string;
        title: string;
        body_md: string;
        priority: string;
        status: string;
        assignee_kind: string | null;
        assignee_id: string | null;
        seq: number;
        shared: boolean;
        created_by_kind: string;
        task_id: string | null;
      }>(
        sql.raw(
          `SELECT "id", "title", "body_md", "priority", "status", "assignee_kind", "assignee_id", "seq", "shared", "created_by_kind", "task_id" FROM "board_items"`,
        ),
      );
      const rows = cards as unknown as Array<{
        id: string;
        title: string;
        body_md: string;
        priority: string;
        status: string;
        assignee_kind: string | null;
        assignee_id: string | null;
        seq: number;
        shared: boolean;
        created_by_kind: string;
        task_id: string | null;
      }>;
      const byId = new Map(rows.map((row) => [row.id, row]));

      expect(byId.get(legacyBacklog)).toMatchObject({
        title: "Antigo",
        body_md: "Corpo antigo",
        priority: "alta",
        status: "backlog",
        assignee_kind: "agent",
        assignee_id: bot,
      });
      expect(byId.get(legacyDone)?.status).toBe("done");
      expect(byId.get(legacyWorking)?.status).toBe("in_progress");
      expect(rows.map((row) => row.seq).sort((a, b) => a - b)).toEqual(
        rows.map((row) => row.seq).sort((a, b) => a - b),
      );
      expect(new Set(rows.map((row) => row.seq)).size).toBe(rows.length);
      expect(rows.every((row) => row.seq > 0)).toBe(true);
      // A card that existed before sharing, and the check-in backfill, are private to the owner.
      expect(rows.every((row) => row.shared === false)).toBe(true);

      const checkIn = rows.find((row) => row.task_id === checkInTask);
      expect(checkIn).toMatchObject({
        title: "Do check-in",
        status: "in_progress",
        created_by_kind: "agent",
        assignee_kind: "agent",
        assignee_id: bot,
      });

      // The sequence starts after the highest backfilled code and leaves `shared` at its default.
      const newCard = `new-${randomUUID()}`;
      const [inserted] = (await transaction.execute(
        sql.raw(
          `INSERT INTO "board_items" ("id", "owner_user_id", "title", "body_md", "created_by_kind", "created_by_id", "priority", "position")
           VALUES ('${newCard}', '${owner}', 'Nova', '', 'person', '${owner}', 'media', 1)
           RETURNING "seq", "shared"`,
        ),
      )) as unknown as Array<{ seq: number; shared: boolean }>;
      expect(inserted?.shared).toBe(false);
      expect(inserted?.seq).toBe(Math.max(...rows.map((row) => row.seq)) + 1);

      // The trigger follows a reopen after the migration.
      await run(
        `UPDATE bot_tasks SET resolved_at = NULL WHERE id = '${doneTask}'`,
      );
      const [reopened] = (await transaction.execute(
        sql.raw(
          `SELECT "status" FROM "board_items" WHERE "task_id" = '${doneTask}'`,
        ),
      )) as unknown as Array<{ status: string }>;
      expect(reopened?.status).toBe("in_review");
    });
  });
});
