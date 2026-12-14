import { describe, expect, test } from "bun:test";
import {
  costMicroUsd,
  type ModelPrice,
  parseModelsDevPrices,
  priceCall,
} from "../src/usage/prices";
import { RunBudgetExceededError, withRunBudget } from "../src/usage/run-budget";

/**
 * Fixture matching the public models.dev entry for `anthropic/claude-haiku-5-5`:
 * base rates below/at 100,000 input tokens, and 5x long-context rates above 100,000.
 */
const MODELS_DEV_FIXTURE = {
  anthropic: {
    models: {
      "claude-haiku-5-5": {
        cost: {
          input: 0.1,
          output: 0.5,
          cache_read: 0.01,
          cache_write: 0.125,
          tiers: [
            {
              input: 0.5,
              output: 2.5,
              cache_read: 0.05,
              cache_write: 0.625,
              tier: {
                type: "context",
                size: 100_000,
              },
            },
          ],
        },
      },
      "claude-flat": {
        cost: {
          input: 3,
          output: 15,
          cache_read: 0.3,
          cache_write: 3.75,
        },
      },
    },
  },
};

function haikuPrice(): ModelPrice {
  const parsed = parseModelsDevPrices(MODELS_DEV_FIXTURE).find(
    (row) => row.model === "claude-haiku-5-5",
  );
  if (!parsed) throw new Error("missing haiku fixture");
  return {
    ...parsed,
    id: "price-haiku-5-5",
    source: "models.dev",
    effectiveFrom: new Date(0),
  };
}

function flatPrice(): ModelPrice {
  const parsed = parseModelsDevPrices(MODELS_DEV_FIXTURE).find(
    (row) => row.model === "claude-flat",
  );
  if (!parsed) throw new Error("missing flat fixture");
  return {
    ...parsed,
    id: "price-flat",
    source: "models.dev",
    effectiveFrom: new Date(0),
  };
}

function fakeModel(usage: unknown, modelId = "claude-haiku-5-5") {
  const calls: unknown[] = [];
  const model = {
    provider: "anthropic.messages",
    modelId,
    specificationVersion: "v2",
    doGenerate: async (params: unknown) => {
      calls.push(params);
      return { content: [], finishReason: "stop", usage };
    },
  };
  return { model, calls };
}

