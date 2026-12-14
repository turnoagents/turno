import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ComputerSeat } from "../src/computer/computer-key";
import type { ComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import {
  type ComputerStepRecord,
  type ComputerStepStore,
  createComputerStepService,
} from "../src/computer/steps";

function memoryStore(): ComputerStepStore & {
  raw(): ComputerStepRecord[];
} {
  const rows = new Map<string, ComputerStepRecord>();
  const keyOf = (input: {
    userId: string;
    botId: string;
    threadId: string;
    toolCallId: string;
  }) =>
    `${input.userId}\u0000${input.botId}\u0000${input.threadId}\u0000${input.toolCallId}`;
  return {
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
      if (!row || row.owner !== input.owner) return false;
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
      for (const [key, row] of rows)
        if (
          row.status === "running" &&
          row.leaseUntil.getTime() < now.getTime()
        ) {
          rows.set(key, { ...row, status: "unknown", updatedAt: now });
          count += 1;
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
}

describe("the headless computer tool uses the step key", () => {
  test("two calls with the same tool call id click once and answer with the first result", async () => {
    let clicks = 0;
    const gateway = {
      click: async () => {
        clicks += 1;
        return { ok: true, clicked: "button-1" };
      },
    } as unknown as ComputerGateway;
    const steps = createComputerStepService({
      store: memoryStore(),
      key: "501-tool-test-key-0123456789",
      owner: "tool-test",
      now: () => Date.now(),
    });
    const tools = createHeadlessComputerTools({
      gateway,
      seat: { botId: "bot-1" } as ComputerSeat,
      actor: { id: "user-1" },
      steps,
      threadId: "thread-1",
      runId: "run-1",
    });
    const click = tools.find(
      (tool) => tool.definition.name === "computer_click",
    );
    if (!click) throw new Error("computer_click is missing");
    const context = {
      toolCallId: "call-1",
      signal: new AbortController().signal,
    };
    const first = await click.execute(
      { ref: "button-1", snapshotId: 1 },
      context,
    );
    const second = await click.execute(
      { ref: "button-1", snapshotId: 1 },
      context,
    );
    expect(clicks).toBe(1);
    expect(first).toMatchObject({ ok: true, clicked: "button-1" });
    expect(second).toMatchObject({ ok: true, clicked: "button-1" });
  });
});
