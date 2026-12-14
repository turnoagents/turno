import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { RuntimeModel } from "../src/copilot";
import type { ModelCatalogueReader } from "../src/model-catalogue";
import { createAdminModelSettingsRoutes } from "../src/model-settings/admin-routes";
import { createDeploymentModelSettings } from "../src/model-settings/deployment";

let directory: string;
let file: string;
const store = () => createDeploymentModelSettings({ file });

const catalogue: Pick<ModelCatalogueReader, "available"> = {
  available: async () => ({
    provider: "openai",
    source: "openai",
    exposure: "all",
    default: "gpt-test",
    models: [
      { id: "gpt-test", label: "GPT Test", tier: "current", isNew: true },
      { id: "gpt-other", label: "GPT Other", tier: "current", isNew: false },
    ],
    listed: true,
  }),
};

const accountCatalogue: Pick<ModelCatalogueReader, "available"> = {
  available: async () => ({
    provider: "openai",
    source: "openai",
    exposure: "all",
    default: "gpt-test",
    defaultProvider: "openai",
    accountBacked: true,
    models: [
      { id: "gpt-test", label: "GPT Test", tier: "current", isNew: true },
      {
        id: "grok-4",
        label: "Grok 4",
        tier: "current",
        isNew: true,
        provider: "xai",
        account: {
          id: "acc-xai",
          label: "Grok da empresa",
          via: "subscription",
        },
      },
      {
        id: "gpt-6-sol",
        label: "GPT-6 Sol",
        tier: "current",
        isNew: true,
        provider: "openai",
        account: { id: "acc-gpt", label: "ChatGPT", via: "subscription" },
      },
    ],
    listed: true,
  }),
};

