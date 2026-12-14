/**
 * #348 r2 adversarial review — a failed model call keeps its reservation.
 *
 * `before()` reserves the ceiling before `base.doStream` is called, and only `wrapStream` settles it.
 * If `doStream` throws (network error, 5xx the provider retries), the reservation is never released:
 * the retry sees `free = 0` and is refused with a spending-limit error even though nothing was
 * spent. A $1 run loses the whole $1 to a failed first request.
 *
 * Severity: P2 — a transient provider failure becomes a false spending refusal, and the run cannot
 * retry even though the provider charged nothing.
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

async function drain(stream: ReadableStream<unknown>) {
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) break;
  }
}

test("uma chamada que falhou não pode consumir a reserva do teto", async () => {
  let attempts = 0;
  const model = {
    provider: "test",
    modelId: "m",
    specificationVersion: "v2",
    doStream: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("network");
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "finish", usage });
            controller.close();
          },
        }),
      };
    },
  };
  const guarded = withRunBudget(model, {
    limitMicroUsd: async () => 100,
    priceFor: async () => PRICE,
  });

  await expect(guarded.doStream({})).rejects.toThrow(/network/);
  // The failed attempt cost nothing; the retry must leave.
  const retry = await guarded.doStream({});
  await drain(retry.stream as ReadableStream<unknown>);
  expect(attempts).toBe(2);
});
