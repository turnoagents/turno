import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ComputerStepRecord,
  ComputerStepRunningError,
  type ComputerStepStore,
  ComputerStepUnknownError,
  createComputerStepService,
} from "../src/computer/steps";

const KEY = "computer-steps-test-key-0123456789";
const NOW = Date.parse("2026-11-27T12:00:00Z");

function memoryStore() {
  const rows = new Map<string, ComputerStepRecord>();
  const keyOf = (input: {
    userId: string;
    botId: string;
    threadId: string;
    toolCallId: string;
  }) =>
    `${input.userId}\u0000${input.botId}\u0000${input.threadId}\u0000${input.toolCallId}`;
  const store: ComputerStepStore & { raw(): ComputerStepRecord[] } = {
    async claim(input) {
      const key = keyOf(input);
      const existing = rows.get(key);
      if (existing) return { created: false, step: existing };
      const row: ComputerStepRecord = {
        id: randomUUID(),
        userId: input.userId,
        botId: input.botId,
        threadId: input.threadId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        tool: input.tool,
        status: "running",
        outcomeCiphertext: null,
        owner: input.owner,
        leaseUntil: input.leaseUntil,
        createdAt: input.now,
        updatedAt: input.now,
      };
      rows.set(key, row);
      return { created: true, step: row };
    },
    async get(input) {
      return rows.get(keyOf(input)) ?? null;
    },
    async finish(input) {
      const row = rows.get(keyOf(input));
      if (
        !row ||
        row.owner !== input.owner ||
        (row.status !== "running" && row.status !== "unknown")
      )
        return false;
      rows.set(keyOf(input), {
        ...row,
        status: input.status,
        outcomeCiphertext: input.outcomeCiphertext,
        updatedAt: input.now,
      });
      return true;
    },
    async markStale(now) {
      let count = 0;
      for (const [key, row] of rows) {
        if (
          row.status === "running" &&
          row.leaseUntil.getTime() < now.getTime()
        ) {
          rows.set(key, { ...row, status: "unknown", updatedAt: now });
          count += 1;
        }
      }
      return count;
    },
    async purge(before) {
      let count = 0;
      for (const [key, row] of rows)
        if (row.createdAt.getTime() < before.getTime()) {
          rows.delete(key);
          count += 1;
        }
      return count;
    },
    raw: () => [...rows.values()],
  };
  return store;
}

function harness() {
  const clock = { now: NOW };
  const store = memoryStore();
  const service = createComputerStepService({
    store,
    key: KEY,
    owner: "test-owner",
    now: () => clock.now,
    leaseMs: 20 * 60 * 1000,
  });
  return { clock, store, service };
}

const base = (toolCallId: string) => ({
  userId: "user-1",
  botId: "bot-1",
  threadId: "thread-1",
  toolCallId,
  runId: "run-1",
  tool: "computer_click",
});

describe("a computer step runs once", () => {
  test("the same ids run once and a repeat answers with the first result", async () => {
    const h = harness();
    let runs = 0;
    const first = await h.service.run({
      ...base("call-1"),
      execute: async () => {
        runs += 1;
        return { ok: true, value: "clicked", password: "hunter2" };
      },
    });
    expect(first).toMatchObject({ taken: false, result: { value: "clicked" } });
    expect(runs).toBe(1);

    const repeat = await h.service.run({
      ...base("call-1"),
      execute: async () => {
        runs += 1;
        return { ok: true, value: "clicked again" };
      },
    });
    expect(runs).toBe(1);
    expect(repeat).toMatchObject({
      taken: true,
      status: "done",
      result: { ok: true, value: "clicked", password: "[REDACTED]" },
    });

    const stored = h.store.raw()[0];
    expect(stored?.outcomeCiphertext).not.toContain("hunter2");
  });

  test("a concurrent repeat is told it is running, then gets the result", async () => {
    const h = harness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let runs = 0;
    const first = h.service.run({
      ...base("call-2"),
      execute: async () => {
        runs += 1;
        await gate;
        return { ok: true, value: "done" };
      },
    });
    await Bun.sleep(1);
    await expect(
      h.service.run({
        ...base("call-2"),
        execute: async () => {
          runs += 1;
          return { ok: true, value: "second" };
        },
      }),
    ).rejects.toBeInstanceOf(ComputerStepRunningError);
    release();
    await first;
    const repeat = await h.service.run({
      ...base("call-2"),
      execute: async () => {
        runs += 1;
        return { ok: true, value: "third" };
      },
    });
    expect(runs).toBe(1);
    expect(repeat).toMatchObject({ taken: true, result: { value: "done" } });
  });

  test("a lease that expired becomes unknown and is never retried", async () => {
    const h = harness();
    await h.store.claim({
      ...base("call-3"),
      owner: "another-owner",
      now: new Date(NOW),
      leaseUntil: new Date(NOW + 1_000),
    });
    h.clock.now = NOW + 2_000;
    expect(await h.service.markStale()).toBe(1);
    let runs = 0;
    await expect(
      h.service.run({
        ...base("call-3"),
        execute: async () => {
          runs += 1;
          return { ok: true };
        },
      }),
    ).rejects.toBeInstanceOf(ComputerStepUnknownError);
    expect(runs).toBe(0);
  });

  test("a new tool call id is a new step", async () => {
    const h = harness();
    let runs = 0;
    const execute = async () => {
      runs += 1;
      return { ok: true, call: runs };
    };
    await h.service.run({
      ...base("call-4a"),
      execute,
    });
    const second = await h.service.run({
      ...base("call-4b"),
      execute,
    });
    expect(runs).toBe(2);
    expect(second).toMatchObject({ taken: false, result: { call: 2 } });
  });

  test("a repeat does not run the work, the approval or the audit again", async () => {
    const h = harness();
    let approvals = 0;
    let audits = 0;
    const execute = async () => {
      approvals += 1;
      audits += 1;
      return { ok: true };
    };
    await h.service.run({
      ...base("call-5"),
      execute,
    });
    await h.service.run({
      ...base("call-5"),
      execute,
    });
    expect(approvals).toBe(1);
    expect(audits).toBe(1);
  });

  test("another person, Bot or thread with the same tool call id does not collide", async () => {
    const h = harness();
    let runs = 0;
    const execute = async () => {
      runs += 1;
      return { ok: true };
    };
    await h.service.run({
      ...base("call-6"),
      execute,
    });
    await h.service.run({ ...base("call-6"), userId: "user-2", execute });
    await h.service.run({ ...base("call-6"), botId: "bot-2", execute });
    await h.service.run({ ...base("call-6"), threadId: "thread-2", execute });
    expect(runs).toBe(4);
  });

  test("a result too large to keep is a note, never the payload", async () => {
    const h = harness();
    const huge = "x".repeat(200_000);
    await h.service.run({
      ...base("call-7"),
      execute: async () => ({ ok: true, text: huge }),
    });
    const repeat = await h.service.run({
      ...base("call-7"),
      execute: async () => ({ ok: true, text: "not this" }),
    });
    expect(repeat).toMatchObject({
      taken: true,
      result: { truncated: true },
    });
  });

  test("the retention purge removes only rows older than the window", async () => {
    const h = harness();
    await h.service.run({
      ...base("call-8"),
      execute: async () => ({ ok: true }),
    });
    h.clock.now = NOW + 31 * 24 * 60 * 60 * 1000;
    expect(
      await h.service.purge(new Date(NOW + 30 * 24 * 60 * 60 * 1000)),
    ).toBe(1);
    expect(h.store.raw()).toHaveLength(0);
  });
});
