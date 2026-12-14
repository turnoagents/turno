import { describe, expect, test } from "bun:test";
import type { AccountModelCatalogue } from "../src/model-accounts/catalogue";
import {
  createActorModelCatalogue,
  ModelUnavailableError,
} from "../src/model-accounts/catalogue-for-actor";
import { createModelCatalogue } from "../src/model-catalogue";

/*
 * #544, the two defects in one place.
 *
 * 1. A NEW OR IMPORTED BOT WAS POINTED AT A MODEL ITS PLAN REFUSED. `notInPlan` marked the row in
 *    the picker and the same row could still be the catalogue's default, so the first message was
 *    "this model isn't in your plan" before the person had typed anything. The default now has to
 *    be a model the account can actually answer on.
 * 2. THE ACCOUNT COLUMN CAME FROM THE MODELS. An account whose `/models` came back empty — a plan
 *    mid-refresh, a provider that refused the listing for a moment — disappeared from the picker,
 *    and with it the only way to choose that plan. The catalogue now carries the accounts as
 *    themselves.
 */
const KEY = "sk-proj-not-a-real-key-0123456789";

const commandCodeAstra = {
  id: "gpt-6-astra",
  label: "GPT-6 Astra",
  tier: "current" as const,
  isNew: true,
  vendor: "openai",
  provider: "commandcode",
  account: { id: "acc-cc", label: "commandoCode", via: "key" as const },
};
const commandCodeDeepSeek = {
  ...commandCodeAstra,
  id: "deepseek/deepseek-v4.1-flash",
  label: "DeepSeek V4.1 Flash",
  vendor: "deepseek",
  efforts: ["max"],
};
const chatGptLuna = {
  id: "gpt-6-luna",
  label: "GPT-6 Luna",
  tier: "current" as const,
  isNew: false,
  vendor: "openai",
  provider: "openai",
  efforts: ["low", "high"],
  account: { id: "acc-gpt", label: "ChatGPT", via: "subscription" as const },
};

function accounts(
  rows: unknown[],
  options: {
    unreachable?: string[];
    columns?: Array<{
      id: string;
      label: string;
      via: "subscription" | "key";
      provider: string;
      modelsListed: boolean;
      needsReconnect?: boolean;
    }>;
  } = {},
) {
  const unreachable = new Set(options.unreachable ?? []);
  return {
    async modelsFor() {
      return rows;
    },
    async accountsFor() {
      return (
        options.columns ?? [
          {
            id: "acc-cc",
            label: "commandoCode",
            via: "key" as const,
            provider: "commandcode",
            modelsListed: true,
          },
          {
            id: "acc-gpt",
            label: "ChatGPT",
            via: "subscription" as const,
            provider: "openai-codex",
            modelsListed: true,
          },
        ]
      );
    },
    async routeFor(input: { accountId: string }) {
      if (unreachable.has(input.accountId)) return null;
      if (input.accountId === "acc-cc")
        return { accountId: "acc-cc", poolProvider: "commandcode", via: "key" };
      if (input.accountId === "acc-gpt")
        return {
          accountId: "acc-gpt",
          poolProvider: "openai-codex",
          via: "subscription",
        };
      return null;
    },
    async refreshScope() {},
  } as unknown as AccountModelCatalogue;
}

const base = (defaultModel = "gpt-6-astra") =>
  createModelCatalogue({
    model: { provider: "openai", defaultModel },
    apiKey: async () => KEY,
    environment: {},
    fetch: (async () =>
      Response.json({
        object: "list",
        data: [{ id: "gpt-6-astra", object: "model", created: 1 }],
      })) as typeof fetch,
    capabilitiesUrl: null,
  });

describe("#544 the default is a model that answers", () => {
  test("a model the plan refused is not the default, even when it is the saved one", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([
        { ...commandCodeAstra, notInPlan: true },
        commandCodeDeepSeek,
        chatGptLuna,
      ]),
      actorId: "person-1",
      installationCanRun: async () => false,
      deploymentDefault: async () => ({
        provider: "commandcode",
        model: "gpt-6-astra",
        accountBacked: true,
      }),
    });
    const read = await catalogue.read();
    expect(read.default).not.toBe("gpt-6-astra");
    const chosen = read.models.find((model) => model.id === read.default);
    expect(chosen?.notInPlan).not.toBe(true);
    expect(chosen?.account?.id).toBeTruthy();
    // And the run agrees with the picker.
    expect((await catalogue.choose(null)).model).toBe(read.default);
  });

  test("when every account model is refused, the installation's own answers", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([{ ...commandCodeAstra, notInPlan: true }]),
      actorId: "person-1",
      installationCanRun: async () => true,
    });
    const read = await catalogue.read();
    expect(read.default).toBe("gpt-6-astra");
  });
});

