import { describe, expect, test } from "bun:test";
import { createSubagents } from "../src/agents/subagent";
import type {
  SubagentRunRecord,
  SubagentStore,
} from "../src/agents/subagent-store";

/**
 * #796 P2: a restart while another process still holds an active lease must not steal that lease,
 * and the run must leave `running` once the TTL expires WITHOUT a second restart. The periodic
 * `startLeaseRecoverySweeper` calls the same boot recovery (CAS `claimForResume`), so two
 * processes never resume the same run.
 */

function baseRun(
  overrides: Partial<SubagentRunRecord> = {},
): SubagentRunRecord {
  return {
    id: "run-active-lease-1",
    ownerUserId: "user-1",
    parentThreadId: "thread-parent",
    agentId: "agent-1",
    threadId: "thread-sub-1",
    task: "Analyze report",
    answerWanted: "Summary",
    status: "running",
    autoResume: true,
    resumeCount: 0,
    maxResumes: 2,
    steps: 1,
    error: null,
    interruptReason: null,
    leaseOwner: "dead-process-A",
    leaseExpiresAt: new Date(0),
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  } as SubagentRunRecord;
}

function fakeStore(run: SubagentRunRecord, now: () => number) {
  const counts = { interrupted: 0, claimed: 0 };
  const store = {
    async withBootRecoveryLock<T>(work: () => Promise<T>): Promise<T | null> {
      return await work();
    },
    async markRunningInterruptedOnBoot(): Promise<SubagentRunRecord[]> {
      if (
        run.status === "running" &&
        (!run.leaseExpiresAt || run.leaseExpiresAt.getTime() <= now())
      ) {
        run.status = "interrupted";
        run.interruptReason = "restart";
        run.leaseOwner = null;
        run.leaseExpiresAt = null;
        counts.interrupted += 1;
        return [{ ...run }];
      }
      return [];
    },
    async claimForResume(
      ownerUserId: string,
      parentThreadId: string,
      id: string,
    ): Promise<SubagentRunRecord | null> {
      if (
        run.id === id &&
        run.ownerUserId === ownerUserId &&
        run.parentThreadId === parentThreadId &&
        run.status === "interrupted" &&
        run.resumeCount < run.maxResumes
      ) {
        run.status = "running";
        run.resumeCount += 1;
        run.leaseOwner = "sweeper-B";
        run.leaseExpiresAt = new Date(now() + 90_000);
        counts.claimed += 1;
        return { ...run };
      }
      return null;
    },
    async get(): Promise<SubagentRunRecord | null> {
      return { ...run };
    },
    async renewLease(): Promise<boolean> {
      return true;
    },
    async recordProgress(): Promise<boolean> {
      return true;
    },
    async markCompleted(): Promise<void> {
      run.status = "completed";
      run.leaseOwner = null;
      run.leaseExpiresAt = null;
    },
    async markInterrupted(): Promise<void> {
      // This fake has no real turn; the claimed run is what this test proves. Do not let the fake
      // attempt rewrite the lease after the sweep, or a later tick could look expired again.
    },
  } as unknown as SubagentStore;
  return { store, counts };
}

function subagentsFor(store: SubagentStore) {
  return createSubagents({
    store,
    // The freshest worker (not this fake) is the one that actually runs the turn; the mock store
    // records the CAS claim, which is what this test proves.
    turn: {} as never,
    buildAgentFor: async () => {
      throw new Error("no real turn in this unit test");
    },
    withdrawApprovals: async () => undefined,
    asksEveryStep: async () => false,
  });
}

describe("#796 periodic subagent lease recovery sweeper", () => {
  test("boot with an active lease does not steal it; after the TTL the sweeper interrupts and claims once", async () => {
    let nowMs = 1_700_000_000_000;
    const run = baseRun({ leaseExpiresAt: new Date(nowMs + 40) });
    const { store, counts } = fakeStore(run, () => nowMs);
    const subagents = subagentsFor(store);

    // 1. Boot while the lease is still active (40 ms left): must NOT steal it.
    const bootResult = await subagents.recoverInterruptedOnBoot();
    expect(bootResult.interrupted).toBe(0);
    expect(run.status).toBe("running");
    expect(run.leaseOwner).toBe("dead-process-A");

    // 2. Start the periodic sweeper (short 20 ms interval in the test) with NO second boot.
    const stopSweeper = subagents.startLeaseRecoverySweeper(20);
    try {
      // Advance past the 40 ms lease TTL.
      nowMs += 90;
      await new Promise((r) => setTimeout(r, 80));

      // The run left `running` at the sweep and was resumed exactly once by the CAS claim.
      expect(counts.interrupted).toBe(1);
      expect(counts.claimed).toBe(1);
      expect(run.resumeCount).toBe(1);
      expect(run.leaseOwner).toBe("sweeper-B");
      // The resumed attempt got a fresh lease, so the next ticks do not steal it again.
      expect(run.leaseExpiresAt!.getTime()).toBeGreaterThan(nowMs);
      await new Promise((r) => setTimeout(r, 40));
      expect(counts.claimed).toBe(1);
    } finally {
      stopSweeper();
    }
  });

  test("autoResume off: the sweeper marks the run interrupted and it stays out of running", async () => {
    let nowMs = 1_700_000_000_000;
    const run = baseRun({
      autoResume: false,
      leaseExpiresAt: new Date(nowMs + 40),
    });
    const { store, counts } = fakeStore(run, () => nowMs);
    const subagents = subagentsFor(store);

    expect((await subagents.recoverInterruptedOnBoot()).interrupted).toBe(0);

    const stopSweeper = subagents.startLeaseRecoverySweeper(20);
    try {
      nowMs += 90;
      await new Promise((r) => setTimeout(r, 80));
      expect(counts.interrupted).toBe(1);
      expect(counts.claimed).toBe(0);
      expect(run.status).toBe("interrupted");
      expect(run.interruptReason).toBe("restart");
    } finally {
      stopSweeper();
    }
  });
});
