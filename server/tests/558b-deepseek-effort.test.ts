import { describe, expect, test } from "bun:test";
import type { AccountModelCatalogue } from "../src/model-accounts/catalogue";
import { createActorModelCatalogue } from "../src/model-accounts/catalogue-for-actor";
import { createModelCatalogue, type ModelOption } from "../src/model-catalogue";

/*
 * #558b: DeepSeek runs at `max`, always — including the account a billing refusal switched to.
 * The production fallback came out at `high` because both listings offered it and the saved effort
 * survived. The rule overrides a saved lower level only where the listing offers `max`.
 */
const KEY = "sk-proj-not-a-real-key-0123456789";

const commandCode: ModelOption = {
  id: "deepseek/deepseek-v4.1-flash",
  label: "DeepSeek V4.1 Flash",
  tier: "current",
  isNew: false,
  vendor: "deepseek",
  provider: "commandcode",
  efforts: ["low", "high", "max"],
  account: { id: "acc-cc", label: "CommandCode", via: "key" },
};
const openCode: ModelOption = {
  ...commandCode,
  id: "deepseek-v4.1-flash",
  provider: "opencode-go",
  account: { id: "acc-open", label: "OpenCode Go", via: "subscription" },
};
const deepSeekWithoutMax: ModelOption = {
  ...commandCode,
  id: "deepseek-old",
  efforts: ["low", "high"],
};
const luna: ModelOption = {
  ...commandCode,
  id: "gpt-6-luna",
  label: "GPT-6 Luna",
  vendor: "openai",
  provider: "opencode-go",
  efforts: ["low", "high"],
  account: openCode.account,
};

function accounts(rows: readonly ModelOption[]): AccountModelCatalogue {
  return {
    async modelsFor() {
      return rows;
    },
    async routeFor(input: { accountId: string }) {
      const row = rows.find((entry) => entry.account?.id === input.accountId);
      if (!row?.account) return null;
      return {
        accountId: row.account.id,
        poolProvider: row.provider ?? "openai",
        via: row.account.via ?? "subscription",
      };
    },
    async refreshScope() {},
  } as unknown as AccountModelCatalogue;
}

function actor(rows: readonly ModelOption[]) {
  return createActorModelCatalogue({
    base: createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-6-astra" },
      apiKey: async () => KEY,
      environment: {},
      fetch: (async () =>
        Response.json({
          object: "list",
          data: [{ id: "gpt-6-astra", object: "model", created: 1 }],
        })) as typeof fetch,
      capabilitiesUrl: null,
    }),
    accounts: accounts(rows),
    actorId: "person-1",
    installationCanRun: async () => false,
  });
}

const choice = {
  model: commandCode.id,
  listed: true,
  effort: "high",
  route: {
    accountId: "acc-cc",
    poolProvider: "commandcode",
    via: "key" as const,
  },
};

describe("DeepSeek always thinks at max (#558b)", () => {
  test("the account a billing refusal switches to carries max, not the refused run's high", async () => {
    const candidates = await actor([commandCode, openCode]).billingFallbacks(
      choice,
    );

    expect(candidates[0]).toMatchObject({
      model: "deepseek-v4.1-flash",
      accountId: "acc-open",
      effort: "max",
    });
  });

  test("a person's own lower effort on DeepSeek is kept", async () => {
    const run = await actor([commandCode]).choose({
      model: commandCode.id,
      provider: "commandcode",
      accountId: "acc-cc",
      effort: "high",
    });

    expect(run.effort).toBe("high");
  });

  test("DeepSeek with no effort chosen runs at max", async () => {
    const run = await actor([commandCode]).choose({
      model: commandCode.id,
      provider: "commandcode",
      accountId: "acc-cc",
    });

    expect(run.effort).toBe("max");
  });

  test("another model keeps the effort that was saved", async () => {
    const run = await actor([luna]).choose({
      model: "gpt-6-luna",
      provider: "opencode-go",
      accountId: "acc-open",
      effort: "high",
    });

    expect(run.effort).toBe("high");
  });

  test("a DeepSeek listing without max keeps what it offers", async () => {
    const run = await actor([deepSeekWithoutMax]).choose({
      model: deepSeekWithoutMax.id,
      provider: "commandcode",
      accountId: "acc-cc",
      effort: "high",
    });

    expect(run.effort).toBe("high");
  });
});
