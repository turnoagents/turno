import { describe, expect, test } from "bun:test";
import { createBotRouter } from "../src/model-accounts/bot-routing";
import type { Scope } from "../src/model-accounts/pool";

describe("a proxy that comes back on another address", () => {
  test("is reported once per move, so the scope's profiles are provisioned again", async () => {
    const moved: string[] = [];
    let port = 4711;
    const router = createBotRouter({
      store: { list: async () => [{ provider: "openai-api" }] },
      proxyFor: async (_scope: Scope, poolProvider: string, botId: string) => ({
        baseUrl: `http://127.0.0.1:${port}/p/${poolProvider}/b/${botId}/v1`,
        token: "t",
      }),
      audit: async () => {},
      onProxyMoved: (scope) =>
        moved.push(scope.kind === "company" ? "company" : scope.userId),
    });
    await router.resolve({
      botId: "bot-1",
      ownerUserId: "alice",
      provider: "openai",
    });
    await router.resolve({
      botId: "bot-2",
      ownerUserId: "alice",
      provider: "openai",
    });
    expect(moved).toEqual([]);
    port = 4712;
    await router.resolve({
      botId: "bot-1",
      ownerUserId: "alice",
      provider: "openai",
    });
    await router.resolve({
      botId: "bot-2",
      ownerUserId: "alice",
      provider: "openai",
    });
    expect(moved).toEqual(["alice"]);
  });
});
