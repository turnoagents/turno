/**
 * #348 adversarial review — the price lookup uses the API surface, not the vendor.
 *
 * The AI SDK names the model object `openai.chat` (Chat Completions) or `openai.responses`; the
 * models.dev snapshot, which is what a fresh deployment prices with, is keyed `openai`. The guard
 * asks `priceFor(provider, model)` with the SDK's name, gets null, and "an unknown price is never a
 * reason to stop somebody's work" — so the ceiling is silently off for every call on that surface.
 *
 * Reproduced in the app: a call row said `openai.chat`, the price table said `openai`, and the run
 * with a US$ 0.003 ceiling ran to the end.
 *
 * Severity: P1 — same class as the deployment-key hole: the cap does nothing where the price key
 * and the reported provider differ, which is the normal OpenAI path.
 */
import { expect, test } from "bun:test";
import type { ModelPrice } from "../src/usage/prices";
import { withRunBudget } from "../src/usage/run-budget";

const PRICE: ModelPrice = {
  id: "review",
  provider: "openai",
  model: "gpt-6-luna",
  inputMicroUsdPerMillion: 1_000_000,
  outputMicroUsdPerMillion: 0,
  cacheReadMicroUsdPerMillion: null,
  cacheWriteMicroUsdPerMillion: null,
  source: "models.dev",
  effectiveFrom: new Date(0),
};

const usage = {
  inputTokens: { total: 60, noCache: 60, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

function fakeModel() {
  const calls: unknown[] = [];
  return {
    calls,
    provider: "openai.chat",
    modelId: "gpt-6-luna",
    specificationVersion: "v2",
    doStream: async (params: unknown) => {
      calls.push(params);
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
}

async function drain(stream: ReadableStream<unknown>) {
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) break;
  }
}

test("o preço do fornecedor vale para a superfície openai.chat", async () => {
  const model = fakeModel();
  const asked: string[] = [];
  const guarded = withRunBudget(model, {
    limitMicroUsd: async () => 100,
    priceFor: async (provider, name) => {
      asked.push(provider);
      // The production store tries the exact surface, then the vendor (`priceStore.latest`).
      return (provider === "openai.chat" || provider === "openai") &&
        name === "gpt-6-luna"
        ? PRICE
        : null;
    },
  });

  const first = await guarded.doStream({});
  await drain(first.stream as ReadableStream<unknown>);
  // The first call cost 60; another like it does not fit under 100.
  await expect(guarded.doStream({})).rejects.toThrow(/spending limit/);
  expect(asked).toEqual(["openai.chat"]);
  expect(model.calls).toHaveLength(1);
});

test("preço desconhecido com teto ligado recusa antes de gastar", async () => {
  const model = fakeModel();
  const guarded = withRunBudget(model, {
    limitMicroUsd: async () => 100,
    priceFor: async () => null,
  });
  await expect(guarded.doStream({})).rejects.toThrow(
    /preço do modelo|price of model/,
  );
  expect(model.calls).toHaveLength(0);
});
