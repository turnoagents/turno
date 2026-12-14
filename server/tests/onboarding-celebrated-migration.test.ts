import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();

/**
 * The 0148 backfill against the OLD users table.
 *
 * The migration both adds the celebration column and marks every user who had already finished
 * onboarding as celebrated, so the one-time #504 pop-up does not greet somebody who has been using
 * the product for months. The migration test database has already run the migration, so this file
 * builds the old table in a scratch schema and runs the real SQL from `drizzle/`.
 */
describe.skipIf(!configured)(
  "the 0148 onboarding celebration migration",
  () => {
    const database = createDatabase(testDatabaseUrl(), TEST_POOL);
    const schema = `onboarding_migration_${randomUUID().replaceAll("-", "")}`;

    afterAll(async () => {
      await database
        .execute(sql.raw(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`))
        .catch(() => undefined);
      await database.$client.close();
    });

    test("marks a completed account and leaves an unfinished one null", async () => {
      const path = join(
        import.meta.dir,
        "../drizzle/0148_onboarding_celebrated.sql",
      );
      const statements = (await readFile(path, "utf8"))
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .filter(Boolean);

      const oldUser = `old-${randomUUID()}`;
      const newUser = `new-${randomUUID()}`;

      await database.transaction(async (transaction) => {
        const run = (statement: string) =>
          transaction.execute(sql.raw(statement));
        await run(`CREATE SCHEMA "${schema}"`);
        await run(`SET LOCAL search_path TO "${schema}"`);
        await run(
          `CREATE TABLE users (
          id text PRIMARY KEY,
          onboarding_completed_at timestamptz
        )`,
        );
        await run(
          `INSERT INTO users (id, onboarding_completed_at) VALUES
          ('${oldUser}', now() - interval '30 days'),
          ('${newUser}', NULL)`,
        );

        for (const statement of statements) await run(statement);

        const rows = (await transaction.execute(
          sql.raw(`SELECT id, onboarding_celebrated_at FROM users ORDER BY id`),
        )) as unknown as Array<{
          id: string;
          onboarding_celebrated_at: Date | string | null;
        }>;
        const byId = new Map(rows.map((row) => [row.id, row]));

        expect(byId.get(oldUser)?.onboarding_celebrated_at).not.toBeNull();
        expect(byId.get(newUser)?.onboarding_celebrated_at).toBeNull();
      });
    });
  },
);
