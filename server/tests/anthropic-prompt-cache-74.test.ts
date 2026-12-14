import { describe, expect, test } from "bun:test";
import {
  ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
  effortProviderOptions,
  extractCacheTokenCounts,
  runProviderOptions,
  usesAnthropicProtocol,
} from "../src/agents/provider-options";

describe("Anthropic prompt caching provider options (#799)", () => {
  test("enables automatic prompt caching on direct Anthropic API key requests", () => {
    const options = runProviderOptions({
      provider: "anthropic",
    });

    expect(options).toEqual({
      anthropic: {
        cacheControl: { type: "ephemeral" },
      },
    });
    expect(options?.anthropic?.cacheControl).toEqual(
      ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
    );
  });

  test("preserves effort alongside automatic prompt caching on direct Anthropic requests", () => {
    const options = runProviderOptions({
      provider: "anthropic",
      effort: "high",
    });

    expect(options).toEqual({
      anthropic: {
        effort: "high",
        cacheControl: { type: "ephemeral" },
      },
    });
  });

  test("enables automatic prompt caching on routed accounts using api: 'messages'", () => {
    const withoutEffort = runProviderOptions({
      provider: "openai",
      route: { api: "messages", poolProvider: "anthropic-api" },
    });
    expect(withoutEffort).toEqual({
      anthropic: {
        cacheControl: { type: "ephemeral" },
      },
    });

    const withEffort = runProviderOptions({
      provider: "openai",
      effort: "medium",
      route: { api: "messages", poolProvider: "anthropic-api" },
    });
    expect(withEffort).toEqual({
      anthropic: {
        effort: "medium",
        cacheControl: { type: "ephemeral" },
      },
    });
  });

  test("does NOT add cacheControl or anthropic options to OpenAI requests", () => {
    const plain = runProviderOptions({
      provider: "openai",
    });
    expect(plain).toBeUndefined();

    const withEffort = runProviderOptions({
      provider: "openai",
      effort: "high",
    });
    expect(withEffort).toEqual({
      openai: { reasoningEffort: "high" },
    });
    expect(withEffort).not.toHaveProperty("anthropic");
    expect(withEffort?.openai).not.toHaveProperty("cacheControl");
  });

  test("leaves OpenAI Codex, DeepSeek, and other non-Anthropic routed providers unchanged", () => {
    const codex = runProviderOptions({
      provider: "anthropic", // even if deployment fallback is anthropic, route.api governs
      effort: "high",
      route: { api: "responses", poolProvider: "openai-codex" },
    });
    expect(codex).toEqual({
      openai: {
        reasoningEffort: "high",
        store: false,
        reasoningSummary: "auto",
        include: ["reasoning.encrypted_content"],
      },
    });
    expect(codex).not.toHaveProperty("anthropic");

    const deepseek = runProviderOptions({
      provider: "anthropic",
      effort: "max",
      route: { api: "chat", poolProvider: "deepseek" },
    });
    expect(deepseek).toEqual({
      deepseek: { reasoningEffort: "max" },
    });
    expect(deepseek).not.toHaveProperty("anthropic");

    const gemini = runProviderOptions({
      provider: "openai",
      route: { api: "chat", poolProvider: "google" },
    });
    expect(gemini).toBeUndefined();

    expect(
      usesAnthropicProtocol({
        provider: "anthropic",
        route: { api: "chat", poolProvider: "deepseek" },
      }),
    ).toBe(false);
    expect(
      effortProviderOptions({
        provider: "anthropic",
        effort: "max",
        route: { api: "chat", poolProvider: "deepseek" },
      }),
    ).toEqual({ deepseek: { reasoningEffort: "max" } });
  });

  test("extracts cache_read_tokens and cache_write_tokens across AI SDK v3/v6, AG-UI, and raw Anthropic usage shapes", () => {
    // @ai-sdk/provider v3 LanguageModelV3Usage (used by @ai-sdk/anthropic@3.0.x)
    expect(
      extractCacheTokenCounts({
        inputTokens: {
          total: 12_000,
          noCache: 500,
          cacheRead: 10_000,
          cacheWrite: 1_500,
        },
        outputTokens: { total: 300 },
      }),
    ).toEqual({
      cacheReadTokens: 10_000,
      cacheWriteTokens: 1_500,
    });

    // AI SDK v6 LanguageModelUsage.inputTokenDetails
    expect(
      extractCacheTokenCounts({
        inputTokens: 12_000,
        outputTokens: 300,
        inputTokenDetails: {
          cacheReadTokens: 9_800,
          cacheWriteTokens: 200,
        },
      }),
    ).toEqual({
      cacheReadTokens: 9_800,
      cacheWriteTokens: 200,
    });

    // @ag-ui/core TokenUsage
    expect(
      extractCacheTokenCounts({
        inputTokens: 8_000,
        outputTokens: 250,
        cachedInputTokens: 7_200,
        cacheWriteInputTokens: 400,
      }),
    ).toEqual({
      cacheReadTokens: 7_200,
      cacheWriteTokens: 400,
    });

    // Raw Anthropic Messages API response usage
    expect(
      extractCacheTokenCounts({
        input_tokens: 400,
        output_tokens: 150,
        cache_read_input_tokens: 6_500,
        cache_creation_input_tokens: 1_100,
      }),
    ).toEqual({
      cacheReadTokens: 6_500,
      cacheWriteTokens: 1_100,
    });

    // Empty / non-cache usage
    expect(extractCacheTokenCounts({ inputTokens: 100 })).toEqual({});
    expect(extractCacheTokenCounts(null)).toEqual({});
  });
});
