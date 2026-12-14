import { describe, expect, test } from "bun:test";
import type { AccountModelCatalogue } from "../src/model-accounts/catalogue";
import { createAccountModelCatalogue } from "../src/model-accounts/catalogue";
import { createActorModelCatalogue } from "../src/model-accounts/catalogue-for-actor";
import { createModelCatalogue } from "../src/model-catalogue";

const KEY = "sk-proj-not-a-real-key-0123456789";

function base(allowlistModels: string[]) {
  return createModelCatalogue({
    model: { provider: "openai", defaultModel: "gpt-5.5" },
    apiKey: async () => KEY,
    environment: {},
    fetch: (async () =>
      Response.json({
        object: "list",
        data: [
          { id: "gpt-5.5", object: "model", created: 1 },
          { id: "gpt-6.1-terra", object: "model", created: 2 },
        ],
      })) as typeof fetch,
    capabilitiesUrl: null,
    allowlist: () => ({ enabled: true, models: allowlistModels }),
  });
}

const accountModel = {
  id: "gpt-6.1-terra",
  label: "GPT-6.1 Terra",
  tier: "current" as const,
  isNew: true,
  vendor: "openai",
  efforts: ["low", "high"],
  provider: "openai",
  account: { id: "account-1", label: "Minha OpenAI", via: "key" },
};

const companyModel = {
  id: "claude-sonnet-5-5",
  label: "Claude Sonnet 5.5",
  tier: "current" as const,
  isNew: false,
  vendor: "anthropic",
  efforts: ["low", "high"],
  provider: "anthropic",
  account: { id: "account-company", label: "Claude da empresa", via: "key" },
};

const xaiModel = {
  id: "grok-4",
  label: "Grok 4",
  tier: "current" as const,
  isNew: true,
  vendor: "xai",
  provider: "xai",
  account: { id: "account-xai", label: "Grok da pessoa", via: "subscription" },
};

function accounts(
  personal: (typeof accountModel)[],
  company: (typeof companyModel)[] | (typeof accountModel)[],
) {
  return {
    async modelsFor(input: { companyOnly?: boolean }) {
      return input.companyOnly ? company : [...personal, ...company];
    },
    async routeFor(input: { accountId: string }) {
      if (input.accountId === "account-1")
        return {
          accountId: "account-1",
          poolProvider: "openai-api",
          via: "key",
        };
      if (input.accountId === "account-company")
        return {
          accountId: "account-company",
          poolProvider: "anthropic",
          via: "key",
        };
      if (input.accountId === "account-xai")
        return {
          accountId: "account-xai",
          poolProvider: "xai",
          via: "subscription",
        };
      return null;
    },
    async refreshScope() {},
  } as unknown as AccountModelCatalogue;
}

describe("whether the catalogue can actually run", () => {
  test("without an installation key and without an account, the fallback model is not usable", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5"]),
      accounts: accounts([], []),
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.models.map((model) => model.id)).toContain("gpt-5.5");
    expect(read.choosable).toBe(false);
    expect(read.usable).toBe(false);
  });

  test("an installation key makes the catalogue usable", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5"]),
      accounts: accounts([], []),
      actorId: "person-1",
      installationCanRun: async () => true,
    });
    expect((await catalogue.read()).usable).toBe(true);
  });

  test("a connected account makes the catalogue usable without an installation key", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6.1-terra"]),
      accounts: accounts([accountModel], []),
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.usable).toBe(true);
    expect(read.accountBacked).toBe(true);
  });
});

