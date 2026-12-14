import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type {
  createModelAccountsPool,
  Scope,
} from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";
import {
  groupProviders,
  type KeyProviderInfo,
  vendorOf,
} from "../src/model-accounts/vendors";

const hermesKeyProviders: KeyProviderInfo[] = [
  {
    id: "openai-api",
    label: "OpenAI API",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  { id: "xai", label: "xAI", keyUrl: "https://console.x.ai" },
  {
    id: "gemini",
    label: "Gemini",
    keyUrl: "https://aistudio.google.com/app/apikey",
  },
  { id: "minimax", label: "MiniMax", keyUrl: null },
  {
    id: "anthropic",
    label: "Anthropic",
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    keyUrl: "https://openrouter.ai/keys",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    keyUrl: "https://platform.deepseek.com",
  },
];

describe("provider vendors", () => {
  test("seven vendors carry a subscription path, each id appears once", () => {
    const items = groupProviders(hermesKeyProviders);
    const vendors = items.map((item) => item.vendor);
    expect(new Set(vendors).size).toBe(vendors.length);
    const withSubscription = items.filter((item) => item.acceptsSubscription);
    expect(withSubscription.map((item) => item.vendor).sort()).toEqual([
      "anthropic",
      "gemini",
      "minimax",
      "nous",
      "openai",
      "qwen",
      "xai",
    ]);
    /*
     * One id per vendor, with ONE exception that is the point of the new Claude row: a vendor whose
     * plan and key are the same provider id (anthropic) lists that id twice, once as its key path and
     * once as its plan path. The route decides by `type`, so the two never collide: a key post says
     * `api_key` and the plan start is a subscription session whose provider is the same string.
     */
    const ids = items
      .flatMap((item) => [item.keyProvider, item.subscriptionProvider])
      .filter(Boolean);
    const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
    expect([...new Set(repeated)]).toEqual(["anthropic"]);
  });

  test("each subscription vendor pairs its key provider with its subscription provider", () => {
    const byVendor = new Map(
      groupProviders(hermesKeyProviders).map((item) => [item.vendor, item]),
    );
    expect(byVendor.get("openai")).toMatchObject({
      label: "ChatGPT / OpenAI",
      keyProvider: "openai-api",
      subscriptionProvider: "openai-codex",
      acceptsSubscription: true,
    });
    expect(byVendor.get("xai")).toMatchObject({
      keyProvider: "xai",
      subscriptionProvider: "xai-oauth",
      acceptsSubscription: true,
    });
    expect(byVendor.get("minimax")).toMatchObject({
      keyProvider: "minimax",
      subscriptionProvider: "minimax-oauth",
      acceptsSubscription: true,
    });
    // Gemini's plan is not relayed through Hermes: it uses the official Antigravity CLI, like
    // Claude's uses Claude Code, so the id must never appear in SUBSCRIPTION_PROVIDERS.
    expect(byVendor.get("gemini")).toMatchObject({
      keyProvider: "gemini",
      subscriptionProvider: "antigravity-plan",
      acceptsSubscription: true,
    });
  });

  test("Claude is one vendor with both a key and a plan path", () => {
    // CEO, 13/11 (DECISOES, 13/11 noite, second entry): the plan sign-in is the same relay as
    // ChatGPT's, with the provider's policy risk registered and accepted by him.
    const claude = groupProviders(hermesKeyProviders).find(
      (item) => item.vendor === "anthropic",
    );
    expect(claude).toMatchObject({
      keyProvider: "anthropic",
      subscriptionProvider: "anthropic",
      acceptsSubscription: true,
    });
  });

  test("a subscription-only vendor is still listed when Hermes lists no key for it", () => {
    const items = groupProviders([]);
    const openai = items.find((item) => item.vendor === "openai");
    expect(openai).toMatchObject({
      keyProvider: null,
      subscriptionProvider: "openai-codex",
      acceptsSubscription: true,
      perPersonKey: false,
    });
    expect(items.filter((item) => item.acceptsSubscription)).toHaveLength(7);
  });

  test("a provider no vendor claims becomes its own vendor, once", () => {
    const items = groupProviders([
      { id: "deepseek", label: "DeepSeek", keyUrl: null },
      { id: "deepseek", label: "DeepSeek again", keyUrl: null },
    ]);
    const deepseek = items.filter((item) => item.vendor === "deepseek");
    expect(deepseek).toHaveLength(1);
    expect(deepseek[0]).toMatchObject({
      keyProvider: "deepseek",
      acceptsSubscription: false,
    });
  });

  test("an account's real provider maps to its vendor", () => {
    expect(vendorOf("openai-api")).toBe("openai");
    expect(vendorOf("openai-codex")).toBe("openai");
    expect(vendorOf("xai-oauth")).toBe("xai");
    expect(vendorOf("minimax")).toBe("minimax");
    expect(vendorOf("anthropic")).toBe("anthropic");
    expect(vendorOf("gemini")).toBe("gemini");
    // A plan account belongs to the Gemini card, even though its provider is the CLI's id.
    expect(vendorOf("antigravity-plan")).toBe("gemini");
    expect(vendorOf("deepseek")).toBe("deepseek");
  });
});

describe("provider routes use vendors", () => {
  function fixture(
    overrides: Partial<Parameters<typeof createModelAccountsRoutes>[0]> = {},
  ) {
    const pool = {
      invoke: async (_scope: Scope, _provider: string, op: string) => {
        if (op === "providers") return { providers: hermesKeyProviders };
        return { accounts: [], strategy: "fill_first", createdId: null };
      },
    } as unknown as ReturnType<typeof createModelAccountsPool>;
    const store = {
      list: async () => [],
      get: async () => null,
      strategies: async () => new Map(),
      setStrategy: async () => ({}),
    } as unknown as ModelAccountStore;
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      c,
      next,
    ) => {
      c.set("actor", {
        id: "alice",
        email: "alice@example.test",
        role: "user",
      });
      await next();
    };
    return createModelAccountsRoutes({
      pool,
      store,
      requireUser,
      company: false,
      personalEnabled: () => true,
      ...overrides,
    });
  }

  test("GET /providers lists one item per vendor, and Claude now has a subscription", async () => {
    const res = await fixture().request("/providers");
    const body = await res.json();
    const vendors = body.providers.map(
      (item: { vendor: string }) => item.vendor,
    );
    expect(new Set(vendors).size).toBe(vendors.length);
    const subscription = body.providers.filter(
      (item: { acceptsSubscription: boolean }) => item.acceptsSubscription,
    );
    expect(
      subscription.map((item: { vendor: string }) => item.vendor).sort(),
    ).toEqual([
      "anthropic",
      "gemini",
      "minimax",
      "nous",
      "openai",
      "qwen",
      "xai",
    ]);
    // CEO, 13/11: Claude's plan sign-in is offered like ChatGPT's (DECISOES, 13/11 noite).
    expect(
      body.providers.find(
        (item: { vendor: string }) => item.vendor === "anthropic",
      ),
    ).toMatchObject({
      acceptsSubscription: true,
      available: true,
      keyProvider: "anthropic",
      subscriptionProvider: "anthropic",
    });
    // Gemini keeps its key path and gains the Google AI Pro/Ultra plan (CEO, 04/12).
    expect(
      body.providers.find(
        (item: { vendor: string }) => item.vendor === "gemini",
      ),
    ).toMatchObject({
      acceptsSubscription: true,
      available: true,
      keyProvider: "gemini",
      subscriptionProvider: "antigravity-plan",
    });
    for (const item of body.providers)
      expect(typeof item.acceptsSubscription).toBe("boolean");
  });

  /*
   * The CEO's report: My AI offered no way to add a ChatGPT or Claude plan. The list is built from
   * Hermes' key providers, and the plan option came from `intelligence` — false on a postgres
   * deployment, which is every desktop install. The logins are Hermes' now, so a deployment says
   * `subscriptions` and a desktop install answers true.
   */
  test("a deployment that runs Hermes offers the plan login, postgres or not", async () => {
    const body = await (
      await fixture({ subscriptions: () => true }).request("/providers")
    ).json();
    const plans = body.providers
      .filter(
        (item: { acceptsSubscription: boolean }) => item.acceptsSubscription,
      )
      .map((item: { vendor: string }) => item.vendor)
      .sort();
    expect(plans).toEqual([
      "anthropic",
      "gemini",
      "minimax",
      "nous",
      "openai",
      "qwen",
      "xai",
    ]);

    // And a deployment that says otherwise shows only the key path, as before.
    const offBody = await (
      await fixture({ subscriptions: () => false }).request("/providers")
    ).json();
    expect(
      offBody.providers.filter(
        (item: { acceptsSubscription: boolean }) => item.acceptsSubscription,
      ),
    ).toEqual([]);
  });

  test("a subscription id cannot take an API key, but a strategy may target its pool", async () => {
    const app = fixture();
    const refused = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai-codex",
        type: "api_key",
        label: "Chave",
        apiKey: "fake-key",
      }),
    });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      error: "provider_unavailable",
    });
    const strategy = await app.request("/strategy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai-codex",
        strategy: "round_robin",
      }),
    });
    expect(strategy.status).toBe(200);
  });
});

test("a postgres deployment offers no subscription path, only keys", () => {
  const items = groupProviders(hermesKeyProviders, false);
  expect(items.some((item) => item.acceptsSubscription)).toBe(false);
  expect(items.every((item) => item.subscriptionProvider === null)).toBe(true);
});