describe("#544 every working account appears, with its models", () => {
  test("the accounts travel as themselves, even the one whose listing came back empty", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([commandCodeAstra, commandCodeDeepSeek], {
        columns: [
          {
            id: "acc-cc",
            label: "commandoCode",
            via: "key",
            provider: "commandcode",
            modelsListed: true,
          },
          {
            id: "acc-gpt",
            label: "ChatGPT",
            via: "subscription",
            provider: "openai-codex",
            modelsListed: false,
          },
        ],
      }),
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(read.accounts?.map((account) => account.id)).toEqual([
      "acc-cc",
      "acc-gpt",
    ]);
    expect(
      read.accounts?.find((account) => account.id === "acc-gpt")?.modelsListed,
    ).toBe(false);
  });

  test("each account's models stay grouped under it, and a pick routes that account", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([commandCodeAstra, commandCodeDeepSeek, chatGptLuna]),
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const read = await catalogue.read();
    expect(
      read.models
        .filter((model) => model.account?.id === "acc-gpt")
        .map((m) => m.id),
    ).toEqual(["gpt-6-luna"]);
    expect(
      await catalogue.choose({
        model: "gpt-6-luna",
        accountId: "acc-gpt",
      }),
    ).toMatchObject({
      model: "gpt-6-luna",
      route: { accountId: "acc-gpt", poolProvider: "openai-codex" },
    });
  });
});

describe("#188 a saved model outside the connected plan", () => {
  test("the run answers on the account's default and carries the warning", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([
        { ...commandCodeAstra, notInPlan: true },
        commandCodeDeepSeek,
      ]),
      actorId: "person-1",
      installationCanRun: async () => false,
      locale: "en",
    });

    const choice = await catalogue.choose(
      { model: "gpt-6-astra", provider: "commandcode", effort: "high" },
      undefined,
      { requireRunnable: true },
    );

    expect(choice.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(choice.route).toMatchObject({ accountId: "acc-cc" });
    expect(choice.effort).toBe("max");
    expect(choice.substitution).toMatchObject({
      requested: "gpt-6-astra",
      chosen: "deepseek/deepseek-v4.1-flash",
      reason: "not_in_plan",
      notice:
        "Ran with deepseek/deepseek-v4.1-flash because gpt-6-astra isn't in the connected account's plan.",
    });
  });

  test("a free model never becomes the default while a paid one is served", async () => {
    const free = {
      ...commandCodeAstra,
      id: "beam-free",
      label: "Beam Free",
      provider: "custom-plan",
      account: { id: "acc-custom", label: "Custom", via: "key" as const },
    };
    const paid = {
      ...commandCodeAstra,
      id: "paid-model",
      label: "Paid Model",
      provider: "custom-plan",
      account: { id: "acc-custom", label: "Custom", via: "key" as const },
    };
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([free, paid]),
      actorId: "person-1",
      installationCanRun: async () => false,
    });

    const read = await catalogue.read();

    expect(read.default).toBe("paid-model");
    expect(read.models.some((model) => model.id === "beam-free")).toBe(true);
  });

  test("the warning speaks Portuguese on a pt-BR deployment", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([
        { ...commandCodeAstra, notInPlan: true },
        commandCodeDeepSeek,
      ]),
      actorId: "person-1",
      installationCanRun: async () => false,
      locale: "pt-BR",
    });

    const choice = await catalogue.choose({ model: "gpt-6-astra" });

    expect(choice.substitution?.notice).toBe(
      "Rodou com deepseek/deepseek-v4.1-flash porque gpt-6-astra não está no plano da conta conectada.",
    );
  });

  test("a model the account serves is used as saved, with no warning", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([chatGptLuna]),
      actorId: "person-1",
      installationCanRun: async () => false,
    });

    const choice = await catalogue.choose(
      { model: "gpt-6-luna", accountId: "acc-gpt", provider: "openai" },
      undefined,
      { requireRunnable: true },
    );

    expect(choice).toMatchObject({
      model: "gpt-6-luna",
      route: { accountId: "acc-gpt" },
    });
    expect(choice.substitution).toBeUndefined();
  });

  test("with no connected account and no key, the run refuses before the provider", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([]),
      actorId: "person-1",
      installationCanRun: async () => false,
      locale: "en",
    });

    await expect(
      catalogue.choose({ model: "gpt-6-astra" }, undefined, {
        requireRunnable: true,
      }),
    ).rejects.toBeInstanceOf(ModelUnavailableError);
    await expect(
      catalogue.choose({ model: "gpt-6-astra" }, undefined, {
        requireRunnable: true,
      }),
    ).rejects.toThrow(
      "This run has no model to answer on: no connected account serves a model.",
    );
    // The picker still reads; only a run refuses.
    expect((await catalogue.choose({ model: "gpt-6-astra" })).model).toBe(
      "gpt-6-astra",
    );
  });
});
