import { describe, expect, test } from "bun:test";
import { createAccountModelCatalogue } from "../src/model-accounts/catalogue";
import {
  badgeNew,
  createActorModelCatalogue,
} from "../src/model-accounts/catalogue-for-actor";
import type { ModelAccountStore } from "../src/model-accounts/store";
import { createModelCatalogue, displayLabel } from "../src/model-catalogue";

type Row = Awaited<ReturnType<ModelAccountStore["list"]>>[number];

const NOW = Date.parse("2026-11-12T12:00:00Z");

function account(
  id: string,
  provider: string,
  label: string,
  poolEntryId = `pool-${id}`,
): Row {
  return {
    id,
    ownerType: "person",
    ownerUserId: "person-1",
    provider,
    label,
    kind: "api_key",
    poolEntryId,
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(NOW),
  } as Row;
}

function store(rows: { person: Row[]; company: Row[] }): ModelAccountStore {
  return {
    async list(scope) {
      return scope.kind === "company" ? rows.company : rows.person;
    },
    strategies: async () => new Map(),
    setStrategy: async () => ({}),
  } as unknown as ModelAccountStore;
}

function fetcher(answer: (url: URL) => Response): {
  fetch: typeof fetch;
  calls: URL[];
} {
  const calls: URL[] = [];
  return {
    calls,
    fetch: (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      calls.push(url);
      return answer(url);
    }) as typeof fetch,
  };
}

const listing = (ids: string[], created = 1_700_000_000) => ({
  data: ids.map((id, index) => ({
    id,
    created: created + index,
  })),
});

