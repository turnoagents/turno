/**
 * #348 adversarial review — the guard fails open when the ceiling cannot be read.
 *
 * `withRunBudget` caches the limit with `.catch(() => null)`. A database error while reading the
 * agent's budget is therefore read as "this Bot has no ceiling", and the run keeps spending. The
 * admission check at the start fails closed, but it runs once; the mid-run guard is the only thing
 * between the run and its ceiling, and it chooses "unlimited" when it cannot know.
 *
 * Severity: P2 — a transient database failure during a long tool loop silently disables the cap
 * for that run. It is not remotely triggerable, but a spending control must fail closed.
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

const usage = {
  inputTokens: { total: 60, noCache: 60, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

function fakeModel() {
  return {
    provider: "test",
    modelId: "m",
    specificationVersion: "v2",
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "finish", usage });
          controller.close();
        },
      }),
    }),
  };
}

test("falha ao ler o teto não pode virar 'sem teto'", async () => {
  const model = fakeModel();
  const guarded = withRunBudget(model, {
    limitMicroUsd: async () => {
      throw new Error("database is down");
    },
    priceFor: async () => PRICE,
  });

  // A spending guard that cannot read its ceiling refuses before spending anything.
  await expect(guarded.doStream({})).rejects.toThrow(
    /não consegui conferir|couldn't check/i,
  );
});
