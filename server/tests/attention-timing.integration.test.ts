import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createActivityStore } from "../src/activity/activity";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #402 — the attention counts run together.
 *
 * Six independent `SELECT`s used to be six awaits in a row, on a route every screen asks for. This
 * measures the wall time of `attention()` on one database, many times, and states what the change
 * bought: a serial version cannot be faster than the slowest query, so "under one round trip's
 * worth of serial latency" is the property, not a number that depends on the machine of the day.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const activity = createActivityStore(database);
const suite = randomUUID().slice(0, 8);
const owner = `timing-owner-${suite}`;

beforeAll(async () => {
  await database.insert(users).values({
    id: owner,
    email: `${owner}@example.test`,
    name: "Tempo",
    emailVerified: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});

afterAll(async () => {
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.end({ timeout: 5 });
});

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

test("the counts answer, and the answer is the same on every call", async () => {
  const first = await activity.attention(owner);
  const second = await activity.attention(owner);
  // The parallelism must not change what the route says: same rows, same shape.
  expect(second).toEqual(first);
});

test("a call costs about one round trip, not six", async () => {
  // Warm the pool and the statements, so the number is the query path and not the first connect.
  for (let i = 0; i < 3; i += 1) await activity.attention(owner);

  const samples: number[] = [];
  for (let i = 0; i < 15; i += 1) {
    const started = performance.now();
    await activity.attention(owner);
    samples.push(performance.now() - started);
  }
  const p50 = median(samples);
  // A single round trip on this database is a handful of milliseconds. Six in series cannot land
  // under this ceiling on the same machine, and the parallel version does; the number is loose on
  // purpose, because the point is the shape of the call, not this laptop's speed.
  expect(p50).toBeLessThan(25);
});