describe("the models of connected accounts", () => {
  const personOpenAI = account("p-openai", "openai-api", "Minha OpenAI");
  const personDeepSeek = account("p-deepseek", "deepseek", "Meu DeepSeek");
  const companyOpenAI = account("c-openai", "openai-api", "OpenAI da empresa");
  const companyClaude = account("c-claude", "anthropic", "Claude da empresa");
  const companyGroq = account("c-groq", "groq", "Groq da empresa");

  test("Solo neither lists nor refreshes company account models", async () => {
    let calls = 0;
    const subject = createAccountModelCatalogue({
      store: store({ person: [], company: [companyOpenAI] }),
      companyAllowed: async () => false,
      proxyFor: async () => {
        calls++;
        throw Error("must not reach company proxy");
      },
      capabilitiesFor: () => undefined,
    });
    expect(await subject.modelsFor({ companyOnly: true })).toEqual([]);
    await subject.refreshScope({ kind: "company" });
    expect(calls).toBe(0);
  });

  const catalogue = createAccountModelCatalogue({
    store: store({
      person: [personOpenAI, personDeepSeek],
      company: [companyOpenAI, companyClaude, companyGroq],
    }),
    proxyFor: async () => ({
      token: "profile-token",
      baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
    }),
    capabilitiesFor: (vendor, id) =>
      vendor === "openai" && id === "gpt-6.1-terra"
        ? {
            name: "GPT-6.1 Terra",
            family: "gpt-terra",
            price: 3,
            efforts: ["low", "high"],
          }
        : vendor === "anthropic" && id === "claude-sonnet-5-5"
          ? { name: "Claude Sonnet 5.5", efforts: ["low", "high"] }
          : undefined,
    fetch: fetcher((url) => {
      const accountId = url.searchParams.get("account");
      const provider = url.pathname.split("/")[2];
      if (provider === "groq") return new Response("{}", { status: 503 });
      if (provider === "deepseek")
        return Response.json(listing(["deepseek-chat"]));
      if (provider === "anthropic")
        return Response.json({
          data: [
            {
              id: "claude-sonnet-5-5",
              display_name: "Claude Sonnet 5.5",
              created_at: "2026-10-01T00:00:00Z",
            },
          ],
        });
      if (accountId === "pool-p-openai" || accountId === "pool-c-openai")
        return Response.json(
          listing(["gpt-6.1-terra", "text-embedding-3-small"]),
        );
      return new Response("{}", { status: 404 });
    }).fetch,
    now: () => NOW,
    refreshMs: 60_000,
  });

  test("a person's runnable catalogue is their own accounts first, then the company's", async () => {
    const models = await catalogue.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(models.map((model) => model.id)).toEqual([
      "gpt-6.1-terra",
      "deepseek-chat",
      "gpt-6.1-terra",
      "claude-sonnet-5-5",
    ]);
    expect(models[0]?.provider).toBe("openai");
    expect(models[0]?.account).toEqual({
      id: "p-openai",
      label: "Minha OpenAI",
      via: "key",
    });
    expect(models[0]?.vendor).toBe("openai");
    expect(models[0]?.efforts).toEqual(["low", "high"]);
    expect(models[0]?.isNew).toBe(true);
  });

  test("a picked account's route belongs to its owner, never another person", async () => {
    const scoped = createAccountModelCatalogue({
      store: {
        async list(scope) {
          if (scope.kind === "company") return [];
          return scope.userId === "person-1" ? [personOpenAI] : [];
        },
        strategies: async () => new Map(),
        setStrategy: async () => ({}),
      } as unknown as ModelAccountStore,
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
    });
    expect(
      await scoped.routeFor({ actorId: "person-1", accountId: "p-openai" }),
    ).toEqual({
      accountId: "p-openai",
      poolProvider: "openai-api",
      via: "key",
    });
    expect(
      await scoped.routeFor({ actorId: "person-2", accountId: "p-openai" }),
    ).toBeNull();
  });

  /**
   * #197: a row can outlive its vault entry. The database keeps saying "ok" (the last sync is
   * older than the restart), while the pool no longer lists the entry. The runnable catalogue is
   * what the picker offers, and the route is what a run uses; both must read the pool, not the row.
   */
  describe("an account whose pool entry is gone", () => {
    const ok = account("p-ok", "openai-api", "OpenAI boa");
    const paused = account("p-paused", "openai-api", "OpenAI pausada");
    const reconnect = account("p-reconnect", "openai-api", "OpenAI sem cofre");
    const invalid = account("p-invalid", "openai-api", "OpenAI recusada");
    const seconds = Math.floor(NOW / 1000);
    const modelFetch = fetcher((url) => {
      const accountId = url.searchParams.get("account");
      return Response.json(
        listing([accountId === "pool-p-ok" ? "gpt-6.1-terra" : "gpt-6-astra"]),
      );
    });
    const subject = createAccountModelCatalogue({
      store: store({
        person: [ok, paused, reconnect, invalid],
        company: [],
      }),
      companyAllowed: async () => false,
      pool: {
        async invoke() {
          return {
            accounts: [
              {
                id: "pool-p-ok",
                status: "ok",
                pausedUntil: null,
                lastErrorCode: null,
              },
              {
                id: "pool-p-paused",
                status: "exhausted",
                pausedUntil: seconds + 3600,
                lastErrorCode: 429,
              },
              {
                id: "pool-p-invalid",
                status: "dead",
                pausedUntil: null,
                lastErrorCode: 401,
              },
              // pool-p-reconnect is absent: its vault entry is gone.
            ],
            strategy: "fill_first",
            createdId: null,
          };
        },
      },
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch: modelFetch.fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });

    test("runnableOnly keeps ok and paused, and never asks the proxy for the others", async () => {
      const models = await subject.modelsFor({
        actorId: "person-1",
        runnableOnly: true,
      });
      expect(models.map((model) => model.account.id)).toEqual([
        "p-ok",
        "p-paused",
      ]);
      expect(
        modelFetch.calls.map((url) => url.searchParams.get("account")),
      ).toEqual(["pool-p-ok", "pool-p-paused"]);
    });

    test("routeFor refuses reconnect and invalid, and still routes ok and paused", async () => {
      expect(
        await subject.routeFor({ actorId: "person-1", accountId: "p-ok" }),
      ).toEqual({
        accountId: "p-ok",
        poolProvider: "openai-api",
        via: "key",
      });
      expect(
        await subject.routeFor({ actorId: "person-1", accountId: "p-paused" }),
      ).toEqual({
        accountId: "p-paused",
        poolProvider: "openai-api",
        via: "key",
      });
      expect(
        await subject.routeFor({
          actorId: "person-1",
          accountId: "p-reconnect",
        }),
      ).toBeNull();
      expect(
        await subject.routeFor({ actorId: "person-1", accountId: "p-invalid" }),
      ).toBeNull();
    });

    test("the admin view still lists them, so an allowlist does not lose its history", async () => {
      const models = await subject.modelsFor({ actorId: "person-1" });
      expect(models.map((model) => model.account.id)).toEqual([
        "p-ok",
        "p-paused",
        "p-reconnect",
        "p-invalid",
      ]);
    });
  });

  test("the company view contains only the company's accounts", async () => {
    const models = await catalogue.modelsFor({ companyOnly: true });
    expect(models.map((model) => [model.provider, model.account.id])).toEqual([
      ["openai", "c-openai"],
      ["anthropic", "c-claude"],
    ]);
    // The failed Groq account contributes nothing, and does not hide the others.
    expect(models.some((model) => model.account.id === "c-groq")).toBe(false);
  });

  test("a person's own account is not visible in another scope", async () => {
    const company = await catalogue.modelsFor({ companyOnly: true });
    expect(company.some((model) => model.account.id === "p-openai")).toBe(
      false,
    );
    expect(company.some((model) => model.account.id === "p-deepseek")).toBe(
      false,
    );
  });

  test("the provider's own listing is asked per account through the proxy", async () => {
    const { fetch, calls } = fetcher((url) =>
      Response.json(
        listing(
          url.pathname.includes("anthropic")
            ? ["claude-sonnet-5-5"]
            : ["gpt-6.1-terra"],
        ),
      ),
    );
    const callsCatalogue = createAccountModelCatalogue({
      store: store({
        person: [personOpenAI, personDeepSeek],
        company: [companyOpenAI, companyClaude],
      }),
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });
    await callsCatalogue.modelsFor({ companyOnly: true });
    const urls = calls.map((url) => `${url.pathname}?${url.searchParams}`);
    expect(urls).toContain("/p/openai-api/v1/models?account=pool-c-openai");
    expect(urls).toContain("/p/anthropic/v1/models?account=pool-c-claude");
    expect(urls).not.toContain("/p/deepseek/v1/models?account=pool-c-groq");
  });

  test("a listing that fails keeps the last good answer", async () => {
    let fail = false;
    const lastGood = createAccountModelCatalogue({
      store: store({ person: [personOpenAI], company: [] }),
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch: (async () =>
        fail
          ? new Response("{}", { status: 503 })
          : Response.json(listing(["gpt-6.1-terra"]))) as typeof fetch,
      now: () => NOW,
      refreshMs: 1,
    });
    expect(
      (await lastGood.modelsFor({ actorId: "person-1" })).map(
        (model) => model.id,
      ),
    ).toEqual(["gpt-6.1-terra"]);
    fail = true;
    await lastGood.refreshScope({ kind: "person", userId: "person-1" });
    expect(
      (await lastGood.modelsFor({ actorId: "person-1" })).map(
        (model) => model.id,
      ),
    ).toEqual(["gpt-6.1-terra"]);
  });

  /**
   * THE CEO'S CASE (`SCRUM` 14/11, #90 item 2): a ChatGPT plan connected, the picker showing one model
   * and refusing to open.
   *
   * The listing of `openai-codex` is the Codex backend's, which is the plan's own catalogue of models
   * the account may answer on. It must reach the picker even though the installation's own listing
   * holds one model: that is the whole reason the account is connected.
   */
  describe("a connected ChatGPT plan", () => {
    const plan = {
      ...account("p-codex", "openai-codex", "ChatGPT Plus"),
      kind: "subscription" as const,
    };

    const subject = createAccountModelCatalogue({
      store: store({ person: [plan], company: [] }),
      companyAllowed: async () => false,
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch: fetcher((url) => {
        const accountId = url.searchParams.get("account");
        if (accountId !== "pool-p-codex")
          return new Response("{}", { status: 404 });
        return Response.json(
          listing(["gpt-6-astra", "gpt-6-codex", "gpt-5.6-terra"]),
        );
      }).fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });

    test("its models are listed, and reachable by the picker", async () => {
      const models = await subject.modelsFor({
        actorId: "person-1",
        runnableOnly: true,
      });
      // Every model the plan's listing names, newest first, `…codex…` included: those are the ones
      // the plan answers on, and the public API's allowlist used to drop all of them.
      expect(models.map((model) => model.id)).toEqual([
        "gpt-5.6-terra",
        "gpt-6-codex",
        "gpt-6-astra",
      ]);
      // The account is named on each one, so the picker can say which plan serves it.
      expect(models[0]?.account).toMatchObject({
        id: "p-codex",
        via: "subscription",
      });
    });
  });

  /**
   * THE WHOLE CHAIN THE CONVERSATION USES (`SCRUM` 14/11, #90 item 2): the account's listing, the
   * actor's catalogue, and the flag the picker reads.
   *
   * The installation here has ONE model — the CEO's situation — and the chat opens the picker only
   * because the connected plan contributes more. `choosable` is the server's answer to "is there
   * anything to choose", so the proof belongs here rather than in the screen.
   */
  describe("a one-model installation with a connected plan", () => {
    test("the picker is choosable because the plan contributes models", async () => {
      const plan = {
        ...account("p-codex", "openai-codex", "ChatGPT Plus"),
        kind: "subscription" as const,
      };
      const accountCatalogue = createAccountModelCatalogue({
        store: store({ person: [plan], company: [] }),
        companyAllowed: async () => false,
        proxyFor: async () => ({
          token: "profile-token",
          baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
        }),
        capabilitiesFor: () => undefined,
        fetch: fetcher((url) =>
          url.searchParams.get("account") === "pool-p-codex"
            ? Response.json(listing(["gpt-6-astra", "gpt-6-codex"]))
            : new Response("{}", { status: 404 }),
        ).fetch,
        now: () => NOW,
        refreshMs: 60_000,
      });
      // The installation's own catalogue, with its one model and nothing to choose.
      const base = createModelCatalogue({
        model: { provider: "openai", defaultModel: "gpt-6-astra" },
        apiKey: async () => "sk-not-a-real-key",
        environment: {},
        fetch: (async () =>
          Response.json({
            object: "list",
            data: [{ id: "gpt-6-astra", object: "model", created: 1 }],
          })) as typeof fetch,
        capabilitiesUrl: null,
      });
      expect((await base.read()).choosable).toBe(false);

      const forActor = createActorModelCatalogue({
        base,
        accounts: accountCatalogue,
        actorId: "person-1",
      });
      const read = await forActor.read();

      expect(read.choosable).toBe(true);
      expect(read.accountBacked).toBe(true);
      // The installation's entry keeps its place and now says which account serves it; the plan's
      // other model joins beside it.
      expect(read.models.map((model) => model.id)).toEqual([
        "gpt-6-astra",
        "gpt-6-codex",
      ]);
    });
  });
});

