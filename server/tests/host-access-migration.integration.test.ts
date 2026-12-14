import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const migration = new URL(
  "../drizzle/0150_host_access_grants.sql",
  import.meta.url,
);

db("host access migration", () => {
  const database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
  const schema = `host_access_551_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

  async function apply() {
    const text = await readFile(migration, "utf8");
    await database.transaction(async (tx) => {
      await tx.execute(sql.raw(`set local search_path to "${schema}"`));
      for (const statement of text.split("--> statement-breakpoint")) {
        const trimmed = statement.trim();
        if (trimmed) await tx.execute(sql.raw(trimmed));
      }
    });
  }

  afterAll(async () => {
    await database.execute(
      sql.raw(`drop schema if exists "${schema}" cascade`),
    );
    await database.$client.close();
  });

  test("the up and down are the same DDL: create, drop, create again", async () => {
    await database.execute(sql.raw(`create schema "${schema}"`));
    await apply();
    const [first] = await database.execute<{ count: number }>(
      sql.raw(
        `select count(*)::int as count from information_schema.columns where table_schema = '${schema}' and table_name = 'host_access_grants'`,
      ),
    );
    expect(first?.count).toBeGreaterThan(0);

    await database.execute(
      sql.raw(`drop table "${schema}".host_access_grants`),
    );
    await apply();
    const [second] = await database.execute<{ count: number }>(
      sql.raw(
        `select count(*)::int as count from information_schema.columns where table_schema = '${schema}' and table_name = 'host_access_grants'`,
      ),
    );
    expect(second?.count).toBeGreaterThan(0);

    const text = await readFile(migration, "utf8");
    expect(text).not.toMatch(/\b(root|path|content)\b/i);
  });
});