describe("the actor's catalogue", () => {
  test("adds the actor's account models to the installation's, in order", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6.1-terra"]),
      accounts: accounts([accountModel], [companyModel]),
      actorId: "person-1",
    });
    const read = await catalogue.read();
    expect(read.models.map((model) => model.id)).toEqual([
      "gpt-6.1-terra",
      "gpt-5.5",
    ]);
    expect(read.models[0]).toMatchObject({
      provider: "openai",
      account: { id: "account-1", label: "Minha OpenAI", via: "key" },
      efforts: ["low", "high"],
    });
    expect(read.defaultProvider).toBe("openai");
    expect(read.accountBacked).toBe(true);
    expect(read.choosable).toBe(true);
  });

  test("the admin allowlist filters an account model by provider/model", async () => {
    const visible = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6.1-terra"]),
      accounts: accounts([accountModel], [companyModel]),
      actorId: "person-1",
    });
    expect((await visible.read()).models.map((model) => model.id)).toContain(
      "gpt-6.1-terra",
    );

    const hidden = createActorModelCatalogue({
      base: base(["openai/gpt-5.5"]),
      accounts: accounts([accountModel], [companyModel]),
      actorId: "person-1",
    });
    expect((await hidden.read()).models.map((model) => model.id)).not.toContain(
      "gpt-6.1-terra",
    );
  });

  test("an account model from another vendor is offered and allowed by provider/model", async () => {
    const onlyXai = {
      async modelsFor(input: { companyOnly?: boolean }) {
        return input.companyOnly ? [] : [xaiModel];
      },
      async routeFor() {
        return {
          accountId: "account-xai",
          poolProvider: "xai",
          via: "subscription",
        };
      },
      async refreshScope() {},
    } as unknown as AccountModelCatalogue;
    const visible = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "xai/grok-4"]),
      accounts: onlyXai,
      actorId: "person-1",
    });
    expect((await visible.read()).models.map((model) => model.id)).toContain(
      "grok-4",
    );
    expect(
      await visible.choose({ model: "grok-4", effort: null }),
    ).toMatchObject({
      model: "grok-4",
      vendor: "xai",
      route: {
        accountId: "account-xai",
        poolProvider: "xai",
        via: "subscription",
      },
    });

    const hidden = createActorModelCatalogue({
      base: base(["openai/gpt-5.5"]),
      accounts: onlyXai,
      actorId: "person-1",
    });
    expect((await hidden.read()).models.map((model) => model.id)).not.toContain(
      "grok-4",
    );
  });

  test("an account default is shown and routed when nobody picked", async () => {
    const onlyXai = {
      async modelsFor() {
        return [xaiModel];
      },
      async routeFor() {
        return {
          accountId: "account-xai",
          poolProvider: "xai",
          via: "subscription",
        };
      },
      async refreshScope() {},
    } as unknown as AccountModelCatalogue;
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "xai/grok-4"]),
      accounts: onlyXai,
      actorId: "person-1",
      deploymentDefault: async () => ({
        provider: "xai",
        model: "grok-4",
        accountBacked: true,
      }),
    });
    const read = await catalogue.read();
    expect(read.default).toBe("grok-4");
    expect(read.defaultProvider).toBe("xai");
    expect(await catalogue.choose(null)).toMatchObject({
      model: "grok-4",
      vendor: "xai",
      route: {
        accountId: "account-xai",
        poolProvider: "xai",
        via: "subscription",
      },
    });
    expect((await catalogue.available()).default).toBe("grok-4");
  });

  test("an OpenAI subscription default is shown under openai and routed to the plan", async () => {
    const gptPlan = {
      id: "gpt-6-sol",
      label: "GPT-6 Sol",
      tier: "current" as const,
      isNew: true,
      vendor: "openai",
      provider: "openai",
      account: { id: "account-gpt", label: "ChatGPT", via: "subscription" },
    };
    const onlyPlan = {
      async modelsFor() {
        return [gptPlan];
      },
      async routeFor() {
        return {
          accountId: "account-gpt",
          poolProvider: "openai-codex",
          via: "subscription",
        };
      },
      async refreshScope() {},
    } as unknown as AccountModelCatalogue;
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6-sol"]),
      accounts: onlyPlan,
      actorId: "person-1",
      deploymentDefault: async () => ({
        provider: "openai-chatgpt",
        model: "gpt-6-sol",
        accountBacked: true,
      }),
    });
    const read = await catalogue.read();
    expect(read.default).toBe("gpt-6-sol");
    expect(read.defaultProvider).toBe("openai");
    expect(await catalogue.choose(null)).toMatchObject({
      model: "gpt-6-sol",
      vendor: "openai",
      route: {
        accountId: "account-gpt",
        poolProvider: "openai-codex",
        via: "subscription",
      },
    });
  });

  test("an account default pays the company, never a person with the same model", async () => {
    const personGrok = {
      ...xaiModel,
      account: {
        id: "account-person-xai",
        label: "Meu Grok",
        via: "subscription" as const,
      },
    };
    const companyGrok = {
      ...xaiModel,
      account: {
        id: "account-company-xai",
        label: "Grok da empresa",
        via: "subscription" as const,
      },
    };
    const split = {
      async modelsFor(input: { companyOnly?: boolean }) {
        return input.companyOnly ? [companyGrok] : [personGrok, companyGrok];
      },
      async routeFor(input: { companyOnly?: boolean; accountId: string }) {
        if (input.companyOnly && input.accountId === "account-company-xai")
          return {
            accountId: "account-company-xai",
            poolProvider: "xai",
            via: "subscription" as const,
          };
        if (!input.companyOnly && input.accountId === "account-person-xai")
          return {
            accountId: "account-person-xai",
            poolProvider: "xai",
            via: "subscription" as const,
          };
        return null;
      },
      async refreshScope() {},
    } as unknown as AccountModelCatalogue;
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "xai/grok-4"]),
      accounts: split,
      actorId: "person-1",
      deploymentDefault: async () => ({
        provider: "xai",
        model: "grok-4",
        accountBacked: true,
      }),
    });
    expect(await catalogue.choose(null)).toMatchObject({
      model: "grok-4",
      route: {
        accountId: "account-company-xai",
        poolProvider: "xai",
      },
    });
  });

  test("the same model remains separately selectable and routes the requested account", async () => {
    const one = {
      ...accountModel,
      account: { ...accountModel.account, id: "one" },
    };
    const two = {
      ...accountModel,
      account: { ...accountModel.account, id: "two" },
    };
    const accountCatalogue = {
      async modelsFor() {
        return [one, two];
      },
      async routeFor(input: { accountId: string }) {
        return {
          accountId: input.accountId,
          poolProvider: "openai-api",
          via: "key",
        };
      },
      async refreshScope() {},
    } as unknown as AccountModelCatalogue;
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6.1-terra"]),
      accounts: accountCatalogue,
      actorId: "person-1",
    });
    const models = (await catalogue.read()).models.filter(
      (m) => m.id === one.id,
    );
    expect(models.map((m) => m.account?.id)).toEqual(["one", "two"]);
    expect(
      await catalogue.choose({
        model: one.id,
        provider: "openai",
        accountId: "two",
        effort: "high",
      }),
    ).toMatchObject({
      model: one.id,
      effort: "high",
      route: { accountId: "two" },
    });
  });

  test("an installation default keeps its old route even when an account serves it", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6.1-terra"]),
      accounts: accounts([accountModel], [companyModel]),
      actorId: "person-1",
      deploymentDefault: async () => ({
        provider: "openai",
        model: "gpt-5.5",
        accountBacked: false,
      }),
    });
    expect(await catalogue.choose(null)).toMatchObject({
      model: "gpt-5.5",
    });
    expect((await catalogue.choose(null)).route).toBeUndefined();
  });

  test("the admin available view includes company accounts, unfiltered", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5"]),
      accounts: accounts([accountModel], [companyModel]),
      actorId: "admin-1",
    });
    const available = await catalogue.available();
    expect(available.models.map((model) => model.id)).toEqual([
      "gpt-6.1-terra",
      "gpt-5.5",
      "claude-sonnet-5-5",
    ]);
    expect(available.models.at(-1)).toMatchObject({
      provider: "anthropic",
      account: { id: "account-company" },
    });
    expect(available.listed).toBe(true);
    expect(available.defaultProvider).toBe("openai");
    expect(available.accountBacked).toBe(true);
  });

  test("a run can pick an account model and its effort, and cannot pick an unlisted one", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6.1-terra"]),
      accounts: accounts([accountModel], [companyModel]),
      actorId: "person-1",
    });
    expect(
      await catalogue.choose({ model: "gpt-6.1-terra", effort: "high" }),
    ).toEqual({
      model: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      route: {
        accountId: "account-1",
        poolProvider: "openai-api",
        via: "key",
      },
      effort: "high",
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
      listed: true,
    });
    expect(await catalogue.allows("not-listed")).toBe(false);
  });
});

