import { describe, expect, test } from "bun:test";
import { createAccountModelCatalogue } from "../src/model-accounts/catalogue";
import { createActorModelCatalogue } from "../src/model-accounts/catalogue-for-actor";
import { createModelCatalogue } from "../src/model-catalogue";

/**
 * A MODEL CHANGE MUST NOT WAIT FOR THE POOL (#394).
 *
 * THE COMPLAINT. Every model change took seconds. The save validated the pick against
 * `catalogueForActor(...).read()`, which asks the pool for a listing once per provider and spawns
 * a Hermes process each time — measured at ~250 ms per provider here. On the screen the picker was
 * disabled while that ran.
 *
 * What the save needs is not the freshest listing: it is whether this person may use the picked
 * model. A listing seconds old answers that, and the run checks again when it runs. So the catalogue
 * serves a recent reading and refreshes behind the person's back, and a save reads a warm one.
 */

const PROVIDERS = ["openai", "commandcode"];
const POOL_MS = 40;

function harness(options: { cacheMs: number }) {
  let poolCalls = 0;
  const pool = {
    async invoke(_scope: unknown, provider: string, operation: string) {
      if (operation !== "list") throw new Error(`unexpected ${operation}`);
      poolCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, POOL_MS));
      return {
        accounts: [
          {
            id: `${provider}-acc`,
            status: "ok",
            pausedUntil: null,
            lastErrorCode: null,
          },
        ],
      };
    },
  };
  const accounts = createAccountModelCatalogue({
    store: {
      async list(scope: { kind: string; userId?: string }) {
        if (scope.kind === "company") return [];
        return PROVIDERS.map((provider, index) => ({
          id: `${provider}-row`,
          ownerType: "person",
          ownerUserId: scope.userId,
          provider,
          label: provider,
          kind: "api_key",
          poolEntryId: `${provider}-acc`,
          priority: index,
          status: "ok",
          lastError: null,
          accountIdentifier: null,
          quotaSnapshot: null,
          quotaFetchedAt: null,
          createdAt: new Date(0),
        }));
      },
      strategies: async () => new Map(),
      setStrategy: async () => ({}),
    } as never,
    pool,
    proxyFor: async () => ({
      token: "token",
      baseUrlFor: (provider: string) => `http://proxy/${provider}`,
    }),
    capabilitiesFor: () => undefined,
    fetch: (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const provider = url.pathname.split("/")[2] ?? "openai";
      return Response.json({
        data: [
          {
            id:
              provider === "commandcode"
                ? "deepseek/deepseek-v4.1-flash"
                : "gpt-6.1-terra",
            created_at: "2026-10-01T00:00:00Z",
          },
        ],
      });
    }) as typeof fetch,
    now: () => Date.now(),
    refreshMs: 6 * 60 * 60_000,
  });
  const base = createModelCatalogue({
    model: { provider: "openai", defaultModel: "gpt-6.1-terra" },
    apiKey: async () => "sk-not-a-real-key",
    environment: {},
    fetch: (async () =>
      Response.json({
        object: "list",
        data: [{ id: "gpt-6.1-terra", created: 1 }],
      })) as typeof fetch,
    capabilitiesUrl: null,
    allowlist: () => ({ enabled: false, models: [] }),
  });
  const catalogue = createActorModelCatalogue({
    base,
    accounts,
    actorId: "person-1",
    deploymentDefault: async () => null,
    installationCanRun: async () => true,
    agentOnlyModels: async () => [],
    cacheMs: options.cacheMs,
  });
  return { catalogue, poolCalls: () => poolCalls };
}

describe("a warm catalogue answers a save without asking the pool", () => {
  test("the first read pays the pool; every read after it answers from memory", async () => {
    const { catalogue, poolCalls } = harness({ cacheMs: 30_000 });
    const first = await catalogue.read();
    expect(first.models.length).toBeGreaterThan(0);
    const afterFirst = poolCalls();

    const started = performance.now();
    const second = await catalogue.read();
    const took = performance.now() - started;

    // Served from what the first read left, not from a new pool round trip.
    expect(second.models.map((model) => model.id)).toEqual(
      first.models.map((model) => model.id),
    );
    expect(took).toBeLessThan(POOL_MS);
    // Inside the window nothing was refreshed: one pool round per provider is all that ran.
    expect(poolCalls()).toBe(afterFirst);
  });

  test("a reading past the window is served at once and renewed behind it (#394 option a)", async () => {
    const { catalogue, poolCalls } = harness({ cacheMs: 1 });
    await catalogue.read();
    const afterFirst = poolCalls();
    // Past the window. The person who saves now must still not wait: the answer is in hand.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const started = performance.now();
    await catalogue.read();
    expect(performance.now() - started).toBeLessThan(POOL_MS);
    // And the renewal did run, afterwards, so the next read is fresh.
    await new Promise((resolve) => setTimeout(resolve, POOL_MS * 4));
    expect(poolCalls()).toBeGreaterThan(afterFirst);
  });

  test("two saves while the first is cold share one pool round", async () => {
    const { catalogue, poolCalls } = harness({ cacheMs: 30_000 });
    // Nothing read yet: both join the same build instead of spawning the pool twice.
    const [a, b] = await Promise.all([catalogue.read(), catalogue.read()]);
    expect(poolCalls()).toBe(2);
    expect(b.models.map((model) => model.id)).toEqual(
      a.models.map((model) => model.id),
    );
  });
});