/*
 * UI-POLISH (#90): the CEO's screen exactly — an installation listing one model (the gateway's
 * "GPT-6 Astra") and a ChatGPT plan connected. The plan answers in its own Codex shape
 * (`{"models":[{"slug":…}]}`), and the account catalogue has to turn it into pickable models.
 * Before the reading learned `slug`, this account contributed nothing, the merged list stayed at
 * one model, and the picker refused to open — the defect, with the plan connected, in a test.
 */
describe("a ChatGPT plan connected to the catalogue", () => {
  const plan = {
    ...account("p-codex", "openai-codex", "ChatGPT do CEO", "pool-p-codex"),
    kind: "subscription",
  } as Row;

  test("its Codex listing becomes pickable models, and the catalogue turns choosable", async () => {
    const subject = createAccountModelCatalogue({
      store: store({ person: [plan], company: [] }),
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch: (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        // The plan's backend refuses a listing asked without a client version.
        if (!url.searchParams.get("client_version"))
          return new Response("{}", { status: 404 });
        return Response.json({
          models: [
            {
              slug: "gpt-6.1-terra",
              display_name: "GPT-6.1 Terra",
              visibility: "list",
              priority: 1,
              supported_reasoning_levels: [
                { effort: "low" },
                { effort: "medium" },
                { effort: "high" },
              ],
              default_reasoning_level: "medium",
            },
            { slug: "gpt-hidden-preview", visibility: "hide", priority: 2 },
          ],
        });
      }) as typeof fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });

    const models = await subject.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(models.map((model) => model.id)).toEqual(["gpt-6.1-terra"]);
    expect(models[0]).toMatchObject({
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      account: { id: "p-codex", via: "subscription" },
    });
  });
});

