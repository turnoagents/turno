import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { hostAccessGrants } from "../src/db/schema";
import { createHostAccessRegistry } from "../src/host-access/registry";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;

db("host access registry", () => {
  const prefix = `host-${randomUUID()}`;
  const database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
  const registry = createHostAccessRegistry(database);
  const ids = [`${prefix}-a`, `${prefix}-b`, `${prefix}-c`];

  beforeAll(async () => {
    await database.insert(hostAccessGrants).values([
      {
        id: ids[0]!,
        ownerUserId: `${prefix}-ana`,
        memberName: "Ana Souza",
        botId: `${prefix}-bot-a`,
        botName: "Atlas",
        displayName: "site",
        grantedAt: new Date("2026-11-28T18:00:00Z"),
      },
      {
        id: ids[1]!,
        ownerUserId: `${prefix}-bruno`,
        memberName: "Bruno Lima",
        botId: `${prefix}-bot-b`,
        botName: "Iris",
        displayName: "contratos",
        grantedAt: new Date("2026-11-28T18:01:00Z"),
      },
      {
        id: ids[2]!,
        ownerUserId: `${prefix}-carla`,
        memberName: "Carla Dias",
        botId: `${prefix}-bot-c`,
        botName: "Pixel",
        displayName: "Downloads",
        grantedAt: new Date("2026-11-28T18:02:00Z"),
      },
    ]);
  });

  afterAll(async () => {
    await database
      .delete(hostAccessGrants)
      .where(inArray(hostAccessGrants.id, ids));
    await database.$client.close();
  });

  test("a grant is listed by person, Bot and name, without a path column", async () => {
    const page = await registry.list({ limit: 50, state: "current" });
    expect(page.grants.some((grant) => grant.id === ids[0])).toBe(true);
    expect(JSON.stringify(page)).not.toContain("/Users/");
    const found = await registry.list({
      q: "Ana",
      limit: 50,
      state: "current",
    });
    expect(found.grants.map((grant) => grant.id)).toContain(ids[0]);
    const byFolder = await registry.list({
      q: "contratos",
      limit: 50,
      state: "current",
    });
    expect(byFolder.grants.map((grant) => grant.id)).toContain(ids[1]);
    const columns = Object.keys(hostAccessGrants);
    expect(columns).not.toContain("root");
    expect(columns).not.toContain("path");
    expect(columns).not.toContain("content");
  });

  test("revoking is durable and an already revoked grant is not revived by record", async () => {
    const ended = await registry.revoke(ids[0]!, `${prefix}-ana`);
    expect(ended?.endedReason).toBe("revoked");
    expect(await registry.isRevoked(ids[0]!)).toBe(true);
    await registry.record({
      id: ids[0]!,
      ownerUserId: `${prefix}-ana`,
      memberName: "Ana Souza",
      botId: `${prefix}-bot-a`,
      botName: "Atlas",
      displayName: "site",
      writable: false,
    });
    expect(await registry.isRevoked(ids[0]!)).toBe(true);
    const current = await registry.list({ limit: 50, state: "current" });
    expect(current.grants.map((grant) => grant.id)).not.toContain(ids[0]);
    const all = await registry.list({ limit: 50, state: "all" });
    expect(all.grants.map((grant) => grant.id)).toContain(ids[0]);
  });

  test("a restore reconciles only that member and marks what it did not bring", async () => {
    const stopped = await registry.stop(`${prefix}-bruno`, `${prefix}-bruno`);
    expect(stopped.map((grant) => grant.id)).toContain(ids[1]);
    expect(stopped[0]?.endedReason).toBe("stopped");

    const ended = await registry.reconcileRestored(`${prefix}-ana`, []);
    expect(ended.map((grant) => grant.id)).toEqual([]);
    const misses = await registry.reconcileRestored(`${prefix}-carla`, []);
    expect(misses.map((grant) => grant.id)).toEqual([ids[2]]);
    expect(misses[0]?.endedReason).toBe("not_restored");
    const none = await registry.reconcileRestored(`${prefix}-nobody`, []);
    expect(none).toEqual([]);
  });

  test("an installation restore with an empty list ends rows of every owner (#620)", async () => {
    const orphan = `${prefix}-orphan`;
    ids.push(orphan);
    await database.insert(hostAccessGrants).values({
      id: orphan,
      ownerUserId: `${prefix}-ana`,
      memberName: "Ana Souza",
      botId: `${prefix}-bot-a`,
      botName: "Atlas",
      displayName: "orphan",
      grantedAt: new Date("2026-11-28T18:03:00Z"),
    });
    const ended = await registry.reconcileRestored(null, []);
    expect(ended.map((grant) => grant.id)).toContain(orphan);
    expect(ended.find((grant) => grant.id === orphan)?.endedReason).toBe(
      "not_restored",
    );
  });
});
