import { describe, expect, test } from "bun:test";
import { createAccountModelCatalogue } from "../src/model-accounts/catalogue";
import {
  modelRefusedForAccount,
  type PoolEntryState,
} from "../src/model-accounts/status";
import type { ModelAccountStore } from "../src/model-accounts/store";

/**
 * A MODEL THE ACCOUNT'S PLAN REFUSES IS MARKED, NOT OFFERED (#379, R04).
 *
 * THE COMPLAINT. On a CommandCode account the picker listed 106 models from the provider's public
 * catalogue, including models the plan does not include. Nothing on the row said so, and choosing
 * one led to R01/R03: the refusal of the model, and the account benched for a while.
 *
 * Where the answer comes from: the proxy already benches the (credential, model) pair on a plan
 * refusal (#371 R01) and the pool now reports those cooldowns per account. A fixed list of
 * "premium" models would be wrong within a week; what the provider itself refuses is the only thing
 * that stays true, and it is per account.
 */

const NOW = Date.parse("2026-11-21T12:00:00Z");
const HOUR = 60 * 60;

type Row = Awaited<ReturnType<ModelAccountStore["list"]>>[number];

function account(): Row {
  return {
    id: "a-1",
    ownerType: "person",
    ownerUserId: "person-1",
    provider: "commandcode",
    label: "CommandCode",
    kind: "subscription",
    poolEntryId: "pool-1",
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(NOW),
  } as Row;
}

function store(): ModelAccountStore {
  return {
    async list(scope) {
      return scope.kind === "person" ? [account()] : [];
    },
    strategies: async () => new Map(),
    setStrategy: async () => ({}),
  } as unknown as ModelAccountStore;
}

describe("a plan cooldown marks the model in the picker's listing", () => {
  function subject(cooldowns: Record<string, number>) {
    const pool = {
      async invoke() {
        return {
          accounts: [
            {
              id: "pool-1",
              status: "ok",
              pausedUntil: null,
              lastErrorCode: null,
              modelCooldowns: cooldowns,
            },
          ],
        };
      },
    };
    return createAccountModelCatalogue({
      store: store(),
      pool,
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch: (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname.includes("/commandcode/"))
          return Response.json(
            listing(["gpt-6-astra", "deepseek/deepseek-v4.1-flash"]),
          );
        return new Response("{}", { status: 404 });
      }) as typeof fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });
  }

  test("the refused model is marked, and its siblings are not", async () => {
    const models = await subject({
      "gpt-6-astra": NOW / 1000 + HOUR,
    }).modelsFor({ actorId: "person-1" });

    const refused = models.find((model) => model.id === "gpt-6-astra");
    const sibling = models.find(
      (model) => model.id === "deepseek/deepseek-v4.1-flash",
    );
    expect(refused?.notInPlan).toBe(true);
    expect(sibling?.notInPlan).toBeUndefined();
  });

  test("a cooldown that already lifted marks nothing, because the plan may have changed", async () => {
    const models = await subject({
      "gpt-6-astra": NOW / 1000 - 60,
    }).modelsFor({ actorId: "person-1" });
    expect(
      models.find((model) => model.id === "gpt-6-astra")?.notInPlan,
    ).toBeUndefined();
  });

  test("with no cooldown reported, the listing is exactly what it was", async () => {
    const models = await subject({}).modelsFor({ actorId: "person-1" });
    expect(models.some((model) => model.notInPlan === true)).toBe(false);
  });
});

describe("the matching of a refusal to a model id", () => {
  const entry = (cooldowns: Record<string, number>): PoolEntryState => ({
    status: "ok",
    pausedUntil: null,
    lastErrorCode: null,
    modelCooldowns: cooldowns,
  });

  test("the bare id and the provider-prefixed id name the same model", () => {
    // The proxy sends whichever id it was asked for; the catalogue may carry the route prefix.
    expect(
      modelRefusedForAccount(
        entry({ "deepseek/deepseek-v4.1-flash": NOW / 1000 + HOUR }),
        "deepseek-v4.1-flash",
        NOW,
      ),
    ).toBe(true);
    expect(
      modelRefusedForAccount(
        entry({ "deepseek-v4.1-flash": NOW / 1000 + HOUR }),
        "deepseek/deepseek-v4.1-flash",
        NOW,
      ),
    ).toBe(true);
  });

  test("no entry, no cooldowns and a lifted bench all answer no", () => {
    expect(modelRefusedForAccount(undefined, "gpt-6-astra", NOW)).toBe(false);
    expect(modelRefusedForAccount(entry({}), "gpt-6-astra", NOW)).toBe(false);
    expect(
      modelRefusedForAccount(
        entry({ "gpt-6-astra": NOW / 1000 - 1 }),
        "gpt-6-astra",
        NOW,
      ),
    ).toBe(false);
  });
});

function listing(ids: string[]) {
  return {
    data: ids.map((id) => ({
      id,
      display_name: id,
      created_at: "2026-10-01T00:00:00Z",
    })),
  };
}
