import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { subagentRuns } from "../src/db/schema/subagents";
import { createSubagentRunStore } from "../src/agents/subagent-store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const hasDatabase = Boolean(process.env.TEST_DATABASE_URL);

describe.skipIf(!hasDatabase)("#796 subagent runs (Postgres)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const store = createSubagentRunStore(database);
  const prefix = `t40-${randomUUID()}`;
  const alice = `${prefix}-alice`;
  const bob = `${prefix}-bob`;
  const botId = `${prefix}-bot`;
  const parentThread = `${prefix}-parent`;
  const anotherThread = `${prefix}-other`;

  beforeAll(async () => {
    await database.insert(users).values([
      { id: alice, email: `${alice}@example.test`, name: "Alice" },
      { id: bob, email: `${bob}@example.test`, name: "Bob" },
    ]);
    await database.insert(agents).values({
      id: botId,
      name: "Runner",
      type: "built_in",
      configuration: {},
    });
  });

  afterAll(async () => {
    await database
      .delete(subagentRuns)
      .where(inArray(subagentRuns.ownerUserId, [alice, bob]));
    await database.delete(agents).where(eq(agents.id, botId));
    await database.delete(users).where(inArray(users.id, [alice, bob]));
    await database.$client.close();
  });

  test("one claim wins a concurrent resume, the cap holds, and another conversation sees nothing", async () => {
    const run = await store.create({
      id: randomUUID(),
      ownerUserId: alice,
      agentId: botId,
      parentThreadId: parentThread,
      threadId: `${prefix}-sub-thread`,
      workspaceDir: `${prefix}-workspace`,
      task: "Audit Q4 invoices",
      answerWanted: "Total overdue amount",
    });

    // Nothing is interrupted yet: nobody can claim it.
    expect(await store.claimForResume(alice, parentThread, run.id)).toBeNull();
    expect(await store.get(bob, parentThread, run.id)).toBeNull();
    expect(await store.get(alice, anotherThread, run.id)).toBeNull();

    await store.markInterrupted(run.id, { reason: "crash", steps: 3 });

    const [first, second] = await Promise.all([
      store.claimForResume(alice, parentThread, run.id),
      store.claimForResume(alice, parentThread, run.id),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect((first ?? second)!.resumeCount).toBe(1);

    // It is running again, so a third caller cannot take it.
    expect(await store.claimForResume(alice, parentThread, run.id)).toBeNull();

    // Exhaust the budget: a second interruption can be resumed, a third cannot.
    await store.markInterrupted(run.id, { reason: "crash", steps: 4 });
    expect(
      (await store.claimForResume(alice, parentThread, run.id))?.resumeCount,
    ).toBe(2);
    await store.markInterrupted(run.id, { reason: "crash", steps: 5 });
    expect(await store.claimForResume(alice, parentThread, run.id)).toBeNull();
    expect((await store.get(alice, parentThread, run.id))?.resumeCount).toBe(2);
  });

  test("boot recovery runs on one process at a time", async () => {
    let firstIn = false;
    const first = store.withBootRecoveryLock(async () => {
      firstIn = true;
      await Bun.sleep(150);
      return "first" as const;
    });
    // Let the first caller take the lock before the second asks for it.
    while (!firstIn) await Bun.sleep(5);
    const second = await store.withBootRecoveryLock(
      async () => "second" as const,
    );
    expect(second).toBeNull();
    expect(await first).toBe("first");
    // Released, so the next boot can take it.
    expect(await store.withBootRecoveryLock(async () => "third" as const)).toBe(
      "third",
    );
  });
});