/*
 * UI-POLISH: the CEO's second finding — a plan connected and the picker still showed one model and
 * refused to open. The installation's own listing had a single model (the operator's, from the
 * gateway), and `choosable` is `models.length > 1`; with the account's models merged in, the list
 * grows and the picker must be usable. This is the server half of that: the account's models reach
 * `read()`, the flag turns true, and `accountBacked` says the list is no longer the installation's
 * alone.
 */
test("a connected account's models make the catalogue choosable, even from a one-model base", async () => {
  const base = createModelCatalogue({
    model: { provider: "openai", defaultModel: "gpt-6-astra" },
    apiKey: async () => KEY,
    environment: {},
    // The gateway listing the operator configured: one model, exactly the CEO's screen.
    fetch: (async () =>
      Response.json({
        object: "list",
        data: [{ id: "gpt-6-astra", object: "model", created: 1 }],
      })) as typeof fetch,
    capabilitiesUrl: null,
  });
  expect((await base.read()).choosable).toBe(false);

  const catalogue = createActorModelCatalogue({
    base,
    accounts: accounts([accountModel], []),
    actorId: "person-1",
  });
  const read = await catalogue.read();
  expect(read.models.map((model) => model.id)).toEqual(
    expect.arrayContaining(["gpt-6-astra", "gpt-6.1-terra"]),
  );
  expect(read.choosable).toBe(true);
  expect(read.accountBacked).toBe(true);
  // The account that serves the second model is named on it, so the picker can say whose it is.
  expect(
    read.models.find((model) => model.id === "gpt-6.1-terra"),
  ).toMatchObject({
    account: { id: "account-1" },
  });
});

/*
 * UI-POLISH (#90): the whole chain the CEO's picker reads. The installation lists one model (the
 * gateway's "GPT-6 Astra"); a ChatGPT plan is connected and its listing — Codex's own shape,
 * `{"models":[{"slug":…}]}`, hidden rows in `visibility` — is read through the account catalogue.
 * The join this file owns must keep the plan's models and turn the catalogue choosable, which is
 * what lets the picker open. Read as `id` alone, the plan contributed nothing and the screen stayed
 * exactly as the CEO reported it.
 */