describe("long-context pricing tiers (#779)", () => {
  test("parseModelsDevPrices parses cost.tiers and preserves models without tiers", () => {
    const rows = parseModelsDevPrices(MODELS_DEV_FIXTURE);
    expect(rows).toHaveLength(2);

    const haiku = rows.find((row) => row.model === "claude-haiku-5-5");
    expect(haiku).toEqual({
      provider: "anthropic",
      model: "claude-haiku-5-5",
      inputMicroUsdPerMillion: 100_000,
      outputMicroUsdPerMillion: 500_000,
      cacheReadMicroUsdPerMillion: 10_000,
      cacheWriteMicroUsdPerMillion: 125_000,
      tiers: [
        {
          type: "context",
          size: 100_000,
          inputMicroUsdPerMillion: 500_000,
          outputMicroUsdPerMillion: 2_500_000,
          cacheReadMicroUsdPerMillion: 50_000,
          cacheWriteMicroUsdPerMillion: 625_000,
        },
      ],
    });

    const flat = rows.find((row) => row.model === "claude-flat");
    if (!flat) throw new Error("missing claude-flat");
    expect(flat.tiers).toBeUndefined();
  });

  test("prices 99,999 input tokens at base rate and 100,001 input tokens at 5x long-context rate", () => {
    const price = haikuPrice();

    // 99,999 plain input + 10,000 output at base:
    // (99,999 * 100,000 + 10,000 * 500,000) / 1,000,000 = 9,999.9 + 5,000 = 15,000 micro-USD
    const shortCall = priceCall(price, {
      inputTokens: 99_999,
      outputTokens: 10_000,
    });
    expect(shortCall).not.toBeNull();
    expect(shortCall?.tier).toBeNull();
    expect(shortCall?.costMicroUsd).toBe(15_000);

    // 100,001 plain input + 10,000 output at 5x tier:
    // (100,001 * 500,000 + 10,000 * 2,500,000) / 1,000,000 = 50,000.5 + 25,000 = 75,001 micro-USD
    const longCall = priceCall(price, {
      inputTokens: 100_001,
      outputTokens: 10_000,
    });
    expect(longCall).not.toBeNull();
    expect(longCall?.tier?.size).toBe(100_000);
    expect(longCall?.costMicroUsd).toBe(75_001);

    // Verify 5x jump on the full call (input + output + cache read + cache write)
    const belowWithCache = costMicroUsd(price, {
      inputTokens: 99_999,
      outputTokens: 2_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 10_000,
    });
    // plain = 9,999; 9,999*0.1 + 80,000*0.01 + 10,000*0.125 + 2,000*0.5 = 999.9 + 800 + 1,250 + 1,000 = 4,050
    expect(belowWithCache).toBe(4_050);

    const aboveWithCache = costMicroUsd(price, {
      inputTokens: 100_001,
      outputTokens: 2_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 10_000,
    });
    // plain = 10,001; 10,001*0.5 + 80,000*0.05 + 10,000*0.625 + 2,000*2.5 = 5,000.5 + 4,000 + 6,250 + 5,000 = 20,251
    expect(aboveWithCache).toBe(20_251);
    expect(aboveWithCache).toBeGreaterThan((belowWithCache ?? 0) * 4.99);
  });

  test("returns null (unpriced, never zero) when input tokens are missing on a tiered model", () => {
    const price = haikuPrice();
    expect(costMicroUsd(price, {})).toBeNull();
    expect(
      costMicroUsd(price, { inputTokens: null, outputTokens: 1_000 }),
    ).toBeNull();
    expect(
      costMicroUsd(price, { inputTokens: undefined, outputTokens: 500 }),
    ).toBeNull();
    expect(
      costMicroUsd(price, {
        inputTokens: 0,
        outputTokens: 500,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBeNull();
  });

  test("per-run spending limit reserves and settles with the long-context tiered rate", async () => {
    const price = haikuPrice();
    // One long-context call: 100,001 plain input + 10,000 output = 75,001 micro-USD.
    // Under the base rate it would have been 15,000 micro-USD and allowed 6+ calls under a 100,000 cap.
    // Under the tiered rate, 75,001 is spent on call 1 and call 2 cannot fit (free 24,999 < estimate 75,001).
    const { model, calls } = fakeModel({
      inputTokens: {
        total: 100_001,
        noCache: 100_001,
        cacheRead: 0,
        cacheWrite: 0,
      },
      outputTokens: { total: 10_000, text: 10_000, reasoning: 0 },
    });
    const guarded = withRunBudget(model, {
      limitMicroUsd: async () => 100_000,
      priceFor: async () => price,
    });

    await guarded.doGenerate({});
    expect(calls).toHaveLength(1);

    await expect(guarded.doGenerate({})).rejects.toBeInstanceOf(
      RunBudgetExceededError,
    );
    expect(calls).toHaveLength(1);
  });

  test("admin price override without tiers continues to win over models.dev tiers", () => {
    const adminOverride: ModelPrice = {
      id: "price-admin-override",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      inputMicroUsdPerMillion: 200_000,
      outputMicroUsdPerMillion: 1_000_000,
      cacheReadMicroUsdPerMillion: 20_000,
      cacheWriteMicroUsdPerMillion: 250_000,
      source: "admin",
      effectiveFrom: new Date(1_000),
    };
    const priced = priceCall(adminOverride, {
      inputTokens: 150_000,
      outputTokens: 10_000,
    });
    // 150,000 * 0.2 + 10,000 * 1.0 = 30,000 + 10,000 = 40,000 (no tier escalation)
    expect(priced?.tier).toBeNull();
    expect(priced?.costMicroUsd).toBe(40_000);
  });

  test("a model without tiers behaves identically to before", () => {
    const price = flatPrice();
    expect(
      costMicroUsd(price, {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBe(18_000_000);
    // Flat model still prices output-only usage when input is 0
    expect(
      costMicroUsd(price, {
        inputTokens: 0,
        outputTokens: 1_000,
      }),
    ).toBe(15_000);
    // Zero input and zero output remains unpriced (null)
    expect(costMicroUsd(price, { inputTokens: 0, outputTokens: 0 })).toBeNull();
  });

  test("parseModelsDevPrices also accepts flat tiers and legacy context_over_200k fallback", () => {
    const rows = parseModelsDevPrices({
      openai: {
        models: {
          "flat-tier-model": {
            cost: {
              input: 1,
              output: 4,
              tiers: [{ type: "context", size: 128_000, input: 2, output: 8 }],
            },
          },
          "legacy-200k-model": {
            cost: {
              input: 2,
              output: 8,
              context_over_200k: { input: 4, output: 16, cache_read: 0.4 },
            },
          },
        },
      },
    });
    const flatTier = rows.find((row) => row.model === "flat-tier-model");
    expect(flatTier?.tiers).toEqual([
      {
        type: "context",
        size: 128_000,
        inputMicroUsdPerMillion: 2_000_000,
        outputMicroUsdPerMillion: 8_000_000,
        cacheReadMicroUsdPerMillion: null,
        cacheWriteMicroUsdPerMillion: null,
      },
    ]);
    const legacy = rows.find((row) => row.model === "legacy-200k-model");
    expect(legacy?.tiers).toEqual([
      {
        type: "context",
        size: 200_000,
        inputMicroUsdPerMillion: 4_000_000,
        outputMicroUsdPerMillion: 16_000_000,
        cacheReadMicroUsdPerMillion: 400_000,
        cacheWriteMicroUsdPerMillion: null,
      },
    ]);
  });
});
