import { expect, test } from "bun:test";
import { testProviderKey } from "../src/model-settings/providers";

test("a provider error cannot echo the supplied key", async () => {
  const key = "secret-test-key";
  const result = await testProviderKey("openai", key, "test", {
    fetch: async () =>
      new Response(`insufficient_quota ${key}`, { status: 402 }),
  });
  expect(result.outcome).toBe("no_balance");
  expect(JSON.stringify(result)).not.toContain(key);
});

test("a provider server failure is unavailable, not an invalid key", async () => {
  const result = await testProviderKey("openai", "key", "test", {
    fetch: async () => new Response("unavailable", { status: 503 }),
  });
  expect(result.outcome).toBe("unreachable");
});