test("a plan's listing joins the installation's one model and turns the catalogue choosable", async () => {
  const installation = createModelCatalogue({
    model: { provider: "openai", defaultModel: "gpt-6-astra" },
    apiKey: async () => KEY,
    environment: {},
    fetch: (async () =>
      Response.json({
        object: "list",
        data: [{ id: "gpt-6-astra", object: "model", created: 1 }],
      })) as typeof fetch,
    capabilitiesUrl: null,
  });
  expect((await installation.read()).choosable).toBe(false);

  const planRow = {
    id: "plan-account",
    ownerType: "person" as const,
    ownerUserId: "person-1",
    provider: "openai-codex",
    label: "ChatGPT do CEO",
    kind: "subscription" as const,
    poolEntryId: "pool-plan",
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(0),
  };
  const listing = {
    models: [
      {
        slug: "gpt-6.1-terra",
        display_name: "GPT-6.1 Terra",
        visibility: "list",
        priority: 1,
        supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
        default_reasoning_level: "low",
      },
      { slug: "gpt-6.1-sol", visibility: "list", priority: 2 },
      { slug: "gpt-hidden", visibility: "hide", priority: 3 },
    ],
  };
  /*
   * The account catalogue's own reading, over a proxy that answers like the plan's backend: a
   * listing asked without a client version is refused, which is the 404 the CEO's screen hit.
   */
  const accounts = createAccountModelCatalogue({
    store: { list: async () => [planRow] } as never,
    proxyFor: async () => ({
      token: "profile-token",
      baseUrlFor: () => "http://proxy/p/openai-codex/v1",
    }),
    capabilitiesFor: () => undefined,
    fetch: (async (input: string | URL | Request) =>
      new URL(String(input)).searchParams.get("client_version")
        ? Response.json(listing)
        : new Response("{}", { status: 404 })) as typeof fetch,
  });
  const read = await createActorModelCatalogue({
    base: installation,
    accounts,
    actorId: "person-1",
  }).read();
  expect(read.models.map((model) => model.id)).toEqual(
    expect.arrayContaining(["gpt-6-astra", "gpt-6.1-terra", "gpt-6.1-sol"]),
  );
  expect(read.models.map((model) => model.id)).not.toContain("gpt-hidden");
  expect(read.choosable).toBe(true);
  expect(read.accountBacked).toBe(true);
  expect(
    read.models.find((model) => model.id === "gpt-6.1-terra"),
  ).toMatchObject({ label: "GPT-6.1 Terra", account: { id: "plan-account" } });
});

/*
 * MODEL-DEFAULT-PLAN (#198): a person with a working ChatGPT plan creates a Bot and sends the first
 * message. With no installation key the catalogue default was the installation's gpt-6-astra, and
 * the run failed "Model credential is not configured" although the person's plan could answer.
 */
describe("#316: a connected account's own flagship is the default", () => {
  const commandCodeGpt = {
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    tier: "current" as const,
    isNew: true,
    vendor: "openai",
    provider: "commandcode",
    account: {
      id: "account-command",
      label: "CommandCode-1",
      via: "key" as const,
    },
  };
  const commandCodeDeepSeek = {
    id: "deepseek/deepseek-v4.1-flash",
    label: "DeepSeek V4.1 Flash",
    tier: "current" as const,
    isNew: true,
    vendor: "deepseek",
    provider: "commandcode",
    efforts: ["max"],
    account: {
      id: "account-command",
      label: "CommandCode-1",
      via: "key" as const,
    },
  };
  const commandCode = {
    async modelsFor() {
      // The provider lists GPT-6 Astra before the DeepSeek line, which is exactly how the bug
      // looked: the installation model came back first and claimed the default.
      return [commandCodeGpt, commandCodeDeepSeek];
    },
    async routeFor(input: { accountId: string }) {
      return input.accountId === "account-command"
        ? {
            accountId: "account-command",
            poolProvider: "commandcode",
            via: "key" as const,
          }
        : null;
    },
    async refreshScope() {},
  } as unknown as AccountModelCatalogue;

  test("only CommandCode leads with DeepSeek 4.1 and routes that account", async () => {
    const catalogue = createActorModelCatalogue({
      base: base([
        "commandcode/gpt-6-astra",
        "commandcode/deepseek/deepseek-v4.1-flash",
      ]),
      accounts: commandCode,
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.default).toBe("deepseek/deepseek-v4.1-flash");
    expect(read.defaultProvider).toBe("commandcode");
    expect(await catalogue.choose(null)).toMatchObject({
      model: "deepseek/deepseek-v4.1-flash",
      vendor: "commandcode",
      route: {
        accountId: "account-command",
        poolProvider: "commandcode",
      },
    });
  });

  test("only OpenAI still leads with GPT-6 Astra", async () => {
    const openAiAstra = {
      ...accountModel,
      id: "gpt-6-astra",
      label: "GPT-6 Astra",
    };
    const onlyOpenAi = {
      async modelsFor() {
        return [openAiAstra];
      },
      async routeFor() {
        return {
          accountId: "account-1",
          poolProvider: "openai-api",
          via: "key" as const,
        };
      },
      async refreshScope() {},
    } as unknown as AccountModelCatalogue;
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-6-astra"]),
      accounts: onlyOpenAi,
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.default).toBe("gpt-6-astra");
    expect(read.defaultProvider).toBe("openai");
  });

  test("no account leaves the catalog unusable, for the Choose model screen", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-6-astra"]),
      accounts: accounts([], []),
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.usable).toBe(false);
    expect(read.choosable).toBe(false);
  });
});

