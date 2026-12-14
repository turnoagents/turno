import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { skillUsageLoads } from "../src/db/schema/costs";
import { createSkillUsageStore } from "../src/usage/skill-usage";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const hasDatabase = Boolean(process.env.TEST_DATABASE_URL);

describe.skipIf(!hasDatabase)("#794 skill usage (Postgres)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const store = createSkillUsageStore(database);
  const prefix = `t41-${randomUUID()}`;
  const alice = `${prefix}-alice`;
  const bob = `${prefix}-bob`;
  const botId = `${prefix}-bot`;

  beforeAll(async () => {
    await database.insert(users).values([
      { id: alice, email: `${alice}@example.test`, name: "Alice" },
      { id: bob, email: `${bob}@example.test`, name: "Bob" },
    ]);
    await database.insert(agents).values({
      id: botId,
      name: "Reader",
      type: "built_in",
      configuration: {},
    });
  });

  afterAll(async () => {
    await database
      .delete(skillUsageLoads)
      .where(inArray(skillUsageLoads.ownerUserId, [alice, bob]));
    await database.delete(agents).where(eq(agents.id, botId));
    await database.delete(users).where(inArray(users.id, [alice, bob]));
    await database.$client.close();
  });

  test("a shell read is counted once per run and never stores the file text", async () => {
    const runId = `${prefix}-run`;
    const secretText = "PRIVATE SKILL CONTENT ".repeat(100);
    const counted = await store.recordFromShellCommand({
      ownerUserId: alice,
      agentId: botId,
      threadId: `${prefix}-thread`,
      runId,
      command: "cat skills/finance-review/SKILL.md",
      exitCode: 0,
      output: secretText,
    });
    expect(counted).toBe(1);
    // The same skill read twice in the same run is one load (unique run_id + slug).
    expect(
      await store.recordFromShellCommand({
        ownerUserId: alice,
        agentId: botId,
        threadId: `${prefix}-thread`,
        runId,
        command: "head -n 5 skills/finance-review/SKILL.md",
        exitCode: 0,
        output: secretText,
      }),
    ).toBe(1);

    const rows = await database
      .select()
      .from(skillUsageLoads)
      .where(eq(skillUsageLoads.ownerUserId, alice));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.slug).toBe("finance-review");
    expect(rows[0]?.source).toBe("shell");
    expect(rows[0]?.estimatedTokens).toBeGreaterThan(0);
    // The row keeps counts and identifiers, not the skill's text.
    expect(Object.keys(rows[0] ?? {})).not.toContain("content");
    expect(Object.values(rows[0] ?? {}).join("\u0000")).not.toContain(
      "PRIVATE SKILL CONTENT",
    );

    // Alice sees her own count; Bob sees nothing; the admin view sees Alice's.
    const mine = await store.summaryForUser(alice, { days: 7 });
    expect(mine.skills).toHaveLength(1);
    expect(mine.totalLoads).toBe(1);
    expect((await store.summaryForUser(bob, { days: 7 })).skills).toHaveLength(
      0,
    );
    expect((await store.summaryForAdmin({ days: 7 })).totalLoads).toBe(1);
  });
});
