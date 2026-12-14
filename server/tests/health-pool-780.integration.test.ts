import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { runMigrations } from "../scripts/migrate";
import { checkDatabaseHealth, createApp } from "../src/app";
import { loadConfig } from "../src/config";
import {
  createDatabase,
  DEFAULT_DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
  DEFAULT_DB_LOCK_TIMEOUT_MS,
  DEFAULT_DB_STATEMENT_TIMEOUT_MS,
  dbSessionTimeouts,
} from "../src/db/client";
import { testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const url = testDatabaseUrl();
const opened: Array<{ $client: { close: () => Promise<void> } }> = [];

function openDb(
  options: Parameters<typeof createDatabase>[1],
): ReturnType<typeof createDatabase> {
  const db = createDatabase(url, options);
  opened.push(db);
  return db;
}

afterAll(async () => {
  await Promise.all(opened.map((db) => db.$client.close().catch(() => {})));
});

function appWithDatabase(database: ReturnType<typeof createDatabase>) {
  // Positional argument 25 (`attachmentDatabase`) matches `server/src/index.ts`.
  const args = new Array<unknown>(26).fill(undefined);
  args[0] = loadConfig(testEnvironment());
  args[25] = database;
  return createApp(...(args as Parameters<typeof createApp>));
}

describe("database session timeouts config (#780)", () => {
  test("uses 60s statement / 10s lock / 60s idle-in-transaction defaults and honors env overrides", () => {
    expect(dbSessionTimeouts({})).toEqual({
      statementTimeoutMs: DEFAULT_DB_STATEMENT_TIMEOUT_MS,
      lockTimeoutMs: DEFAULT_DB_LOCK_TIMEOUT_MS,
      idleInTransactionSessionTimeoutMs:
        DEFAULT_DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
    });
    expect(
      dbSessionTimeouts({
        DB_STATEMENT_TIMEOUT_MS: "15000",
        DB_LOCK_TIMEOUT_MS: "2500",
        DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS: "0",
      }),
    ).toEqual({
      statementTimeoutMs: 15_000,
      lockTimeoutMs: 2_500,
      idleInTransactionSessionTimeoutMs: 0,
    });
    expect(() => dbSessionTimeouts({ DB_LOCK_TIMEOUT_MS: "-1" })).toThrow(
      /DB_LOCK_TIMEOUT_MS/,
    );
  });
});

describe("/health, /live and pool timeouts against Postgres (#780)", () => {
  test("/health returns 200 ok when Postgres is reachable and /live never blocks on DB", async () => {
    const db = openDb({ max: 2 });
    const app = appWithDatabase(db);

    const live = await app.request("http://openbot.local/live");
    expect(live.status).toBe(200);
    await expect(live.json()).resolves.toEqual({ status: "ok" });

    const health = await app.request("http://openbot.local/health");
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: "ok" });
  });

  test("holding an advisory lock and saturating the pool makes /health answer 503 degraded in <= 3s while /live stays 200", async () => {
    const lockKey = 780_001;
    // Separate holder outside the server pool holds the advisory lock.
    const holder = postgres(url, { max: 1, onnotice: () => {} });
    // Pool of 1 connection: one query waiting on the advisory lock saturates the entire pool.
    const db = openDb({
      max: 1,
      timeouts: {
        statementTimeoutMs: 15_000,
        lockTimeoutMs: 15_000,
        idleInTransactionSessionTimeoutMs: 15_000,
      },
    });
    const app = appWithDatabase(db);

    try {
      await holder`select pg_advisory_lock(${lockKey})`;
      const blocked = db
        .execute(sql`select pg_advisory_lock(${lockKey})`)
        .catch(() => null);
      // Give the blocked query a moment to occupy the only pooled connection.
      await Bun.sleep(100);

      // /live must remain 200 immediately even while the pool is saturated.
      const liveStart = Date.now();
      const live = await app.request("http://openbot.local/live");
      expect(live.status).toBe(200);
      expect(Date.now() - liveStart).toBeLessThan(1_000);

      // /health must fail with 503 {"status":"degraded"} within ~3 seconds.
      const healthStart = Date.now();
      const health = await app.request("http://openbot.local/health");
      const elapsed = Date.now() - healthStart;
      expect(health.status).toBe(503);
      await expect(health.json()).resolves.toEqual({ status: "degraded" });
      expect(elapsed).toBeLessThan(3_800);

      await holder`select pg_advisory_unlock(${lockKey})`;
      await blocked;
      await db.execute(sql`select pg_advisory_unlock_all()`).catch(() => {});
    } finally {
      await holder`select pg_advisory_unlock_all()`.catch(() => {});
      await holder.end({ timeout: 2 }).catch(() => {});
    }
  }, 15_000);

  test("an ordinary query hitting a held lock fails within lock_timeout (<= 10s)", async () => {
    const lockKey = 780_002;
    const holder = postgres(url, { max: 1, onnotice: () => {} });
    // Uses the default 10s lock_timeout (explicitly verified via SHOW lock_timeout too).
    const db = openDb({ max: 2 });

    try {
      const setting = await db.execute(sql`show lock_timeout`);
      expect(JSON.stringify(setting)).toContain("10s");

      await holder`select pg_advisory_lock(${lockKey})`;
      const start = Date.now();
      let failed: unknown = null;
      try {
        await db.execute(sql`select pg_advisory_lock(${lockKey})`);
      } catch (error) {
        failed = error;
      }
      const elapsed = Date.now() - start;
      expect(failed).not.toBeNull();
      expect(elapsed).toBeLessThan(11_500);
    } finally {
      await holder`select pg_advisory_unlock_all()`.catch(() => {});
      await holder.end({ timeout: 2 }).catch(() => {});
    }
  }, 20_000);

  test("an idle-in-transaction session is terminated by Postgres", async () => {
    const db = openDb({
      max: 2,
      timeouts: {
        statementTimeoutMs: 60_000,
        lockTimeoutMs: 10_000,
        idleInTransactionSessionTimeoutMs: 300,
      },
    });
    let terminated: unknown = null;
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`select 1`);
        await Bun.sleep(600);
        await tx.execute(sql`select 1`);
      });
    } catch (error) {
      terminated = error;
    }
    expect(terminated).not.toBeNull();
  }, 10_000);

  test("migrations use a dedicated connection without server timeouts and continue to pass", async () => {
    const migrationClient = postgres(url, { max: 1, onnotice: () => {} });
    const [timeouts] = await migrationClient`
      select current_setting('statement_timeout') as statement_timeout,
             current_setting('lock_timeout') as lock_timeout
    `;
    expect(timeouts?.statement_timeout).toBe("0");
    expect(timeouts?.lock_timeout).toBe("0");

    await runMigrations(
      migrationClient,
      join(import.meta.dir, "..", "drizzle"),
    );
    // checkDatabaseHealth still reports healthy after migrations.
    const db = openDb({ max: 1 });
    expect(await checkDatabaseHealth(db, 3_000)).toBe(true);
  }, 15_000);
});
