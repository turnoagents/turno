import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBotRouter,
  PROXY_POOL_PROVIDER,
} from "../src/model-accounts/bot-routing";
import {
  createProfileProxySupervisor,
  PROXY_UPSTREAMS,
  type ProxyProcess,
} from "../src/model-accounts/profile-proxy";
import { PROXY_API } from "../src/model-accounts/provider-routes";

describe("the proxy serves three API shapes", () => {
  test("every upstream has exactly one runnable protocol, and every protocol an upstream", () => {
    expect(Object.keys(PROXY_API).sort()).toEqual(
      Object.keys(PROXY_UPSTREAMS).sort(),
    );
    expect(PROXY_API["openai-codex"]).toBe("responses");
    expect(PROXY_API.minimax).toBeUndefined();
    expect(PROXY_API["minimax-oauth"]).toBe("messages");
    expect(PROXY_API.anthropic).toBe("messages");
    expect(PROXY_API.zai).toBe("chat");
    expect(PROXY_API.nous).toBe("chat");
    expect(PROXY_API["qwen-oauth"]).toBe("chat");
    expect(PROXY_API.commandcode).toBe("chat");
    expect(PROXY_API["commandcode-anthropic"]).toBeUndefined();
  });

  test("every served provider has an https endpoint, and the three new ones are on the list", () => {
    for (const url of Object.values(PROXY_UPSTREAMS))
      expect(url.startsWith("https://")).toBe(true);
    expect(PROXY_UPSTREAMS.anthropic).toBe("https://api.anthropic.com/v1");
    expect(PROXY_UPSTREAMS["opencode-go"]).toBe(
      "https://opencode.ai/zen/go/v1",
    );
    expect(PROXY_UPSTREAMS["openai-codex"]).toBe(
      "https://chatgpt.com/backend-api/codex",
    );
    // #279: the CommandCode key speaks the OpenAI-compatible chat line on this base.
    expect(PROXY_UPSTREAMS.commandcode).toBe(
      "https://api.commandcode.ai/provider/v1",
    );
  });

  test("an Anthropic Bot gets the proxy's root, because the SDK adds /v1/messages itself", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-protocols-"));
    try {
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: async (): Promise<ProxyProcess> => ({
          port: 4720,
          kill: () => {},
          exited: new Promise(() => {}),
        }),
      });
      const handle = await supervisor.ensure(
        "person:alice",
        join(dir, "alice"),
      );
      expect(handle.baseUrlFor("anthropic")).toBe(
        "http://127.0.0.1:4720/p/anthropic",
      );
      expect(handle.baseUrlFor("anthropic", "bot-1")).toBe(
        "http://127.0.0.1:4720/p/anthropic/b/bot-1",
      );
      expect(handle.baseUrlFor("openai-api", "bot-1")).toBe(
        "http://127.0.0.1:4720/p/openai-api/b/bot-1/v1",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an Anthropic Bot with an Anthropic key on its owner's list routes through the owner's proxy", async () => {
    const proxied: string[] = [];
    const router = createBotRouter({
      store: { list: async () => [{ provider: "anthropic" }] },
      proxyFor: async (scope, poolProvider, botId) => {
        proxied.push(`${scope.kind}|${poolProvider}|${botId}`);
        return {
          baseUrl: `http://127.0.0.1:4720/p/${poolProvider}/b/${botId}`,
          token: "t",
        };
      },
      audit: async () => {},
    });
    const route = await router.resolve({
      botId: "bot-9",
      ownerUserId: "alice",
      provider: "anthropic",
    });
    expect(route).toMatchObject({
      poolProvider: "anthropic",
      reason: "owner_account",
    });
    expect(PROXY_POOL_PROVIDER.anthropic).toBe("anthropic");
    expect(proxied).toEqual(["person|anthropic|bot-9"]);
  });
});
