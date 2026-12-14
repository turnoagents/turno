import { describe, expect, test } from "bun:test";
import { contextBudget, parseCapabilities } from "../src/model-catalogue";

describe("model context budgets", () => {
  test("models.dev's context and output limits are read", () => {
    const found = parseCapabilities({
      deepseek: {
        models: {
          "deepseek-v4-flash": {
            name: "DeepSeek V4 Flash",
            limit: { context: 128_000, output: 8_192 },
          },
        },
      },
    });
    expect(found.get("deepseek/deepseek-v4-flash")).toMatchObject({
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
    });
  });

  test("known providers get their known window, and unknown ones 64k/8k", () => {
    expect(contextBudget("deepseek", "deepseek-v4")).toEqual({
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
    });
    expect(contextBudget("anthropic", "claude-sonnet-4-6")).toEqual({
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
    });
    expect(contextBudget("openai", "gpt-6.1-sol")).toEqual({
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    });
    expect(contextBudget("google", "gemini-3-pro")).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 65_536,
    });
    expect(contextBudget("commandcode", "deepseek-chat")).toEqual({
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
    });
    expect(contextBudget("unknown", "mystery-model")).toEqual({
      contextWindow: 64_000,
      maxOutputTokens: 8_192,
    });
  });

  test("a catalogue value wins over the provider fallback", () => {
    expect(
      contextBudget("openai", "gpt-6.1-sol", {
        contextWindow: 272_000,
        maxOutputTokens: 32_000,
      }),
    ).toEqual({ contextWindow: 272_000, maxOutputTokens: 32_000 });
  });
});
