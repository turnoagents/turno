import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { accountServers } from "../src/db/schema/servers";
import { createAccountServerStore } from "../src/servers/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #405, S-06 — revoking a server of the account.
 *
 * The token a server is given at registration lived forever and the row could not be removed: a
 * person who sold a VPS or rebuilt it had no way to stop that secret from working. The token is
 * checked against the row that carries its hash, so deleting the row IS the revocation.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const owner = `revoke-owner-${suite}`;
const other = `revoke-other-${suite}`;

const store = createAccountServerStore({ database });

beforeAll(async () => {
  await database.insert(users).values([
    {
      id: owner,
      email: `${owner}@example.test`,
      name: "Dona",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: other,
      email: `${other}@example.test`,
      name: "Outra",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);
});

afterAll(async () => {
  await database
    .delete(accountServers)
    .where(eq(accountServers.ownerUserId, owner));
  await database
    .delete(accountServers)
    .where(eq(accountServers.ownerUserId, other));
  await database.delete(users).where(eq(users.id, owner));
  await database.delete(users).where(eq(users.id, other));
  await database.$client.end({ timeout: 5 });
});

async function registered(userId: string, address: string) {
  const made = await store.createClaim(userId, { name: "Servidor" });
  return store.register({ claim: made.claim, address });
}

describe("removing a server", () => {
  test("the owner's removal leaves the list without it, and the old token is refused", async () => {
    const created = await registered(owner, "https://revoke-1.example.test");

    // The token works before.
    expect(
      await store.heartbeat(created.server.id, created.token),
    ).not.toBeNull();

    expect(await store.remove(owner, created.server.id)).toBe(true);

    // Gone from the list…
    const listed = await store.list(owner);
    expect(listed.map((server) => server.id)).not.toContain(created.server.id);
    // …and the secret died with the row: the heartbeat finds nothing to update.
    expect(await store.heartbeat(created.server.id, created.token)).toBeNull();
  });

  test("somebody else's server is not removable, and the token still works", async () => {
    const created = await registered(owner, "https://revoke-2.example.test");

    // The same answer an unknown id gets, so this cannot be used to learn whose servers exist.
    expect(await store.remove(other, created.server.id)).toBe(false);
    expect(
      await store.remove(other, "00000000-0000-0000-0000-000000000000"),
    ).toBe(false);

    expect(
      await store.heartbeat(created.server.id, created.token),
    ).not.toBeNull();
    expect((await store.list(owner)).map((s) => s.id)).toContain(
      created.server.id,
    );

    // Cleanup for the count test below.
    await store.remove(owner, created.server.id);
  });

  test("removing twice is false the second time", async () => {
    const created = await registered(owner, "https://revoke-3.example.test");
    expect(await store.remove(owner, created.server.id)).toBe(true);
    expect(await store.remove(owner, created.server.id)).toBe(false);
  });
});
