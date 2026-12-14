/**
 * #348 adversarial review — the budget race.
 *
 * The per-run guard asks `spent >= ceiling` before each request and adds the cost only when the
 * answer finishes. Two model requests that leave together therefore both see the same `spent` and
 * both are paid for; a run can cross its ceiling by as many concurrent requests as it can start.
 *
 * The brief asks for the race explicitly ("chamadas em paralelo na mesma conversa"). This is a
 * strict expected-failure: it passes while the hole exists and fails the day somebody makes the
 * guard reserve the next request before it leaves. When that happens, promote this test to a
 * normal one.
 *
 * Severity: P2 — needs a model/runtime that issues parallel calls inside one run (subagents do, and
 * the tool description tells the model to call them together); the overshoot is bounded by the
 * concurrency, not by the ceiling.
 */
import { expect, test } from "bun:test";
import type { ModelPrice } from "../src/usage/prices";
import { withRunBudget } from "../src/usage/run-budget";

const PRICE: ModelPrice = {
  id: "review",
  provider: "test",
  model: "m",
  inputMicroUsdPerMillion: 1_000_000,
  outputMicroUsdPerMillion: 0,
  cacheReadMicroUsdPerMillion: null,
  cacheWriteMicroUsdPerMillion: null,
  source: "admin",
  effectiveFrom: new Date(0),
};

function fakeModel(usage: unknown) {
  const calls: unknown[] = [];
  return {
    calls,
    model: {
      provider: "test",
      modelId: "m",
      specificationVersion: "v2",
      doStream: async (params: unknown) => {
        calls.push(params);
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "text-delta", delta: "ok" });
              controller.enqueue({ type: "finish", usage });
              controller.close();
            },
          }),
        };
      },
    },
  };
}

async function drain(stream: ReadableStream<unknown>) {
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) break;
  }
}

const usage = {
  inputTokens: { total: 60, noCache: 60, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

test("dois pedidos simultâneos não podem passar do teto do run", async () => {
  const { model, calls } = fakeModel(usage);
  const guarded = withRunBudget(model, {
    limitMicroUsd: async () => 100,
    priceFor: async () => PRICE,
  });

  const [first, second] = await Promise.allSettled([
    guarded.doStream({}),
    guarded.doStream({}),
  ]);
  if (first.status === "fulfilled")
    await drain(first.value.stream as ReadableStream<unknown>);
  if (second.status === "fulfilled")
    await drain(second.value.stream as ReadableStream<unknown>);

  // 2 × 60 micro-dollars against a 100 ceiling: only one request may leave.
  expect(calls).toHaveLength(1);
});
