import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { credentials, users } from "../src/db/schema";
import type { ModelCatalogueReader } from "../src/model-catalogue";
import { testProviderKey } from "../src/model-settings/providers";
import { createModelSettingsRoutes } from "../src/model-settings/routes";
import { createModelSettingsStore } from "../src/model-settings/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `model-settings-${randomUUID()}`;
const ada = `${prefix}-ada`;
const grace = `${prefix}-grace`;
const encryptionKey = Buffer.alloc(32, 9).toString("base64");
const credentialStore = createCredentialStore(database);
const store = createModelSettingsStore({
  database,
  credentials: credentialStore,
  encryptionKey,
});

const catalogue: ModelCatalogueReader = {
  read: async () => ({
    provider: "openai",
    source: "openai",
    exposure: "all",
    default: "gpt-test",
    models: [
      { id: "gpt-test", label: "GPT Test", tier: "current", isNew: true },
    ],
    choosable: true,
    usable: true,
  }),
  available: async () => ({
    provider: "openai",
    source: "openai",
    exposure: "all",
    default: "gpt-test",
    models: [
      { id: "gpt-test", label: "GPT Test", tier: "current", isNew: true },
    ],
    listed: true,
  }),
  choose: async () => ({ model: "gpt-test", listed: true }),
  allows: async () => true,
  effortsFor: async () => [],
};

function appFor(
  userId: string,
  options: { byok?: boolean; fetch?: typeof fetch } = {},
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", {
      id: userId,
      email: `${userId}@example.test`,
      role: "user",
    });
    await next();
  });
  app.route(
    "/",
    createModelSettingsRoutes({
      store,
      requireUser: async (_context, next) => {
        await next();
      },
      deployment: () => ({ provider: "openai", defaultModel: "gpt-test" }),
      deploymentKeyConfigured: async () => true,
      catalogue,
      byokEnabled: () => options.byok ?? true,
      environment: {},
      fetch:
        options.fetch ??
        (async () =>
          Response.json({ data: [{ id: "gpt-test" }, { id: "gpt-other" }] })),
    }),
  );
  return app;
}

beforeAll(async () => {
  await database.insert(users).values([
    { id: ada, email: `${ada}@example.test` },
    { id: grace, email: `${grace}@example.test` },
  ]);
});

afterAll(async () => {
  await database
    .delete(credentials)
    .where(inArray(credentials.keyId, [`user:${ada}`, `user:${grace}`]));
  await database
    .delete(credentials)
    .where(eq(credentials.keyId, `user:${ada}`));
  await database.delete(users).where(inArray(users.id, [ada, grace]));
});

// Registered after the cleanup above, so it runs last and the rows are gone before the pool is.
afterAll(async () => {
  await database.$client.close();
});

describe("the person's own model", () => {
  test("two people keep different providers, models and keys", async () => {
    await store.save(ada, {
      provider: "openai",
      model: "gpt-test",
      apiKey: "ada-openai-key",
    });
    await store.save(grace, {
      provider: "anthropic",
      model: "claude-test",
      apiKey: "grace-anthropic-key",
    });

    expect((await store.read(ada))?.provider).toBe("openai");
    expect((await store.read(grace))?.provider).toBe("anthropic");
    expect(await store.keyFor(ada)).toBe("ada-openai-key");
    expect(await store.keyFor(grace)).toBe("grace-anthropic-key");
    expect(await store.keyFor(ada)).not.toBe(await store.keyFor(grace));
  });

  test("the route saves without echoing the key and reports a no-balance answer as 402", async () => {
    const app = appFor(ada);
    const saved = await app.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "ada-second-key",
      }),
    });
    expect(saved.status).toBe(200);
    const body = await saved.text();
    expect(body).not.toContain("ada-second-key");
    expect(JSON.parse(body)).toMatchObject({
      provider: "openai",
      model: "gpt-test",
      source: "you",
      appliesTo: "new-runs",
    });

    const broke = appFor(ada, {
      fetch: async () =>
        new Response('{"error":{"type":"insufficient_quota"}}', {
          status: 429,
        }),
    });
    const refused = await broke.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "no-credit-key",
      }),
    });
    expect(refused.status).toBe(402);
    await expect(refused.json()).resolves.toMatchObject({
      error: "insufficient_quota",
    });
  });

  test("an invalid key is 400 and a model the provider does not list is 422", async () => {
    const invalid = appFor(ada, {
      fetch: async () => new Response("", { status: 401 }),
    });
    const refused = await invalid.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "wrong",
      }),
    });
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toEqual({
      error: "invalid_api_key",
    });

    const missing = appFor(ada, {
      fetch: async () => Response.json({ data: [{ id: "gpt-test" }] }),
    });
    const notListed = await missing.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-retired",
        apiKey: "key",
      }),
    });
    expect(notListed.status).toBe(422);
    await expect(notListed.json()).resolves.toMatchObject({
      error: "model_not_available",
    });
  });

  test("BYOK off refuses a save and marks every provider as not per-person", async () => {
    const app = appFor(ada, { byok: false });
    const refused = await app.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "key",
      }),
    });
    expect(refused.status).toBe(403);

    const providers = await app.request("/providers");
    const rows = (await providers.json()) as {
      id: string;
      perPersonKey: boolean;
    }[];
    expect(rows.every((row) => row.perPersonKey === false)).toBe(true);
    expect(rows.map((row) => row.id)).toEqual([
      "openai",
      "anthropic",
      "google",
      "openai-chatgpt",
    ]);
  });

  test("disconnecting withdraws the key and falls back to the installation", async () => {
    await store.save(grace, {
      provider: "anthropic",
      model: "claude-test",
      apiKey: "grace-key",
    });
    await store.clear(grace);
    expect(await store.keyFor(grace)).toBeNull();
    expect(await store.read(grace)).toBeNull();
  });
});

describe("the provider's own listing is the test", () => {
  test("a 401 is an invalid key, a 429 with quota text is no balance, and a listed model passes", async () => {
    expect(
      await testProviderKey("openai", "k", "gpt-test", {
        fetch: async () => new Response("", { status: 401 }),
      }),
    ).toEqual({ outcome: "invalid" });
    expect(
      await testProviderKey("openai", "k", "gpt-test", {
        fetch: async () =>
          new Response("You exceeded your current quota", { status: 429 }),
      }),
    ).toMatchObject({ outcome: "no_balance" });
    expect(
      await testProviderKey("openai", "k", "gpt-test", {
        fetch: async () => Response.json({ data: [{ id: "gpt-test" }] }),
        environment: {},
      }),
    ).toEqual({ outcome: "ok", models: ["gpt-test"] });
  });
});