describe("the default when the installation cannot run", () => {
  const planModel = {
    id: "gpt-6-sol",
    label: "GPT-6 Sol",
    tier: "current" as const,
    isNew: true,
    vendor: "openai",
    provider: "openai",
    account: {
      id: "account-plan",
      label: "ChatGPT",
      via: "subscription" as const,
    },
  };
  const planAccounts = {
    async modelsFor(input: { companyOnly?: boolean }) {
      return input.companyOnly ? [] : [planModel];
    },
    async routeFor(input: { accountId: string }) {
      return input.accountId === "account-plan"
        ? {
            accountId: "account-plan",
            poolProvider: "openai-codex",
            via: "subscription" as const,
          }
        : null;
    },
    async refreshScope() {},
  } as unknown as AccountModelCatalogue;

  test("a new Bot without a saved model defaults to and routes the person's plan", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6-sol"]),
      accounts: planAccounts,
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.default).toBe("gpt-6-sol");
    expect(read.defaultProvider).toBe("openai");
    expect(await catalogue.choose(null)).toMatchObject({
      model: "gpt-6-sol",
      vendor: "openai",
      route: {
        accountId: "account-plan",
        poolProvider: "openai-codex",
        via: "subscription",
      },
    });
  });

  test("a saved installation model is not used when the installation has no key", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6-sol"]),
      accounts: planAccounts,
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    expect(await catalogue.choose({ model: "gpt-5.5" })).toMatchObject({
      model: "gpt-6-sol",
      route: { accountId: "account-plan", poolProvider: "openai-codex" },
    });
  });

  test("a fallback refuses an account that stopped listing the model and picks one that still does", async () => {
    const alternative = {
      ...planModel,
      account: {
        ...planModel.account,
        id: "account-plan-2",
        label: "ChatGPT 2",
      },
    };
    let listings = 0;
    const moving = {
      async modelsFor(input: { companyOnly?: boolean }) {
        if (input.companyOnly) return [];
        listings++;
        return listings === 1 ? [planModel] : [alternative];
      },
      async routeFor(input: { accountId: string }) {
        return input.accountId === "account-plan-2"
          ? {
              accountId: "account-plan-2",
              poolProvider: "openai-codex",
              via: "subscription" as const,
            }
          : null;
      },
      async refreshScope() {},
    } as unknown as AccountModelCatalogue;
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6-sol"]),
      accounts: moving,
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    expect(await catalogue.choose(null)).toMatchObject({
      model: "gpt-6-sol",
      route: {
        accountId: "account-plan-2",
        poolProvider: "openai-codex",
        via: "subscription",
      },
    });
  });

  test("with an installation key a connected account still leads with its own model and route", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "openai/gpt-6-sol"]),
      accounts: planAccounts,
      actorId: "person-1",
      installationCanRun: async () => true,
    });
    const read = await catalogue.read();
    expect(read.default).toBe("gpt-6-sol");
    const choice = await catalogue.choose(null);
    expect(choice.model).toBe("gpt-6-sol");
    expect(choice.route).toMatchObject({
      accountId: "account-plan",
      poolProvider: "openai-codex",
    });
  });

  test("a company account is the fallback when the person has no plan and no default is saved", async () => {
    const companyOnly = {
      async modelsFor(input: { companyOnly?: boolean }) {
        return input.companyOnly ? [companyModel] : [companyModel];
      },
      async routeFor(input: { companyOnly?: boolean; accountId: string }) {
        if (input.companyOnly && input.accountId === "account-company")
          return {
            accountId: "account-company",
            poolProvider: "anthropic",
            via: "key" as const,
          };
        return null;
      },
      async refreshScope() {},
    } as unknown as AccountModelCatalogue;
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "anthropic/claude-sonnet-5-5"]),
      accounts: companyOnly,
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.default).toBe("claude-sonnet-5-5");
    expect(read.defaultProvider).toBe("anthropic");
    expect(await catalogue.choose(null)).toMatchObject({
      model: "claude-sonnet-5-5",
      route: { accountId: "account-company", poolProvider: "anthropic" },
    });
  });

  test("a company account default still wins", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "anthropic/claude-sonnet-5-5"]),
      accounts: accounts([], [companyModel]),
      actorId: "person-1",
      deploymentDefault: async () => ({
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        accountBacked: true,
      }),
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.default).toBe("claude-sonnet-5-5");
    expect(await catalogue.choose(null)).toMatchObject({
      model: "claude-sonnet-5-5",
      route: { accountId: "account-company", poolProvider: "anthropic" },
    });
  });
});
/*
 * #197, the other half: a model whose account lost its vault entry must not be routed even when
 * it was the saved pick. The row still says "ok" in the database; the pool no longer lists the
 * entry. `choose` has to fall back to the installation's default, not hand the run a route that
 * fails at the proxy.
 */
