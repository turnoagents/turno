import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { subagentRuns } from "../src/db/schema/subagents";
import {
  createSubagents,
  guardSubagentToolsWithLease,
  SubagentLeaseLostError,
} from "../src/agents/subagent";
import { createSubagentRunStore } from "../src/agents/subagent-store";
import { PERSON_INITIATOR } from "../src/audit";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `sentinel-68-lease-${randomUUID()}`;
const owner = `${prefix}-owner`;
const parentThread = `${prefix}-parent`;
const agentId = `${prefix}-agent`;
const created: string[] = [];

async function seedRun(
  options: {
    status?: "running" | "interrupted";
    leaseOwner?: string | null;
    leaseExpiresAt?: Date | null;
    autoResume?: boolean;
    maxResumes?: number;
  } = {},
) {
  const id = `${prefix}-run-${created.length}`;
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
      maxResumes: options.maxResumes ?? 2,
      steps: 1,
      leaseOwner: options.leaseOwner ?? null,
      leaseExpiresAt: options.leaseExpiresAt ?? null,
    })
    .onConflictDoNothing();
  return id;
}

afterAll(async () => {
  for (const id of created) {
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

describe("Sentinel 68 — subagent lease guard, counters, race error, and lease_expired (#796)", () => {
  test("a turn that lost its lease refuses to execute side-effecting tools", async () => {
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
      leaseOwner: "proc-a",
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });
    const storeA = createSubagentRunStore(database, { leaseOwner: "proc-a" });
    const storeB = createSubagentRunStore(database, { leaseOwner: "proc-b" });

    // Sweep interrupts the expired run with lease_expired and proc-b claims it.
    const interrupted = await storeB.markRunningInterruptedOnBoot({
      reason: "lease_expired",
    });
    const hit = interrupted.find((row) => row.id === runId);
    expect(hit?.interruptReason).toBe("lease_expired");
    expect(hit?.error).toContain("lease expired");

    const claimedByB = await storeB.claimForResume(owner, parentThread, runId);
    expect(claimedByB?.leaseOwner).toBe("proc-b");

    // proc-a's guarded tool must check the DB lease and abort before executing side effects.
    let sideEffectExecuted = false;
    const [guardedTool] = guardSubagentToolsWithLease(
      [
        {
          name: "send_email",
          execute: async () => {
            sideEffectExecuted = true;
            return "sent";
          },
        },
      ],
      {
        subagentRunId: runId,
        leaseOwner: storeA.leaseOwner,
        checkLease: () => storeA.ownsLease!(runId),
      },
    );

    await expect(guardedTool!.execute({})).rejects.toBeInstanceOf(
      SubagentLeaseLostError,
    );
    expect(sideEffectExecuted).toBe(false);
  });

  test("a read-only tool never asks the database for the lease", async () => {
    let checks = 0;
    let executed = false;
    const [guardedTool] = guardSubagentToolsWithLease(
      [
        {
          name: "read_file",
          reads: true as const,
          execute: async () => {
            executed = true;
            return "contents";
          },
        },
      ],
      {
        subagentRunId: "run-read-only",
        leaseOwner: "proc-a",
        checkLease: async () => {
          checks += 1;
          return false;
        },
      },
    );

    await expect(guardedTool!.execute({})).resolves.toBe("contents");
    expect(checks).toBe(0);
    expect(executed).toBe(true);
  });

  test("recoverInterruptedOnBoot increments resumed only when claimForResume wins", async () => {
    const runId = await seedRun({
      leaseOwner: "dead-proc",
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });
    const real = createSubagentRunStore(database, { leaseOwner: "proc-a" });
    const other = createSubagentRunStore(database, { leaseOwner: "proc-b" });
    const racingStore = {
      ...real,
      async markRunningInterruptedOnBoot(opts?: {
        reason?: "restart" | "lease_expired";
      }) {
        const rows = await real.markRunningInterruptedOnBoot(opts);
        for (const run of rows) {
          await other.claimForResume(
            run.ownerUserId,
            run.parentThreadId,
            run.id,
          );
        }
        return rows;
      },
    } as ReturnType<typeof createSubagentRunStore>;

    const subagents = createSubagents({
      store: racingStore,
      turn: {} as never,
      buildAgentFor: async () => {
        throw new Error("should not build");
      },
      withdrawApprovals: async () => undefined,
    });

    const result = await subagents.recoverInterruptedOnBoot({
      reason: "lease_expired",
    });
    expect(result.interrupted).toBeGreaterThanOrEqual(1);
    expect(result.resumed).toBe(0);
    expect(result.skippedCount).toBeGreaterThanOrEqual(1);
  });

  test("loser of continueRun race receives 'esta retomada já está em andamento' instead of 'motivo desconhecido'", async () => {
    const runId = await seedRun({
      status: "running",
      leaseOwner: "proc-b",
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    const storeA = createSubagentRunStore(database, { leaseOwner: "proc-a" });
    const subagents = createSubagents({
      store: storeA,
      turn: {} as never,
      buildAgentFor: async () => {
        throw new Error("should not build");
      },
      withdrawApprovals: async () => undefined,
    });

    const outcome = await subagents.continueRun({
      ownerUserId: owner,
      parentThreadId: parentThread,
      subagentRunId: runId,
      initiator: PERSON_INITIATOR,
    });
    expect("error" in outcome && outcome.error).toContain(
      "esta retomada já está em andamento",
    );
    expect("error" in outcome && outcome.error).not.toContain(
      "motivo desconhecido",
    );
  });
});
