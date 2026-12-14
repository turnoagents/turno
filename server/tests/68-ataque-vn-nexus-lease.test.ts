/**
 * Sentinel attack suite for Nexus delivery 63 (the #796 lease sweep) on top of 778ff2d27.
 *
 * The delivery's own test uses a fake store. These attacks use the real PostgreSQL store with two
 * store instances (two "processes") and the real `recoverInterruptedOnBoot`, so the claim is a real
 * CAS and the boot lock is a real advisory lock.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { createSubagentRunStore } from "../src/agents/subagent-store";
import { subagentRuns } from "../src/db/schema/subagents";
import { createSubagents } from "../src/agents/subagent";
import { PERSON_INITIATOR } from "../src/audit";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `ataque-vn-lease-${randomUUID()}`;
const owner = `${prefix}-owner`;
const parentThread = `${prefix}-parent`;
const agentId = `${prefix}-agent`;
const created: string[] = [];

async function seedRun(
  options: {
    id?: string;
    status?: "running" | "interrupted";
    leaseOwner?: string | null;
    leaseExpiresAt?: Date | null;
    autoResume?: boolean;
    maxResumes?: number;
    steps?: number;
  } = {},
) {
  const id = options.id ?? `${prefix}-run-${created.length}`;
  created.push(id);
  await database
    .insert(subagentRuns)
    .values({
      id,
      ownerUserId: owner,
      agentId,
      parentThreadId: parentThread,
      threadId: `${id}-thread`,
      task: "Analyze the report",
      answerWanted: "A summary",
      status: options.status ?? "running",
      autoResume: options.autoResume ?? true,
      maxResumes: options.maxResumes ?? 1,
      steps: options.steps ?? 1,
      leaseOwner: options.leaseOwner ?? null,
      leaseExpiresAt: options.leaseExpiresAt ?? null,
    })
    .onConflictDoNothing();
  return id;
}

function subagentsFor(store: ReturnType<typeof createSubagentRunStore>) {
  const attempts = { count: 0 };
  const subagents = createSubagents({
    store,
    turn: {} as never,
    buildAgentFor: async () => {
      attempts.count += 1;
      throw new Error("no model in the attack");
    },
    withdrawApprovals: async () => undefined,
    asksEveryStep: async () => false,
  });
  return { subagents, attempts };
}

async function readRun(id: string) {
  const [row] = await database
    .select()
    .from(subagentRuns)
    .where(eq(subagentRuns.id, id));
  return row;
}

afterAll(async () => {
  if (created.length > 0) {
    for (const id of created)
      await database
        .delete(subagentRuns)
        .where(eq(subagentRuns.id, id))
        .catch(() => {});
  }
  await database
    .delete(users)
    .where(eq(users.id, owner))
    .catch(() => {});
  await database
    .delete(agents)
    .where(eq(agents.id, agentId))
    .catch(() => {});
  await database.$client.close();
});

describe("#796 sweep against the real store", () => {
  test("two processes booting together resume the expired run exactly once", async () => {
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@example.test` })
      .onConflictDoNothing();
    await database
      .insert(agents)
      .values({
        id: agentId,
        name: agentId,
        type: "built_in",
        configuration: {},
      })
      .onConflictDoNothing();
    const runId = await seedRun({
      leaseOwner: "dead-process",
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });
    const storeA = createSubagentRunStore(database, {
      leaseOwner: "proc-a",
    });
    const storeB = createSubagentRunStore(database, {
      leaseOwner: "proc-b",
    });
    const a = subagentsFor(storeA);
    const b = subagentsFor(storeB);
    const [left, right] = await Promise.all([
      a.subagents.recoverInterruptedOnBoot(),
      b.subagents.recoverInterruptedOnBoot(),
    ]);
    const row = await readRun(runId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-lease-two-boots",
        left,
        right,
        attempts: a.attempts.count + b.attempts.count,
        row: row
          ? {
              status: row.status,
              resumeCount: row.resumeCount,
              leaseOwner: row.leaseOwner,
            }
          : null,
      }),
    );
    expect(row?.resumeCount).toBe(1);
    expect(a.attempts.count + b.attempts.count).toBeLessThanOrEqual(1);
    const skipped = [left, right].filter((result) => result.skipped);
    expect(skipped.length).toBe(1);
  });

  test("a live lease is never stolen by the sweep", async () => {
    const runId = await seedRun({
      leaseOwner: "live-process",
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    const store = createSubagentRunStore(database, { leaseOwner: "proc-a" });
    const { subagents, attempts } = subagentsFor(store);
    const result = await subagents.recoverInterruptedOnBoot();
    const row = await readRun(runId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-lease-live",
        result,
        attempts: attempts.count,
        status: row?.status,
        leaseOwner: row?.leaseOwner,
      }),
    );
    expect(result).toMatchObject({ interrupted: 0, resumed: 0 });
    expect(attempts.count).toBe(0);
    expect(row?.status).toBe("running");
    expect(row?.leaseOwner).toBe("live-process");
  });

  test("a process whose lease was taken over cannot renew, record progress or complete over the new owner", async () => {
    const runId = await seedRun({
      leaseOwner: "dead-process",
      leaseExpiresAt: new Date(Date.now() - 60_000),
      steps: 1,
    });
    const dead = createSubagentRunStore(database, {
      leaseOwner: "dead-process",
    });
    const live = createSubagentRunStore(database, {
      leaseOwner: "live-process",
    });

    const interrupted = await dead.markRunningInterruptedOnBoot();
    expect(interrupted.map((run) => run.id)).toContain(runId);
    const claimed = await live.claimForResume(owner, parentThread, runId);
    expect(claimed).not.toBeNull();
    expect(claimed?.leaseOwner).toBe("live-process");
    expect(claimed?.resumeCount).toBe(1);

    await dead.recordProgress(runId, { steps: 99, lastStep: "old-worker" });
    expect(await dead.renewLease(runId)).toBe(false);
    expect(
      await dead.markCompleted(runId, { answer: "old answer", steps: 99 }),
    ).toBeNull();
    const row = await readRun(runId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-lease-stale-writer",
        steps: row?.steps,
        lastStep: row?.lastStep,
        status: row?.status,
        leaseOwner: row?.leaseOwner,
        resumeCount: row?.resumeCount,
      }),
    );
    expect(row?.steps).toBe(1);
    expect(row?.lastStep).toBeNull();
    expect(row?.status).toBe("running");
    expect(row?.leaseOwner).toBe("live-process");
    expect(row?.resumeCount).toBe(1);
  });

  test("when another process claims between mark and continue, the sweep does not run a second turn", async () => {
    const runId = await seedRun({
      leaseOwner: "dead-process",
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });
    const real = createSubagentRunStore(database, { leaseOwner: "proc-a" });
    const other = createSubagentRunStore(database, { leaseOwner: "proc-b" });
    let otherClaimed = false;
    const racingStore = {
      ...real,
      async markRunningInterruptedOnBoot() {
        const rows = await real.markRunningInterruptedOnBoot();
        for (const run of rows) {
          const claimed = await other.claimForResume(
            run.ownerUserId,
            run.parentThreadId,
            run.id,
          );
          if (claimed) otherClaimed = true;
        }
        return rows;
      },
    } as ReturnType<typeof createSubagentRunStore>;
    const { subagents, attempts } = subagentsFor(racingStore);
    const result = await subagents.recoverInterruptedOnBoot();
    const row = await readRun(runId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-lease-claim-between",
        result,
        otherClaimed,
        attempts: attempts.count,
        resumeCount: row?.resumeCount,
        leaseOwner: row?.leaseOwner,
      }),
    );
    expect(otherClaimed).toBe(true);
    expect(attempts.count).toBe(0);
    expect(row?.resumeCount).toBe(1);
    // The 68 correction counts "resumed" only when this process wins the claim.
    expect(result.resumed).toBe(0);
    expect(result.skippedCount).toBeGreaterThanOrEqual(1);
  });

  test("explicit continueRun racing the sweep never starts the same subagent twice", async () => {
    const runId = await seedRun({
      leaseOwner: "dead-process",
      leaseExpiresAt: new Date(Date.now() - 60_000),
      maxResumes: 2,
    });
    const store = createSubagentRunStore(database, { leaseOwner: "proc-a" });
    const { subagents, attempts } = subagentsFor(store);
    const [sweep, explicit] = await Promise.all([
      subagents.recoverInterruptedOnBoot(),
      subagents.continueRun({
        ownerUserId: owner,
        parentThreadId: parentThread,
        subagentRunId: runId,
        initiator: PERSON_INITIATOR,
      }),
    ]);
    const row = await readRun(runId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-lease-explicit-race",
        sweep,
        explicitError: "error" in explicit ? explicit.error : null,
        attempts: attempts.count,
        resumeCount: row?.resumeCount,
        status: row?.status,
      }),
    );
    expect(row?.resumeCount).toBe(1);
    expect(attempts.count).toBeLessThanOrEqual(1);
  });

  test("claimForResume enforces owner, parent thread, status and the resume budget", async () => {
    const store = createSubagentRunStore(database, { leaseOwner: "proc-a" });
    const expired = await seedRun({
      status: "interrupted",
      leaseOwner: null,
      leaseExpiresAt: null,
      maxResumes: 1,
    });
    expect(
      await store.claimForResume("other-owner", parentThread, expired),
    ).toBeNull();
    expect(
      await store.claimForResume(owner, "other-parent", expired),
    ).toBeNull();
    expect(
      await store.claimForResume(owner, parentThread, expired),
    ).not.toBeNull();
    // Already claimed and running: a second claim must not advance resumeCount.
    expect(await store.claimForResume(owner, parentThread, expired)).toBeNull();
    const row = await readRun(expired);
    expect(row?.resumeCount).toBe(1);
  });
});