describe("a saved pick whose account is gone", () => {
  const orphan = {
    id: "p-orphan",
    ownerType: "person" as const,
    ownerUserId: "person-1",
    provider: "openai-api",
    label: "OpenAI antiga",
    kind: "api_key" as const,
    poolEntryId: "pool-orphan",
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(0),
  };

  test("falls back to the installation's default, with no route", async () => {
    let listings = 0;
    const accounts = createAccountModelCatalogue({
      store: { list: async () => [orphan] } as never,
      companyAllowed: async () => false,
      pool: {
        async invoke() {
          return { accounts: [], strategy: "fill_first", createdId: null };
        },
      },
      proxyFor: async () => ({
        token: "profile-token",
        baseUrlFor: () => "http://proxy/p/openai-api/v1",
      }),
      capabilitiesFor: () => undefined,
      fetch: (async () => {
        listings++;
        return Response.json({ data: [{ id: "gpt-6.1-terra", created: 1 }] });
      }) as unknown as typeof fetch,
    });
    const forActor = createActorModelCatalogue({
      base: base(["openai/gpt-6.1-terra"]),
      accounts,
      actorId: "person-1",
    });

    const chosen = await forActor.choose({
      model: "gpt-6.1-terra",
      accountId: "p-orphan",
    });

    expect(chosen.model).toBe("gpt-5.5");
    expect(chosen.route).toBeUndefined();
    // The orphan's listing was never even fetched: the filter runs before the proxy call.
    expect(listings).toBe(0);
  });
});

/*
 * #197 + #198: with no installation key, a new Bot defaults to the first runnable account model.
 * A personal account whose vault entry is gone must not take that place: the company account is
 * the one that can run, so `read` shows its model and `choose` routes it in the company scope.
 */
describe("a personal orphan beside a working company account", () => {
  const personal = {
    id: "p-orphan",
    ownerType: "person" as const,
    ownerUserId: "person-1",
    provider: "openai-api",
    label: "OpenAI antiga",
    kind: "api_key" as const,
    poolEntryId: "pool-personal",
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(0),
  };
  const company = {
    ...personal,
    id: "c-ok",
    ownerType: "company" as const,
    ownerUserId: null,
    label: "OpenAI da empresa",
    poolEntryId: "pool-company",
  };
  const calls: (string | null)[] = [];
  const accounts = createAccountModelCatalogue({
    store: {
      async list(scope: { kind: string }) {
        return scope.kind === "company" ? [company] : [personal];
      },
    } as never,
    companyAllowed: async () => true,
    pool: {
      async invoke(scope: { kind: string }) {
        return {
          // The personal row's entry is gone; the company's is healthy.
          accounts:
            scope.kind === "company"
              ? [
                  {
                    id: "pool-company",
                    status: "ok",
                    pausedUntil: null,
                    lastErrorCode: null,
                  },
                ]
              : [],
          strategy: "fill_first",
          createdId: null,
        };
      },
    },
    proxyFor: async () => ({
      token: "profile-token",
      baseUrlFor: () => "http://proxy/p/openai-api/v1",
    }),
    capabilitiesFor: () => undefined,
    fetch: (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const account = url.searchParams.get("account");
      calls.push(account);
      return Response.json({
        data: [
          {
            id: account === "pool-company" ? "gpt-6-sol" : "gpt-6-astra",
            created: 1,
          },
        ],
      });
    }) as typeof fetch,
  });
  const catalogue = createActorModelCatalogue({
    base: base(["openai/gpt-6-astra", "openai/gpt-6-sol"]),
    accounts,
    actorId: "person-1",
    installationCanRun: async () => false,
  });

  test("read defaults to the company's model, not the personal orphan", async () => {
    const read = await catalogue.read();
    expect(read.default).toBe("gpt-6-sol");
    expect(read.models.some((model) => model.account?.id === "p-orphan")).toBe(
      false,
    );
    // The orphan's listing was never fetched: the status filter runs before the proxy.
    expect(calls).not.toContain("pool-personal");
  });

  test("choose routes the company account in the company scope", async () => {
    expect(await catalogue.choose(null)).toMatchObject({
      model: "gpt-6-sol",
      route: {
        accountId: "c-ok",
        poolProvider: "openai-api",
        via: "key",
      },
    });
  });
});

describe("a Claude plan in the actor's catalogue (#365)", () => {
  const planModel = {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    tier: "current" as const,
    isNew: false,
    vendor: "Anthropic",
    provider: "claude-code",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "max",
    account: {
      id: "plan-1",
      label: "pessoa@exemplo.com",
      via: "subscription" as const,
    },
  };

  /*
   * #456 REVERSED THIS TEST'S CONCLUSION. It used to assert that a plan is listed and nothing more:
   * never the default, never making the catalogue usable. That is precisely the defect the CEO hit
   * on the Mac — three plans connected, no installation key, and "Nenhum modelo pode rodar ainda".
   * A plan IS a way to run a Bot (the official CLI, `claudeCode: true`), so with nothing else
   * runnable it is both: the default and the reason the catalogue is usable.
   *
   * `accountBacked` stays false, and that remains right: it means "a proxied account model", which a
   * plan is not.
   */
  test("is listed for the picker, and is what runs when nothing else can", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "claude-code/claude-opus-5-5"]),
      accounts: accounts([], []),
      actorId: "person-1",
      installationCanRun: async () => false,
      agentOnlyModels: async () => [planModel],
    });
    const read = await catalogue.read();
    expect(
      read.models.some(
        (model) =>
          model.provider === "claude-code" && model.account?.id === "plan-1",
      ),
    ).toBe(true);
    expect(read.default).toBe("claude-opus-5-5");
    expect(read.usable).toBe(true);
    expect(read.accountBacked).toBe(false);
  });

  test("follows the admin allowlist like any other model", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5"]),
      accounts: accounts([], []),
      actorId: "person-1",
      agentOnlyModels: async () => [planModel],
    });
    const read = await catalogue.read();
    expect(read.models.some((model) => model.provider === "claude-code")).toBe(
      false,
    );
  });

  test("a failing plan reader leaves the catalogue as it was", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5", "claude-code/claude-opus-5-5"]),
      accounts: accounts([], []),
      actorId: "person-1",
      agentOnlyModels: async () => {
        throw new Error("claude auth status failed");
      },
    });
    const read = await catalogue.read();
    expect(read.models.map((model) => model.id)).toEqual(["gpt-5.5"]);
  });
});

