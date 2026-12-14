import { describe, expect, test } from "bun:test";
import { validateAccountKey } from "../src/model-accounts/validation";

describe("authenticated key validation", () => {
  for (const provider of [
    "openai-api",
    "openrouter",
    "anthropic",
    "deepseek",
    "gemini",
    "xai",
    "zai",
    "minimax",
    "opencode-go",
  ]) {
    for (const [status, expected] of [
      [200, "ok"],
      [401, "invalid"],
      [402, "no_balance"],
      [503, "unreachable"],
    ] as const) {
      test(`${provider} maps ${status}`, async () => {
        let calls = 0;
        const request = (async () =>
          new Response(null, {
            status: ++calls === 1 ? 401 : status,
          })) as typeof fetch;
        expect(await validateAccountKey(provider, "test-secret", request)).toBe(
          expected,
        );
      });
    }
  }
  test("will not send a key to a public endpoint", async () => {
    let calls = 0;
    const request = (async () => {
      calls++;
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    expect(await validateAccountKey("openrouter", "test-secret", request)).toBe(
      "unreachable",
    );
    expect(calls).toBe(1);
  });
  test("network errors are sanitized", async () => {
    const request = (async () => {
      throw new Error("test-secret");
    }) as typeof fetch;
    expect(await validateAccountKey("openrouter", "test-secret", request)).toBe(
      "unreachable",
    );
  });
});
