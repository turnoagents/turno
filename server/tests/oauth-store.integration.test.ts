import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createOAuthStore } from "../src/auth/oauth-store";
import { createDatabase } from "../src/db/client";
import { verifications } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The real store, not the in-memory one the route tests use: a code or a token is consumed by a
 * single `DELETE … RETURNING`, and a value past its expiry is gone rather than merely unread. That
 * is the part a fake cannot prove.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `oauth-store-${randomUUID()}`;
const ids: string[] = [];

afterAll(async () => {
  for (const id of ids) {
    await database.delete(verifications).where(eq(verifications.id, id));
  }
  await database.$client.close();
});

describe("the OAuth store", () => {
  test("a value is taken once, and a second take finds nothing", async () => {
    const store = createOAuthStore(database);
    const id = `${prefix}-once`;
    ids.push(id);
    await store.put(id, { kind: "code" }, new Date(Date.now() + 60_000));
    expect(await store.take(id)).toEqual({
      value: { kind: "code" },
      expiresAt: expect.any(Date),
    });
    expect(await store.take(id)).toBeNull();
  });

  test("an expired value is not read and is removed", async () => {
    const store = createOAuthStore(database, () => new Date());
    const id = `${prefix}-expired`;
    ids.push(id);
    await store.put(id, { kind: "access" }, new Date(Date.now() - 1_000));
    expect(await store.get(id)).toBeNull();
    expect(await store.take(id)).toBeNull();
  });

  test("a put over an existing id replaces its value", async () => {
    const store = createOAuthStore(database);
    const id = `${prefix}-replace`;
    ids.push(id);
    await store.put(
      id,
      { scopes: ["people:read"] },
      new Date(Date.now() + 60_000),
    );
    await store.put(
      id,
      { scopes: ["people:read", "tasks:read"] },
      new Date(Date.now() + 60_000),
    );
    expect((await store.get(id))?.value).toEqual({
      scopes: ["people:read", "tasks:read"],
    });
  });

  test("remove deletes a revocation's token and keeps answering", async () => {
    const store = createOAuthStore(database);
    const id = `${prefix}-remove`;
    ids.push(id);
    await store.put(id, { kind: "refresh" }, new Date(Date.now() + 60_000));
    await store.remove(id);
    await store.remove(id);
    expect(await store.get(id)).toBeNull();
  });
});