/**
 * #456: a person whose ONLY model is a Claude plan must still be able to talk.
 *
 * THE CEO'S OWN CASE, on the Mac. Three Claude plans are connected and no installation key exists
 * (`hermes-profiles-sync-failed: The deployment's model key is missing`), so `installationCanRun`
 * is false. The plan's models are `agentOnlyModels` — they run a whole Bot through the official CLI
 * rather than routing a conversation through a proxy — and `usable` used to ignore them. The picker
 * therefore said "Nenhum modelo pode rodar ainda" while listing models that run perfectly well.
 *
 * The second assertion is the half that makes the first one useful: a catalogue declared usable with
 * a default that cannot start would move the failure from the picker to the first message.
 */
describe("a Claude plan is enough on its own (#456)", () => {
  const opus = {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    tier: "current" as const,
    isNew: false,
    vendor: "Anthropic",
    provider: "claude-code",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "max",
    account: {
      id: "plan-1",
      label: "pessoa@exemplo.com",
      via: "subscription" as const,
    },
  };
  const sonnet = {
    ...opus,
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
  };

  test("usable, and its default is a model of the plan — not the installation's", async () => {
    const catalogue = createActorModelCatalogue({
      // The installation lists its own model, which cannot run without the key.
      // The allowlist names the plan models: whether they are OFFERED is the previous test's
      // subject, and this block is about what happens once they are.
      base: base([
        "openai/gpt-5.5",
        "claude-code/claude-opus-5-5",
        "claude-code/claude-sonnet-5-5",
      ]),
      accounts: accounts([], []),
      actorId: "person-1",
      installationCanRun: async () => false,
      agentOnlyModels: async () => [opus, sonnet],
    });
    const read = await catalogue.read();
    expect(read.usable).toBe(true);
    // The installation's model cannot run and a plan can: it is not listed (CEO, 13/12).
    expect(read.models.map((model) => model.id)).not.toContain("gpt-5.5");
    expect(read.default).toBe("claude-opus-5-5");
    expect(read.defaultProvider).toBe("claude-code");
  });

  test("choose answers the same model the picker showed", async () => {
    const catalogue = createActorModelCatalogue({
      // The allowlist names the plan models: whether they are OFFERED is the previous test's
      // subject, and this block is about what happens once they are.
      base: base([
        "openai/gpt-5.5",
        "claude-code/claude-opus-5-5",
        "claude-code/claude-sonnet-5-5",
      ]),
      accounts: accounts([], []),
      actorId: "person-1",
      installationCanRun: async () => false,
      agentOnlyModels: async () => [opus, sonnet],
    });
    expect(await catalogue.choose(null)).toMatchObject({
      model: "claude-opus-5-5",
      vendor: "claude-code",
    });
  });

  test("an installation key still wins: the plan does not take over a working deployment", async () => {
    const catalogue = createActorModelCatalogue({
      // The allowlist names the plan models: whether they are OFFERED is the previous test's
      // subject, and this block is about what happens once they are.
      base: base([
        "openai/gpt-5.5",
        "claude-code/claude-opus-5-5",
        "claude-code/claude-sonnet-5-5",
      ]),
      accounts: accounts([], []),
      actorId: "person-1",
      installationCanRun: async () => true,
      agentOnlyModels: async () => [opus, sonnet],
    });
    const read = await catalogue.read();
    expect(read.usable).toBe(true);
    expect(read.default).toBe("gpt-5.5");
  });

  test("a person's own account still leads over the plan", async () => {
    const catalogue = createActorModelCatalogue({
      base: base([
        "openai/gpt-5.5",
        "openai/gpt-6.1-terra",
        "claude-code/claude-opus-5-5",
      ]),
      accounts: accounts([accountModel], []),
      actorId: "person-1",
      installationCanRun: async () => false,
      agentOnlyModels: async () => [opus, sonnet],
    });
    const read = await catalogue.read();
    expect(read.default).toBe("gpt-6.1-terra");
    expect(read.defaultProvider).toBe("openai");
  });

  test("the allowlist still decides whether the plan is offered at all", async () => {
    /*
     * An allowlist that does not name `claude-code` removes the plan entirely, so counting a plan as
     * "can run" must not become a way around the admin's list: the catalogue goes back to being
     * unusable rather than usable with nothing anybody may pick.
     */
    const catalogue = createActorModelCatalogue({
      base: base(["openai/gpt-5.5"]),
      accounts: accounts([], []),
      actorId: "person-1",
      installationCanRun: async () => false,
      agentOnlyModels: async () => [opus],
    });
    const read = await catalogue.read();
    expect(read.usable).toBe(false);
    expect(read.default).toBe("gpt-5.5");
  });
});

