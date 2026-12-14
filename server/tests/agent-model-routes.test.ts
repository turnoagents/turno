import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type {
  AgentModelSettingsStore,
  AgentStored,
} from "../src/agents/model-settings";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import { createAgentRoutes } from "../src/agents/routes";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";

/*
 * `GET` and `PATCH /api/agents/:id` carry the agent's model and fallback list. These run the route
 * with a fake profile store and a fake settings store, so the checks are the route's own: who may
 * change it, what the catalogue offers, and what is saved.
 */

const owner: AuthenticatedActor = {
  id: "owner-1",
  email: "owner@openbot.test",
  role: "user",
} as never;
const stranger: AuthenticatedActor = {
  id: "other-1",
  email: "other@openbot.test",
  role: "user",
} as never;
const admin: AuthenticatedActor = {
  id: "admin-1",
  email: "admin@openbot.test",
  role: "admin",
} as never;

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "agent-1",
    name: "Finance",
    title: "Operations",
    roleDescription: "Reviews receipts.",
    avatarSeed: "finance",
    avatarImageUrl: null,
    visibility: "private",
    ownerUserId: owner.id,
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    ...overrides,
  };
}

function memorySettings(initial: AgentStored | null = null) {
  let stored: AgentStored = initial ?? { model: null, fallback: null };
  const saves: unknown[] = [];
  const store: AgentModelSettingsStore = {
    async get() {
      return stored;
    },
    async save(_agentId, input) {
      saves.push(input);
      stored = {
        model: "model" in input ? (input.model ?? null) : stored.model,
        fallback:
          "fallback" in input ? (input.fallback ?? null) : stored.fallback,
      };
      return stored;
    },
  };
  return { store, saves, current: () => stored };
}

function app(
  actor: AuthenticatedActor,
  settings: ReturnType<typeof memorySettings>,
) {
  const profiles: Partial<AgentProfileStore> = {
    async get(_actor, id) {
      return profile({ id });
    },
  };
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", actor as never);
    await next();
  };
  // Positional arguments are all optional but the first two; the agent-model dependency is the last.
  const args: unknown[] = Array(14).fill(undefined);
  args[0] = profiles as AgentProfileStore;
  args[1] = requireUser;
  args[13] = {
    store: settings.store,
    catalogueFor: async () => ({
      provider: "openai",
      models: [
        { id: "gpt-a", efforts: ["low", "high"] },
        { id: "gpt-b" },
        { id: "claude-x", provider: "anthropic", account: { id: "acc-1" } },
      ],
    }),
  };
  const routes = createAgentRoutes(
    ...(args as Parameters<typeof createAgentRoutes>),
  );
  const host = new Hono<{ Variables: AppVariables }>();
  host.route("/api/agents", routes);
  return host;
}