/**
 * THE "NEW" TAG ONLY WHERE IT DISTINGUISHES (`SCRUM` 15/11, #104).
 *
 * `isNew` is per listing, "made within 120 days of the newest in THIS list", so a provider whose
 * whole catalogue is recent marked every row: nine models, nine "Novo", and the word said nothing.
 */
describe("the new tag", () => {
  const model = (id: string, isNew: boolean) => ({
    id,
    label: id,
    tier: "current" as const,
    isNew,
    account: { id: "a", label: "Conta", via: "subscription" as const },
  });

  test("stays when some rows are new and some are not", () => {
    const models = badgeNew([model("a", true), model("b", false)]);
    expect(models.map((entry) => entry.isNew)).toEqual([true, false]);
  });

  test("goes when every row would be marked", () => {
    const models = badgeNew([
      model("a", true),
      model("b", true),
      model("c", true),
    ]);
    expect(models.map((entry) => entry.isNew)).toEqual([false, false, false]);
  });

  test("goes when none is marked, and changes nothing else", () => {
    const models = badgeNew([model("a", false)]);
    expect(models.map((entry) => entry.isNew)).toEqual([false]);
    expect(models[0]?.id).toBe("a");
  });
});

/**
 * AND THE SAME, THROUGH THE CATALOGUE A PERSON READS (`SCRUM` 15/11, #104): a plan whose whole list
 * is recent must not come back with every row tagged. This is the CEO's report — nine models, nine
 * "Novo" — and it only reproduces through `read()`, where the rows are merged with the
 * installation's and the tag is decided.
 */