/**
 * #456 (acréscimo): an account appearing does not leave the person's catalogue saying the old thing.
 *
 * The catalogue is held for thirty seconds per person (see `actorCatalogues` in `index.ts`), and the
 * screen invalidates its own query when an account is connected. Without the server forgetting its
 * copy, the fresh query is answered from that cache: the person who has just connected a plan is
 * told there is nothing to run, which is the issue's complaint from the other side.
 *
 * The holding map is `index.ts`'s, not this module's, so what is proved here is the rule the map
 * obeys: a catalogue created for an actor is reusable, and `forget` is what makes the next read
 * build a new one. `createActorModelCatalogue` is the unit; the map's use of it is in `index.ts`.
 */
describe("the catalogue a person's account changes (#456)", () => {
  test("a second read of the same actor reuses the built catalogue", async () => {
    let built = 0;
    const factory = () => {
      built += 1;
      return createActorModelCatalogue({
        base: base(["openai/gpt-5.5"]),
        accounts: accounts([], []),
        actorId: "person-1",
        installationCanRun: async () => false,
      });
    };
    // The shape `catalogueForActor` keeps: a Map keyed by actor id.
    const held = new Map<string, ReturnType<typeof factory>>();
    const get = (id: string) => {
      const found = held.get(id);
      if (found) return found;
      const created = factory();
      held.set(id, created);
      return created;
    };
    await get("person-1").read();
    await get("person-1").read();
    expect(built).toBe(1);

    // Forgetting is the whole point: the next read builds again.
    held.delete("person-1");
    await get("person-1").read();
    expect(built).toBe(2);
  });
});

/**
 * #458, point 3: the account's preferred default matches the listing as the catalogue shapes it.
 *
 * TWO KEYS WERE WRONG, AND BOTH MADE THE DEFAULT THE INSTALLATION'S MODEL.
 *
 *  1. `PREFERRED_ACCOUNT_DEFAULT` is keyed by the POOL provider (`commandcode`), but a model's
 *     `provider` in a real listing is the VENDOR that makes it — `openai` for GPT-6 Astra,
 *     `deepseek` for the DeepSeek line (`catalogue.ts` sets `provider: groupProvider`, and
 *     `groupProvider` is `vendorOf(account.provider)`). Reading `first.provider` therefore missed
 *     every time and fell through to the installation default.
 *  2. The allowlist composes `provider/id`, and CommandCode's DeepSeek id already carries its route
 *     (`deepseek/deepseek-v4.1-flash`): composing gave `deepseek/deepseek/deepseek-v4.1-flash`,
 *     which matched nothing, so the model was dropped before the default was even chosen.
 *
 * The listing below is shaped the way the account really answers, which is what makes this a test of
 * the bug rather than of the fixture.
 */
describe("#458: a CommandCode account leads with its DeepSeek line", () => {
  /** `provider` is the vendor here, as `modelsFor` answers — not the pool's provider. */
  const gpt = {
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    tier: "current" as const,
    isNew: false,
    vendor: "openai",
    provider: "openai",
    account: { id: "acc-command", label: "CommandCode-1", via: "key" as const },
  };
  const deepseek = {
    id: "deepseek/deepseek-v4.1-flash",
    label: "DeepSeek V4.1 Flash",
    tier: "current" as const,
    isNew: false,
    vendor: "deepseek",
    provider: "deepseek",
    account: { id: "acc-command", label: "CommandCode-1", via: "key" as const },
  };
  const commandCode = {
    async modelsFor() {
      // GPT first, exactly as the account lists it: recency alone would pick the wrong model.
      return [gpt, deepseek];
    },
    async routeFor() {
      return {
        accountId: "acc-command",
        poolProvider: "commandcode",
        via: "key" as const,
      };
    },
    async refreshScope() {},
  } as unknown as AccountModelCatalogue;

  test("the default is the DeepSeek line, whichever vendor the model names", async () => {
    const catalogue = createActorModelCatalogue({
      /*
       * The allowlist names the DeepSeek line AS IT IS LISTED, which is the second half of the bug:
       * the composed key alone dropped it. Both spellings are accepted by the catalogue now, and
       * this is the one a deployment with CommandCode writes.
       */
      base: base(["openai/gpt-6-astra", "deepseek/deepseek-v4.1-flash"]),
      accounts: commandCode,
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.models.map((model) => model.id)).toContain(
      "deepseek/deepseek-v4.1-flash",
    );
    expect(read.default).toBe("deepseek/deepseek-v4.1-flash");
  });

  test("the composed spelling is accepted too, so an admin's list cannot silently drop the model", async () => {
    const catalogue = createActorModelCatalogue({
      // The spelling the allowlist screen composes for a vendor namespaced id.
      base: base([
        "openai/gpt-6-astra",
        "deepseek/deepseek/deepseek-v4.1-flash",
      ]),
      accounts: commandCode,
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.models.map((model) => model.id)).toContain(
      "deepseek/deepseek-v4.1-flash",
    );
    expect(read.default).toBe("deepseek/deepseek-v4.1-flash");
  });
});
