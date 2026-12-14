import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { like } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { a2uiActionDedup } from "../src/db/schema/a2ui-actions";
import {
  createBackingMapA2UIActionDeduplicator,
  createPostgresA2UIActionDeduplicator,
} from "../src/a2ui-action-dedup";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);

afterAll(async () => {
  await database.$client.close();
});

describe("Persistent A2UI action deduplicator (#798)", () => {
  test("survives process restart when backed by persistent storage and isolates by personId", async () => {
    const backingTable = new Map<string, number>();
    let clock = 1_700_000_000_000;

    // Instance 1 before restart
    const dedupBeforeRestart = createBackingMapA2UIActionDeduplicator(
      backingTable,
      { ttlMs: 60_000, now: () => clock },
    );
    expect(
      await dedupBeforeRestart.claim("person-a", "thread-1", "send-42"),
    ).toBe(true);
    expect(
      await dedupBeforeRestart.claim("person-a", "thread-1", "send-42"),
    ).toBe(false);

    // Instance 2 after simulated server restart (same backing store)
    const dedupAfterRestart = createBackingMapA2UIActionDeduplicator(
      backingTable,
      { ttlMs: 60_000, now: () => clock },
    );
    expect(
      await dedupAfterRestart.claim("person-a", "thread-1", "send-42"),
    ).toBe(false);

    // Different person is not blocked by person-a's sendId
    expect(
      await dedupAfterRestart.claim("person-b", "thread-1", "send-42"),
    ).toBe(true);

    // After TTL expires, the same key can be claimed again
    clock += 61_000;
    expect(
      await dedupAfterRestart.claim("person-a", "thread-1", "send-42"),
    ).toBe(true);
  });

  test("Postgres ledger blocks a repeat across two replicas and after a restart", async () => {
    const prefix = `a2ui-dedup-${randomUUID()}`;
    const person = `${prefix}-person`;
    const otherPerson = `${prefix}-other`;
    const thread = `${prefix}-thread`;
    const sendId = `${prefix}-send`;
    const replicaA = createPostgresA2UIActionDeduplicator(database);
    const replicaB = createPostgresA2UIActionDeduplicator(database);
    try {
      // Two replicas share the ledger: only the first claim wins.
      expect(await replicaA.claim(person, thread, sendId)).toBe(true);
      expect(await replicaB.claim(person, thread, sendId)).toBe(false);

      // A fresh process (new instance) still sees the claim after a restart.
      const afterRestart = createPostgresA2UIActionDeduplicator(database);
      expect(await afterRestart.claim(person, thread, sendId)).toBe(false);
      expect(await afterRestart.isDuplicate(person, thread, sendId)).toBe(true);

      // Other people on the same thread do not collide.
      expect(await afterRestart.claim(otherPerson, thread, sendId)).toBe(true);

      // Expired rows are reclaimed: TTL in the past means the same key can be used again.
      const alreadyExpired = createPostgresA2UIActionDeduplicator(database, {
        ttlMs: -1,
      });
      expect(
        await alreadyExpired.claim(person, thread, `${sendId}-expired`),
      ).toBe(true);
      expect(await alreadyExpired.pruneExpired()).toBeGreaterThanOrEqual(1);
      expect(await afterRestart.isDuplicate(person, thread, sendId)).toBe(true);
    } finally {
      await database
        .delete(a2uiActionDedup)
        .where(like(a2uiActionDedup.personId, `${prefix}%`));
    }
  });
});