describe("the new tag in the catalogue the conversation reads", () => {
  test("a plan whose whole list is recent marks no row", async () => {
    const plan = {
      ...account("p-codex", "openai-codex", "ChatGPT Plus"),
      kind: "subscription" as const,
    };
    const accountCatalogue = createAccountModelCatalogue({
      store: store({ person: [plan], company: [] }),
      companyAllowed: async () => false,
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch: fetcher((url) =>
        url.searchParams.get("account") === "pool-p-codex"
          ? // Three releases a few days apart: every one is inside the 120-day window.
            Response.json(
              listing(
                ["gpt-6-astra", "gpt-6-codex", "gpt-5.6-terra"],
                1_760_000_000,
              ),
            )
          : new Response("{}", { status: 404 }),
      ).fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });
    const base = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-6-astra" },
      apiKey: async () => "sk-not-a-real-key",
      environment: {},
      fetch: (async () =>
        Response.json({
          object: "list",
          data: [{ id: "gpt-6-astra", object: "model", created: 1 }],
        })) as typeof fetch,
      capabilitiesUrl: null,
    });
    const forActor = createActorModelCatalogue({
      base,
      accounts: accountCatalogue,
      actorId: "person-1",
    });

    const read = await forActor.read();
    expect(read.models.length).toBeGreaterThan(1);
    // Every row would have been tagged: none of them says "new", because it distinguishes nothing.
    expect(read.models.filter((model) => model.isNew)).toEqual([]);
  });
});

/**
 * ONE SPELLING FOR A GPT NAME, WHEREVER IT CAME FROM (`SCRUM` 15/11, #104).
 *
 * A provider that sends its own display name sat beside one that leaves the id to be spelled out:
 * "GPT-6.1-Sol" next to "GPT-6.1 Terra". The id is never touched — it is what the picker sends.
 */
describe("displayLabel", () => {
  test("a hyphen between GPT words becomes a space", () => {
    expect(displayLabel("gpt-6.1-sol", "GPT-6.1-Sol")).toBe("GPT-6.1 Sol");
  });

  test("a name already spelled with a space is left as it is", () => {
    expect(displayLabel("gpt-6.1-terra", "GPT-6.1 Terra")).toBe(
      "GPT-6.1 Terra",
    );
    expect(displayLabel("gpt-6.1-terra", undefined)).toBe("GPT-6.1 Terra");
  });

  test("another vendor's product name keeps its own punctuation", () => {
    expect(displayLabel("o3-mini", "o3-mini")).toBe("o3-mini");
    expect(displayLabel("claude-sonnet-5-5", undefined)).toBe(
      "claude-sonnet-5-5",
    );
  });
});

/**
 * #279: a connected CommandCode account lists DeepSeek, and it can run.
 *
 * The account's own listing names the model `deepseek/deepseek-v4.1-flash`; the `deepseek/` prefix
 * is the route, not a different model, so its efforts are the native DeepSeek ones. `max` is the
 * level the team runs on and models.dev does not always list the id, so it is added — and offered
 * alone when the native entry says nothing.
 */