function appFor(
  options: {
    fetch?: typeof fetch;
    environment?: Record<string, string>;
    role?: "admin" | "user";
    authenticated?: boolean;
    catalogue?: Pick<ModelCatalogueReader, "available">;
    deployment?: () => RuntimeModel;
    syncProfiles?: (model: {
      provider: "openai" | "anthropic";
      defaultModel: string;
    }) => Promise<void>;
  } = {},
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", {
      id: "admin-1",
      email: "admin@example.test",
      role: options.role ?? "admin",
    });
    await next();
  });
  app.route(
    "/",
    createAdminModelSettingsRoutes({
      store: store(),
      requireUser: async (context, next) => {
        if (options.authenticated === false)
          return context.json({ error: "unauthorized" }, 401);
        await next();
      },
      deployment:
        options.deployment ??
        (() => ({
          provider: "openai",
          defaultModel: "gpt-test",
        })),
      catalogue: options.catalogue ?? catalogue,
      environment: options.environment ?? {},
      ...(options.syncProfiles ? { syncProfiles: options.syncProfiles } : {}),
      fetch:
        options.fetch ??
        (async () => Response.json({ data: [{ id: "gpt-test" }] })),
    }),
  );
  return app;
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "model-settings-"));
  file = join(directory, "model-settings.env");
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("the installation's model file", () => {
  test("writes 0600, reads back, and removes the old provider's key on a switch", async () => {
    const settings = store();
    await settings.save({
      provider: "openai",
      model: "gpt-test",
      apiKey: "openai-key",
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await settings.read()).toMatchObject({
      provider: "openai",
      model: "gpt-test",
    });
    expect(await settings.keyFor("openai")).toBe("openai-key");

    await settings.save({
      provider: "anthropic",
      model: "claude-test",
      apiKey: "anthropic-key",
    });
    expect(await settings.keyFor("openai")).toBeNull();
    expect(await settings.keyFor("anthropic")).toBe("anthropic-key");
    expect(await readFile(file, "utf8")).not.toContain("openai-key");
  });

  test("an account default keeps the installation's keys and flips back cleanly", async () => {
    await rm(file, { force: true });
    const settings = store();
    await settings.save({
      provider: "openai",
      model: "gpt-test",
      apiKey: "openai-key",
    });
    await settings.save({
      provider: "xai",
      model: "grok-4",
      accountBacked: true,
    });
    expect(await settings.keyFor("openai")).toBe("openai-key");
    expect(await settings.read()).toMatchObject({
      provider: "xai",
      model: "grok-4",
      accountBacked: true,
    });
    await settings.save({
      provider: "openai",
      model: "gpt-test",
      apiKey: "openai-key",
    });
    expect((await settings.read())?.accountBacked).toBe(false);
  });

  test("withdrawing the key keeps the provider choice and reports it missing", async () => {
    const settings = store();
    await settings.save({
      provider: "openai",
      model: "gpt-test",
      apiKey: "key",
    });
    await settings.clearCredential("openai");
    expect(await settings.read()).toMatchObject({ provider: "openai" });
    expect(await settings.keyFor("openai")).toBeNull();
  });
});

describe("the admin model-settings routes", () => {
  test("GET reports the environment as the source before an admin saves", async () => {
    await rm(file, { force: true });
    const response = await appFor({
      environment: { OPENAI_API_KEY: "env-key" },
    }).request("/");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      provider: "openai",
      model: "gpt-test",
      source: "env",
      credential: { status: "configured" },
      appliesTo: "new-runs",
    });
  });

  test("PUT saves without echoing the key and switches the source to admin", async () => {
    await rm(file, { force: true });
    const response = await appFor().request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "saved-key",
      }),
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain("saved-key");
    expect(JSON.parse(body)).toMatchObject({
      provider: "openai",
      model: "gpt-test",
      source: "admin",
      credential: { status: "configured" },
    });
    expect(await store().keyFor("openai")).toBe("saved-key");
  });

  test("an invalid key is 400 and a provider the runtime cannot drive is 422", async () => {
    const invalid = await appFor({
      fetch: async () => new Response("", { status: 401 }),
    }).request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "wrong",
      }),
    });
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toEqual({
      error: "invalid_api_key",
    });

    const google = await appFor().request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "google",
        model: "gemini-test",
        apiKey: "google-key",
      }),
    });
    expect(google.status).toBe(422);
    await expect(google.json()).resolves.toEqual({
      error: "provider_not_available",
    });
  });

  test("PUT accepts a company account model and saves it as account-backed", async () => {
    await rm(file, { force: true });
    const response = await appFor({ catalogue: accountCatalogue }).request(
      "/",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "xai", model: "grok-4" }),
      },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      provider: "xai",
      model: "grok-4",
      accountBacked: true,
      source: "admin",
      credential: { status: "configured" },
      hermesProfiles: "not_configured",
    });
    expect(await store().read()).toMatchObject({
      provider: "xai",
      model: "grok-4",
      accountBacked: true,
    });
    await expect(
      (await appFor({ catalogue: accountCatalogue }).request("/")).json(),
    ).resolves.toMatchObject({ accountBacked: true, model: "grok-4" });
  });

  test("PUT accepts a ChatGPT plan default under openai-chatgpt", async () => {
    await rm(file, { force: true });
    const response = await appFor({ catalogue: accountCatalogue }).request(
      "/",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "openai-chatgpt",
          model: "gpt-6-sol",
        }),
      },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      provider: "openai-chatgpt",
      model: "gpt-6-sol",
      accountBacked: true,
    });
  });

  test("PUT accepts another installation model when the installation runs on a plan", async () => {
    await rm(file, { force: true });
    const response = await appFor({
      deployment: () => ({
        provider: "openai",
        defaultModel: "gpt-test",
        listed: true,
        plan: {
          provider: "chatgpt",
          endpoint: new URL("http://127.0.0.1:1/"),
          token: "plan-token",
        },
      }),
    }).request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "openai", model: "gpt-other" }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      provider: "openai",
      model: "gpt-other",
      credential: { status: "configured" },
      source: "admin",
    });
    expect(await store().read()).toMatchObject({
      provider: "openai",
      model: "gpt-other",
    });
  });

  test("PUT refuses an account model the company listing does not have", async () => {
    const response = await appFor({ catalogue: accountCatalogue }).request(
      "/",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "xai", model: "not-listed" }),
      },
    );
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: "model_not_available",
    });
  });

  test("an account default does not touch the installation's key", async () => {
    await rm(file, { force: true });
    const app = appFor({ catalogue: accountCatalogue });
    await app.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "installation-key",
      }),
    });
    await app.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "xai", model: "grok-4" }),
    });
    await app.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "openai-chatgpt", model: "gpt-6-sol" }),
    });
    expect(await store().keyFor("openai")).toBe("installation-key");
  });

  test("DELETE withdraws the key and GET says missing", async () => {
    const app = appFor();
    await app.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "key",
      }),
    });
    expect(
      (
        await app.request("/credential?provider=openai", {
          method: "DELETE",
        })
      ).status,
    ).toBe(204);
    await expect((await app.request("/")).json()).resolves.toMatchObject({
      credential: { status: "missing" },
      source: "admin",
    });
  });

  test("a save reports whether the Hermes profiles took the new model", async () => {
    await rm(file, { force: true });
    const synced = await appFor({
      syncProfiles: async () => undefined,
    }).request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "key",
      }),
    });
    expect(synced.status).toBe(200);
    await expect(synced.json()).resolves.toMatchObject({
      hermesProfiles: "synced",
    });

    const pending = await appFor({
      syncProfiles: async () => {
        throw new Error("profiles are busy");
      },
    }).request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        model: "gpt-test",
        apiKey: "key",
      }),
    });
    expect(pending.status).toBe(200);
    await expect(pending.json()).resolves.toMatchObject({
      hermesProfiles: "next_restart",
    });
    expect(await store().keyFor("openai")).toBe("key");
  });

  test("a member is 403 and a signed-out caller is 401", async () => {
    const member = await appFor({ role: "user" }).request("/");
    expect(member.status).toBe(403);
    const anonymous = await appFor({ authenticated: false }).request("/");
    expect(anonymous.status).toBe(401);
  });

  test("providers lists OpenAI and Anthropic as available, Google and ChatGPT not", async () => {
    const response = await appFor().request("/providers");
    const rows = (await response.json()) as {
      id: string;
      auth: string;
      available: boolean;
      models: unknown[];
    }[];
    expect(rows.map((row) => row.id)).toEqual([
      "openai",
      "anthropic",
      "google",
      "openai-chatgpt",
    ]);
    expect(rows.find((row) => row.id === "openai")).toMatchObject({
      auth: "api_key",
      available: true,
    });
    expect(rows.find((row) => row.id === "google")).toMatchObject({
      auth: "api_key",
      available: false,
    });
    expect(rows.find((row) => row.id === "openai-chatgpt")).toMatchObject({
      auth: "account",
      available: false,
    });
  });
});
