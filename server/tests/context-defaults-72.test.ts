import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONTEXT_DEFAULTS,
  resolveContextBudget,
} from "../src/conversation/context-defaults";
import {
  CONTEXT_DEFAULTS as FIT_DEFAULTS,
  resolveContextBudget as fitResolveContextBudget,
} from "../src/conversation/context-fit";

describe("shared CONTEXT_DEFAULTS table (#799)", () => {
  test("context-fit and context-defaults export the exact same table reference and unchanged values", () => {
    expect(FIT_DEFAULTS).toBe(CONTEXT_DEFAULTS);
    expect(CONTEXT_DEFAULTS).toEqual({
      anthropic: { contextWindow: 200_000, maxOutputTokens: 64_000 },
      anthropicOpus: { contextWindow: 400_000, maxOutputTokens: 64_000 },
      openai: { contextWindow: 128_000, maxOutputTokens: 16_384 },
      google: { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
      deepseek: { contextWindow: 128_000, maxOutputTokens: 8_192 },
      commandcode: { contextWindow: 128_000, maxOutputTokens: 32_768 },
      xai: { contextWindow: 256_000, maxOutputTokens: 16_384 },
      unknown: { contextWindow: 64_000, maxOutputTokens: 8_192 },
    });
  });

  test("context-fit and context-defaults resolveContextBudget agree on every provider with unchanged values", () => {
    const cases: Array<
      [
        string | undefined,
        string,
        { contextWindow: number; maxOutputTokens: number },
      ]
    > = [
      [
        "anthropic",
        "claude-sonnet-4-6",
        { contextWindow: 200_000, maxOutputTokens: 64_000 },
      ],
      [
        "anthropic",
        "claude-opus-4-6",
        { contextWindow: 400_000, maxOutputTokens: 64_000 },
      ],
      [
        "openai",
        "gpt-5.4",
        { contextWindow: 128_000, maxOutputTokens: 16_384 },
      ],
      [
        "google",
        "gemini-2.5-pro",
        { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
      ],
      [
        "deepseek",
        "deepseek-chat",
        { contextWindow: 128_000, maxOutputTokens: 8_192 },
      ],
      [
        "commandcode",
        "custom-model",
        { contextWindow: 128_000, maxOutputTokens: 32_768 },
      ],
      ["xai", "grok-4", { contextWindow: 256_000, maxOutputTokens: 16_384 }],
      [
        undefined,
        "mystery-model",
        { contextWindow: 64_000, maxOutputTokens: 8_192 },
      ],
    ];

    for (const [provider, model, expected] of cases) {
      expect(fitResolveContextBudget(provider, model)).toEqual(expected);
      expect(resolveContextBudget(provider, model)).toEqual(expected);
    }
  });

  test("catalogue capability override still wins over provider defaults", () => {
    expect(
      resolveContextBudget("anthropic", "claude-opus-4-6", {
        contextWindow: 1_000_000,
        maxOutputTokens: 128_000,
      }),
    ).toEqual({
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
    });
  });

  test("model-catalogue imports the shared table and has no duplicate CONTEXT_DEFAULTS", () => {
    const source = readFileSync(
      join(import.meta.dir, "../src/model-catalogue.ts"),
      "utf8",
    );
    expect(source).toContain('from "./conversation/context-defaults"');
    expect(source).not.toContain("const CONTEXT_DEFAULTS");
    expect(source).toContain(
      "return resolveContextBudget(provider, model, capability);",
    );
  });
});