describe("a CommandCode account", () => {
  const commandCode = account(
    "p-commandcode",
    "commandcode",
    "Meu CommandCode",
  );

  function subject(
    capabilitiesFor: Parameters<
      typeof createAccountModelCatalogue
    >[0]["capabilitiesFor"],
  ) {
    return createAccountModelCatalogue({
      store: store({ person: [commandCode], company: [] }),
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor,
      fetch: fetcher(() =>
        Response.json(
          listing([
            "deepseek/deepseek-v4.1-flash",
            "deepseek/deepseek-v4-flash",
            "moonshotai/Kimi-K2.6",
          ]),
        ),
      ).fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });
  }

  test("its DeepSeek models are pickable, account-backed, and offer max", async () => {
    const accountCatalogue = subject((vendor, id) =>
      vendor === "deepseek" && id === "deepseek-v4-flash"
        ? { name: "DeepSeek V4 Flash", efforts: ["low", "high"] }
        : undefined,
    );

    const models = await accountCatalogue.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(models.map((model) => model.id).sort()).toEqual([
      "deepseek/deepseek-v4-flash",
      "deepseek/deepseek-v4.1-flash",
      "moonshotai/Kimi-K2.6",
    ]);
    const byId = new Map(models.map((model) => [model.id, model]));
    // The native entry carries low/high: those, and nothing added to them (#393).
    expect(byId.get("deepseek/deepseek-v4-flash")?.efforts).toEqual([
      "low",
      "high",
    ]);
    // models.dev has no `deepseek-v4.1-flash`: it takes its sibling v4-flash's levels (#393).
    expect(byId.get("deepseek/deepseek-v4.1-flash")?.efforts).toEqual([
      "low",
      "high",
    ]);
    // Only DeepSeek inherits the native levels and max.
    expect(byId.get("moonshotai/Kimi-K2.6")?.efforts).toBeUndefined();
    expect(byId.get("deepseek/deepseek-v4.1-flash")?.account).toEqual({
      id: "p-commandcode",
      label: "Meu CommandCode",
      via: "key",
    });

    // `GET /api/models` reads the actor's catalogue; the account flag is what the picker shows.
    const base = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-6-astra" },
      apiKey: async () => "sk-not-a-real-key",
      environment: {},
      fetch: (async () =>
        Response.json({
          object: "list",
          data: [{ id: "gpt-6-astra", object: "model", created: 1 }],
        })) as typeof fetch,
      capabilitiesUrl: null,
    });
    const read = await createActorModelCatalogue({
      base,
      accounts: accountCatalogue,
      actorId: "person-1",
    }).read();
    expect(read.accountBacked).toBe(true);
    expect(
      read.models.find((model) => model.id === "deepseek/deepseek-v4.1-flash"),
    ).toMatchObject({
      efforts: ["low", "high"],
      account: { id: "p-commandcode" },
    });
  });

  test("a CommandCode model of another family gains no max", async () => {
    const models = await subject(() => undefined).modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(
      models.find((model) => model.id === "moonshotai/Kimi-K2.6")?.efforts,
    ).toBeUndefined();
  });
});

describe("a sign-in the provider no longer takes (#365)", () => {
  test("a 401 listing marks the account to reconnect, and a working one clears it", async () => {
    const codex = account("p-codex", "openai-codex", "ChatGPT", "d13af7");
    const updates: { id: string; data: Record<string, unknown> }[] = [];
    let answer = 401;
    const rows = { person: [codex], company: [] as Row[] };
    const subject = createAccountModelCatalogue({
      store: {
        ...store(rows),
        async update(
          _scope: unknown,
          id: string,
          data: Record<string, unknown>,
        ) {
          updates.push({ id, data });
          Object.assign(codex, data);
          return [];
        },
      } as unknown as ModelAccountStore,
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch: fetcher(() =>
        answer === 401
          ? new Response("{}", { status: 401 })
          : Response.json(listing(["gpt-6.1-terra"])),
      ).fetch,
      now: () => NOW,
      refreshMs: 0,
      log: () => undefined,
    });
    await subject.refreshScope({ kind: "person", userId: "person-1" });
    expect(updates).toEqual([
      {
        id: "p-codex",
        data: { status: "reconnect", lastError: "sign_in_expired" },
      },
    ]);
    await subject.refreshScope({ kind: "person", userId: "person-1" });
    expect(updates).toHaveLength(1);
    answer = 200;
    await subject.refreshScope({ kind: "person", userId: "person-1" });
    expect(updates.at(-1)).toEqual({
      id: "p-codex",
      data: { status: "ok", lastError: null },
    });
  });

  test("an account switched off is never offered to a run, and turning it on offers it again", async () => {
    const on = account("p-on", "openai-api", "Ligada");
    const off = {
      ...account("p-off", "openai-api", "Desligada"),
      enabled: false,
    };
    const subject = createAccountModelCatalogue({
      store: store({ person: [off, on], company: [] }),
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: () => undefined,
      fetch: fetcher(() => Response.json(listing(["gpt-6.1-terra"]))).fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });
    const models = await subject.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(models.map((model) => model.account?.id)).toEqual(["p-on"]);

    // The row survives; switching it on is enough for the catalogue to offer it again.
    off.enabled = true;
    const after = await subject.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(after.map((model) => model.account?.id).sort()).toEqual([
      "p-off",
      "p-on",
    ]);
  });
});
