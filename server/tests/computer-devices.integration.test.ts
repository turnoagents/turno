import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { computerDevices, users } from "../src/db/schema";
import {
  type ComputerDeviceStore,
  createComputerDeviceStore,
  DEVICE_MAX_AGE_MS,
  DeviceLabelError,
  DeviceLimitError,
  LAST_SEEN_MIN_INTERVAL_MS,
  MAX_DEVICES_PER_PERSON,
} from "../src/servers/device-store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #389 etapa 1 — the device store, against a real database.
 *
 * The clock is a dependency here, as in `servers/store.ts` (#392): expiry is the one rule a row
 * cannot show, and a test that waited 180 days would never run. What is pinned is what the review
 * found broken in the first draft: a revoked name is usable again (ponto 6), ten parallel
 * registrations cannot pass a ceiling of five (ponto 7), the token names the row and no id does
 * (ponto 10), and one person never hears about another's device.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const created: string[] = [];

afterEach(async () => {
  for (const userId of created.splice(0)) {
    await database.delete(users).where(eq(users.id, userId));
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function person(): Promise<string> {
  const id = `device-test-${suite}-${randomUUID().slice(0, 8)}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Device Test Person",
  });
  created.push(id);
  return id;
}

function storeAt(clock: { now: number }): ComputerDeviceStore {
  return createComputerDeviceStore(database, () => clock.now);
}

describe("registering and the token", () => {
  test("keeps only the hash, and never answers a token twice", async () => {
    const personId = await person();
    const store = storeAt({ now: Date.now() });
    const first = await store.register(personId, {
      label: "MacBook",
      platform: "macos",
    });
    expect(first.token).toMatch(/^cd_/);

    const [row] = await database
      .select({ tokenHash: computerDevices.tokenHash })
      .from(computerDevices)
      .where(eq(computerDevices.id, first.device.id));
    expect(row.tokenHash).not.toContain(first.token!);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a nameless computer is refused", async () => {
    const personId = await person();
    const store = storeAt({ now: Date.now() });
    await expect(
      store.register(personId, { label: "   " }),
    ).rejects.toBeInstanceOf(DeviceLabelError);
  });

  test("the ceiling refuses the sixth", async () => {
    const personId = await person();
    const store = storeAt({ now: Date.now() });
    for (let i = 0; i < MAX_DEVICES_PER_PERSON; i++) {
      await store.register(personId, { label: `Mac ${i}` });
    }
    await expect(
      store.register(personId, { label: "One too many" }),
    ).rejects.toBeInstanceOf(DeviceLimitError);
  });

  test("ten parallel registrations cannot pass the ceiling of five", async () => {
    const personId = await person();
    const store = storeAt({ now: Date.now() });
    const attempts = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        store.register(personId, { label: `Par ${i}` }).then(
          () => "ok",
          (error) => (error instanceof DeviceLimitError ? "limit" : "other"),
        ),
      ),
    );
    expect(attempts.filter((result) => result === "ok")).toHaveLength(
      MAX_DEVICES_PER_PERSON,
    );
    expect(await store.list(personId)).toHaveLength(MAX_DEVICES_PER_PERSON);
  });

  test("a revoked name is free again, and registering it revokes the live one", async () => {
    const personId = await person();
    const store = storeAt({ now: Date.now() });
    const first = await store.register(personId, { label: "MacBook" });

    // The same name while live: the old row is revoked, a new token is minted, and the caller is
    // told which device it replaced so the route can close that device's socket.
    const second = await store.register(personId, { label: "MacBook" });
    expect(second.device.id).not.toBe(first.device.id);
    expect(second.replaced).toEqual([first.device.id]);
    expect(second.token).toMatch(/^cd_/);
    // The first token stops working at once.
    expect(await store.live(first.token!)).toBeNull();
    expect(await store.live(second.token!)).not.toBeNull();

    // And a revoked one can be registered again after an explicit revoke too.
    await store.revoke(personId, second.device.id);
    const third = await store.register(personId, { label: "MacBook" });
    expect(third.device.id).not.toBe(second.device.id);
  });
});

describe("the heartbeat", () => {
  test("accepts the device's own token and refuses any other", async () => {
    const personId = await person();
    const store = storeAt({ now: Date.now() });
    const { device, token } = await store.register(personId, { label: "Mac" });
    expect((await store.heartbeat(token!)).ok).toBe(true);
    expect(await store.heartbeat("cd_someone-elses")).toEqual({
      ok: false,
      refusal: 4401,
      reason: "unauthorized",
    });
    expect((await store.heartbeat(""))?.ok ?? false).toBe(false);
    expect(device.id).toBeTruthy();
  });

  test("a revoked device is refused with 4401, and revoking twice changes nothing", async () => {
    const personId = await person();
    const store = storeAt({ now: Date.now() });
    const { device, token } = await store.register(personId, { label: "Mac" });
    expect(await store.revoke(personId, device.id)).toEqual({
      revoked: true,
      userId: personId,
    });
    expect(await store.heartbeat(token!)).toEqual({
      ok: false,
      refusal: 4401,
      reason: "unauthorized",
    });
    expect(await store.revoke(personId, device.id)).toEqual({ revoked: false });
  });

  test("an expired device is refused, counted from when it was made", async () => {
    const clock = { now: Date.now() };
    const personId = await person();
    const store = storeAt(clock);
    const { token } = await store.register(personId, { label: "Mac" });
    clock.now += DEVICE_MAX_AGE_MS - 24 * 60 * 60_000;
    expect((await store.heartbeat(token!)).ok).toBe(true);
    clock.now += 48 * 60 * 60_000;
    expect((await store.heartbeat(token!)).ok).toBe(false);
  });

  test("writes last_seen_at at most once a minute", async () => {
    const clock = { now: Date.now() };
    const personId = await person();
    const store = storeAt(clock);
    const { device, token } = await store.register(personId, { label: "Mac" });
    const seen = async () => {
      const [row] = await database
        .select({ at: computerDevices.lastSeenAt })
        .from(computerDevices)
        .where(eq(computerDevices.id, device.id));
      return row.at.getTime();
    };
    const atStart = await seen();
    clock.now += 40_000;
    await store.heartbeat(token!);
    expect(await seen()).toBe(atStart);
    clock.now += LAST_SEEN_MIN_INTERVAL_MS;
    await store.heartbeat(token!);
    expect(await seen()).toBeGreaterThan(atStart);
  });
});

describe("one person never hears about another's device", () => {
  test("B cannot revoke A's device, and both lists stay their own", async () => {
    const alice = await person();
    const bob = await person();
    const store = storeAt({ now: Date.now() });
    const { device } = await store.register(alice, { label: "Alice's Mac" });
    await store.register(bob, { label: "Bob's Mac" });

    expect(await store.revoke(bob, device.id)).toEqual({ revoked: false });
    expect((await store.list(alice)).map((row) => row.label)).toEqual([
      "Alice's Mac",
    ]);
    expect((await store.list(bob)).map((row) => row.label)).toEqual([
      "Bob's Mac",
    ]);
  });

  test("a string that is not an id is refused without asking the database", async () => {
    const personId = await person();
    const store = storeAt({ now: Date.now() });
    expect(await store.revoke(personId, "abc")).toEqual({ revoked: false });
  });
});
