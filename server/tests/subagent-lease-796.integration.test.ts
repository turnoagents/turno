/**
 * #796 — Per-run lease ownership and expiration tests (adapted from Sentinel proof 40).
 *
 * Verifies:
 *  - Live process A holding an active lease is NOT interrupted or stolen when process B boots.
 *  - When A dies and its lease expires (TTL 90 s), B interrupts and claims the run with B's owner.
 *  - A late process A calling markCompleted / markFailed after B took over returns null and does
 *    not overwrite B's run.
 *  - Lease renewal extends lease_expires_at only for the active owner.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  createSubagentRunStore,
  SUBAGENT_LEASE_RENEW_INTERVAL_MS,
  SUBAGENT_LEASE_TTL_MS,
  type SubagentRunStore,
} from "../src/agents/subagent-store";
import { createDatabase, type Database } from "../src/db/client";
import { agents, users } from "../src/db/schema";
import { subagentRuns } from "../src/db/schema/subagents";

describe("#796 subagent lease constants", () => {
  test("lease TTL is 90s and renewal interval is 30s", () => {
    expect(SUBAGENT_LEASE_TTL_MS).toBe(90_000);
    expect(SUBAGENT_LEASE_RENEW_INTERVAL_MS).toBe(30_000);
  });
});

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);

describe.skipIf(!hasTestDb)("#796 per-run lease (PostgreSQL)", () => {
  const U1 = `lease-u1-${randomUUID()}`;
  const BOT = `lease-bot-${randomUUID()}`;
  const OWNERS = [U1];

  let dbA: Database;
  let dbB: Database;
  let storeA: SubagentRunStore;
  let storeB: SubagentRunStore;

  function runInput(overrides: { id?: string; parentThreadId?: string } = {}) {
    return {
      id: overrides.id ?? `sr-${randomUUID()}`,
      ownerUserId: U1,
      agentId: BOT,
      parentThreadId: overrides.parentThreadId ?? "parent-lease",
      threadId: `sub-${randomUUID()}`,
      workspaceDir: "/tmp/lease-workspace",
      task: "Audit invoices",
      answerWanted: "Total overdue",
    };
  }

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL!;
    dbA = createDatabase(url, { max: 3, timeouts: false });
    dbB = createDatabase(url, { max: 3, timeouts: false });
    storeA = createSubagentRunStore(dbA, { leaseOwner: "proc-A" });
    storeB = createSubagentRunStore(dbB, { leaseOwner: "proc-B" });
    await dbA
      .insert(users)
      .values(OWNERS.map((id) => ({ id, email: `${id}@example.test` })));
    await dbA.insert(agents).values({
      id: BOT,
      name: "Lease test bot",
      type: "built_in",
      configuration: {},
    });
  });

  beforeEach(async () => {
    await dbA
      .delete(subagentRuns)
      .where(inArray(subagentRuns.ownerUserId, OWNERS));
  });

  afterAll(async () => {
    await dbA
      .delete(subagentRuns)
      .where(inArray(subagentRuns.ownerUserId, OWNERS));
    await dbA.delete(users).where(inArray(users.id, OWNERS));
    await dbA.delete(agents).where(eq(agents.id, BOT));
    await dbA.$client.end({ timeout: 5 });
    await dbB.$client.end({ timeout: 5 });
  });

  test("live process A with active lease is NOT stolen when process B boots", async () => {
    const run = await storeA.create(runInput());
    expect(run.leaseOwner).toBe("proc-A");
    expect(run.leaseExpiresAt).not.toBeNull();

    // Renewing as A succeeds; renewing as B is refused.
    expect(await storeA.renewLease(run.id)).toBe(true);
    expect(await storeB.renewLease(run.id)).toBe(false);

    // Process B boots while A's lease is active -> B does NOT interrupt A's run.
    const interruptedByB = await storeB.markRunningInterruptedOnBoot();
    expect(interruptedByB.some((r) => r.id === run.id)).toBe(false);

    const [row] = await dbA
      .select()
      .from(subagentRuns)
      .where(eq(subagentRuns.id, run.id));
    expect(row!.status).toBe("running");
    expect(row!.leaseOwner).toBe("proc-A");
  });

  test("expired lease lets B take over, and late A markCompleted/markFailed are ignored", async () => {
    const run = await storeA.create(runInput());

    // Simulate process A dying and its lease expiring in the past.
    await dbA
      .update(subagentRuns)
      .set({ leaseExpiresAt: new Date(Date.now() - 10_000) })
      .where(eq(subagentRuns.id, run.id));

    // Process B boots: expired run is interrupted and claimed by B.
    const interrupted = await storeB.markRunningInterruptedOnBoot();
    expect(interrupted.some((r) => r.id === run.id)).toBe(true);

    const claimedByB = await storeB.claimForResume(U1, "parent-lease", run.id);
    expect(claimedByB).not.toBeNull();
    expect(claimedByB!.leaseOwner).toBe("proc-B");
    expect(claimedByB!.status).toBe("running");

    // Process A wakes up late and tries to markCompleted or markFailed -> rejected (null).
    const lateComplete = await storeA.markCompleted(run.id, {
      answer: "stale answer from A",
      steps: 9,
    });
    expect(lateComplete).toBeNull();

    const lateFail = await storeA.markFailed(run.id, {
      reason: "crash",
      error: "stale failure from A",
      steps: 9,
    });
    expect(lateFail).toBeNull();

    // B's run is still intact and owned by B; B can complete it cleanly.
    const [mid] = await dbA
      .select()
      .from(subagentRuns)
      .where(eq(subagentRuns.id, run.id));
    expect(mid!.status).toBe("running");
    expect(mid!.leaseOwner).toBe("proc-B");
    expect(mid!.finalAnswer).toBeNull();

    const completedByB = await storeB.markCompleted(run.id, {
      answer: "fresh answer from B",
      steps: 4,
    });
    expect(completedByB).not.toBeNull();
    expect(completedByB!.status).toBe("completed");
    expect(completedByB!.finalAnswer).toBe("fresh answer from B");
  });
});