const json = (method: string, body: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("an agent's model over HTTP", () => {
  test("GET answers the model and fallback, null while none is set", async () => {
    const response = await app(owner, memorySettings()).request(
      "/api/agents/agent-1",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      agent: { model: unknown; fallback: unknown };
    };
    expect(body.agent.model).toBeNull();
    expect(body.agent.fallback).toBeNull();
  });

  test("the owner saves a primary model with its effort, and the next GET shows it", async () => {
    const settings = memorySettings();
    const host = app(owner, settings);
    const saved = await host.request(
      "/api/agents/agent-1",
      json("PATCH", {
        model: { provider: "openai", model: "gpt-a", effort: "high" },
      }),
    );
    expect(saved.status).toBe(200);
    expect(
      ((await saved.json()) as { agent: { model: unknown } }).agent.model,
    ).toEqual({
      provider: "openai",
      model: "gpt-a",
      accountId: null,
      effort: "high",
    });
    expect(settings.current().model).toMatchObject({
      provider: "openai",
      model: "gpt-a",
    });
  });

  test("a model the catalogue does not offer, or an effort it does not take, is refused and saves nothing", async () => {
    const settings = memorySettings();
    const host = app(owner, settings);
    const unknown = await host.request(
      "/api/agents/agent-1",
      json("PATCH", { model: { provider: "openai", model: "gpt-zzz" } }),
    );
    expect(unknown.status).toBe(400);
    const effort = await host.request(
      "/api/agents/agent-1",
      json("PATCH", {
        model: { provider: "openai", model: "gpt-b", effort: "high" },
      }),
    );
    expect(effort.status).toBe(400);
    expect(settings.saves).toHaveLength(0);
  });

  test("a fallback list is saved with its policy, and may not repeat the primary", async () => {
    const settings = memorySettings({
      model: { provider: "openai", model: "gpt-a" },
      fallback: null,
    });
    const host = app(owner, settings);
    const repeated = await host.request(
      "/api/agents/agent-1",
      json("PATCH", {
        fallback: {
          policy: "auto",
          order: [{ provider: "openai", model: "gpt-a" }],
        },
      }),
    );
    expect(repeated.status).toBe(400);
    const saved = await host.request(
      "/api/agents/agent-1",
      json("PATCH", {
        fallback: {
          policy: "ask",
          order: [
            { provider: "anthropic", model: "claude-x", accountId: "acc-1" },
          ],
        },
      }),
    );
    expect(saved.status).toBe(200);
    expect(settings.current().fallback).toMatchObject({ policy: "ask" });
    // The primary saved earlier is kept: a partial save changes only the key it names.
    expect(settings.current().model).toMatchObject({ model: "gpt-a" });
  });

  test("a backup saves its own effort, and GET answers it", async () => {
    const settings = memorySettings();
    const host = app(owner, settings);
    const saved = await host.request(
      "/api/agents/agent-1",
      json("PATCH", {
        fallback: {
          policy: "auto",
          order: [
            { provider: "openai", model: "gpt-a", reasoningEffort: "high" },
            { provider: "openai", model: "gpt-b" },
          ],
        },
      }),
    );
    expect(saved.status).toBe(200);
    expect(settings.current().fallback?.order).toEqual([
      {
        provider: "openai",
        model: "gpt-a",
        accountId: null,
        reasoningEffort: "high",
      },
      {
        provider: "openai",
        model: "gpt-b",
        accountId: null,
        reasoningEffort: null,
      },
    ]);
    const read = (await (await host.request("/api/agents/agent-1")).json()) as {
      agent: { fallback: unknown };
    };
    expect(read.agent.fallback).toMatchObject({
      policy: "auto",
      order: [{ reasoningEffort: "high" }, { reasoningEffort: null }],
    });
  });

  test("a backup effort the model does not take is refused and saves nothing", async () => {
    const settings = memorySettings();
    const response = await app(owner, settings).request(
      "/api/agents/agent-1",
      json("PATCH", {
        fallback: {
          policy: "ask",
          order: [
            { provider: "openai", model: "gpt-b", reasoningEffort: "high" },
          ],
        },
      }),
    );
    expect(response.status).toBe(400);
    expect(settings.saves).toHaveLength(0);
  });

  test("an unknown policy is refused", async () => {
    const response = await app(owner, memorySettings()).request(
      "/api/agents/agent-1",
      json("PATCH", { fallback: { policy: "sometimes", order: [] } }),
    );
    expect(response.status).toBe(400);
  });

  test("null clears the model", async () => {
    const settings = memorySettings({
      model: { provider: "openai", model: "gpt-a" },
      fallback: null,
    });
    const response = await app(owner, settings).request(
      "/api/agents/agent-1",
      json("PATCH", { model: null }),
    );
    expect(response.status).toBe(200);
    expect(settings.current().model).toBeNull();
  });

  test("someone who neither owns the agent nor administers it cannot change its model", async () => {
    const settings = memorySettings();
    const response = await app(stranger, settings).request(
      "/api/agents/agent-1",
      json("PATCH", { model: { provider: "openai", model: "gpt-a" } }),
    );
    expect(response.status).toBe(403);
    expect(settings.saves).toHaveLength(0);
  });

  test("an administrator may change it", async () => {
    const settings = memorySettings();
    const response = await app(admin, settings).request(
      "/api/agents/agent-1",
      json("PATCH", { model: { provider: "openai", model: "gpt-b" } }),
    );
    expect(response.status).toBe(200);
  });
});
