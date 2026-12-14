/**
 * #348 r5/r6, G2: a subagent's turn ended with no usage on its terminal event, and the run token's
 * revocation ran first, so its paid call never reached the ledger. The end now records first, from
 * the guard's own count when the event had none, and revokes the token whatever happens.
 */
import { expect, test } from "bun:test";
import { createHeadlessTurnEnd } from "../src/usage/headless-turn-end";
import { takeRunUsage, withRunBudget } from "../src/usage/run-budget";

const PRICE = {
  id: "price",
  provider: "test",
  model: "m",
  inputMicroUsdPerMillion: 1_000_000,
  outputMicroUsdPerMillion: 0,
  cacheReadMicroUsdPerMillion: null,
  cacheWriteMicroUsdPerMillion: null,
  source: "admin" as const,
  effectiveFrom: new Date(0),
};

async function oneGuardedCall(runId: string) {
  const model = {
    provider: "anthropic.messages",
    modelId: "claude-child",
    specificationVersion: "v2",
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({
            type: "finish",
            usage: {
              inputTokens: { total: 1000, noCache: 1000 },
              outputTokens: { total: 1000 },
            },
          });
          controller.close();
        },
      }),
    }),
  };
  const guarded = withRunBudget(model, {
    agentId: "bot",
    runId,
    limitMicroUsd: async () => null,
    priceFor: async () => PRICE,
  });
  const { stream } = (await guarded.doStream({})) as {
    stream: ReadableStream<unknown>;
  };
  const reader = stream.getReader();
  while (!(await reader.read()).done) {}
}

test("a subagent turn with no usage on its end, and a revocation that throws, is still recorded", async () => {
  await oneGuardedCall("run-child");
  const order: string[] = [];
  const recorded: Record<string, unknown>[] = [];
  const end = createHeadlessTurnEnd({
    record: async (input) => {
      order.push("record");
      recorded.push(input);
    },
    endRunToken: async () => {
      order.push("revoke");
      throw new Error("token store unreachable");
    },
    takeRunUsage,
  });

  await expect(
    end({
      runId: "run-child",
      ownerUserId: "owner",
      agentId: "bot",
      threadId: "thread-child",
      budgetRunId: "run-root",
      outcome: "ok",
    }),
  ).rejects.toThrow("token store unreachable");

  // Recorded before the token is revoked, against the root run, with the guard's count.
  expect(order).toEqual(["record", "revoke"]);
  expect(recorded).toHaveLength(1);
  expect(recorded[0]).toMatchObject({
    actorId: "owner",
    runId: "run-root",
    threadId: "thread-child",
    outcome: "ok",
  });
  expect(recorded[0]?.usage).toEqual([
    expect.objectContaining({
      provider: "anthropic.messages",
      model: "claude-child",
      inputTokens: 1000,
    }),
  ]);
  // Taken once: nothing left to write twice.
  expect(takeRunUsage("run-child")).toEqual([]);
});

test("a RUN_ERROR without usage records the guard's count with an error outcome", async () => {
  await oneGuardedCall("run-error");
  const recorded: Record<string, unknown>[] = [];
  const end = createHeadlessTurnEnd({
    record: async (input) => {
      recorded.push(input);
    },
    endRunToken: async () => undefined,
    takeRunUsage,
  });
  await end({
    runId: "run-error",
    ownerUserId: "owner",
    agentId: "bot",
    threadId: "thread",
    outcome: "error",
  });
  expect(recorded[0]).toMatchObject({ runId: "run-error", outcome: "error" });
  expect(recorded[0]?.usage).toHaveLength(1);
});

test("the terminal event's usage wins, and the guard's count is still freed", async () => {
  await oneGuardedCall("run-both");
  const reported = [{ provider: "x", model: "y", inputTokens: 5 }];
  const recorded: Record<string, unknown>[] = [];
  const end = createHeadlessTurnEnd({
    record: async (input) => {
      recorded.push(input);
    },
    endRunToken: async () => undefined,
    takeRunUsage,
  });
  await end({
    runId: "run-both",
    ownerUserId: "owner",
    agentId: "bot",
    threadId: "thread",
    usage: reported,
    outcome: "ok",
  });
  expect(recorded[0]?.usage).toEqual(reported);
  expect(takeRunUsage("run-both")).toEqual([]);
});

test("a failed recording still revokes the token", async () => {
  await oneGuardedCall("run-fail");
  const order: string[] = [];
  const end = createHeadlessTurnEnd({
    record: async () => {
      order.push("record");
      throw new Error("ledger down");
    },
    endRunToken: async () => {
      order.push("revoke");
    },
    takeRunUsage,
  });
  await expect(
    end({
      runId: "run-fail",
      ownerUserId: "owner",
      agentId: "bot",
      threadId: "thread",
      outcome: "ok",
    }),
  ).rejects.toThrow("ledger down");
  expect(order).toEqual(["record", "revoke"]);
});
