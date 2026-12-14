import { describe, expect, test } from "bun:test";
import { createModelChoices } from "../src/channels/model-choice";
import type { AccountModelCatalogue } from "../src/model-accounts/catalogue";
import {
  createActorModelCatalogue,
  ModelUnavailableError,
} from "../src/model-accounts/catalogue-for-actor";
import { createModelCatalogue } from "../src/model-catalogue";

/*
 * #188, the path a run takes when the model saved on the Bot is not one the connected account
 * serves. The catalogue's `choose` is exercised through `forRun`, which is the entry point shared
 * by a routine, a handoff and a conversation: the person's pick first, the agent's saved model
 * second, the default last. What is under test is that the second one cannot reach the provider
 * with a plan it does not have, and that the run is told which model answered and why.
 */
const KEY = "sk-proj-not-a-real-key-0123456789";

const astra = {
  id: "gpt-6-astra",
  label: "GPT-6 Astra",
  tier: "current" as const,
  isNew: true,
  vendor: "openai",
  provider: "opencode-go",
  efforts: ["low", "high"],
  account: {
    id: "acc-open",
    label: "OpenCode Go",
    via: "subscription" as const,
  },
};
const deepSeek = {
  ...astra,
  id: "deepseek/deepseek-v4.1-flash",
  label: "DeepSeek V4.1 Flash",
  vendor: "deepseek",
  efforts: ["max"],
};
const luna = {
  ...astra,
  id: "gpt-6-luna",
  label: "GPT-6 Luna",
  account: { id: "acc-gpt", label: "ChatGPT", via: "subscription" as const },
};

function accounts(rows: unknown[]) {
  return {
    async modelsFor() {
      return rows;
    },
    async routeFor(input: { accountId: string }) {
      const row = rows.find(
        (entry) =>
          (entry as { account?: { id: string } }).account?.id ===
          input.accountId,
      ) as { account: { id: string }; provider: string } | undefined;
      if (!row) return null;
      return {
        accountId: row.account.id,
        poolProvider: row.provider,
        via: "subscription" as const,
      };
    },
    async refreshScope() {},
  } as unknown as AccountModelCatalogue;
}

const base = () =>
  createModelCatalogue({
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

/** The conversation row: this run picked nothing for its thread. */
const emptyConversation = {
  select: () => ({
    from: () => ({
      where: () => ({ limit: async () => [] }),
    }),
  }),
};

function choices(savedAgentModel: {
  provider: string;
  model: string;
  effort?: string;
}) {
  const catalogue = createActorModelCatalogue({
    base: base(),
    accounts: accounts([{ ...astra, notInPlan: true }, deepSeek]),
    actorId: "person-1",
    installationCanRun: async () => false,
    locale: "en",
  });
  return {
    catalogue,
    choices: createModelChoices({
      database: emptyConversation as never,
      model: { provider: "openai" } as never,
      catalogue,
      agentModel: async () => ({ model: savedAgentModel, fallback: null }),
    }),
  };
}

describe("#188 a run resolves the saved model against the connected accounts", () => {
  test("the agent's refused model is replaced by the account default and carries the warning", async () => {
    const { choices: runs } = choices({
      provider: "opencode-go",
      model: "gpt-6-astra",
      effort: "high",
    });

    const choice = await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
    });

    expect(choice.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(choice.route).toMatchObject({ accountId: "acc-open" });
    expect(choice.effort).toBe("max");
    expect(choice.substitution?.reason).toBe("not_in_plan");
    expect(choice.substitution?.notice).toContain("Ran with deepseek");
    // The runner reads it once, then it is gone.
    expect(runs.noticeForThread("thread-1")).toBe(
      choice.substitution?.notice ?? "",
    );
    expect(runs.noticeForThread("thread-1")).toBeUndefined();
  });

  test("a served model is not substituted and leaves no warning", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([luna]),
      actorId: "person-1",
      installationCanRun: async () => false,
    });
    const runs = createModelChoices({
      database: emptyConversation as never,
      model: { provider: "openai" } as never,
      catalogue,
      agentModel: async () => ({
        model: { provider: "openai", model: "gpt-6-luna" },
        fallback: null,
      }),
    });

    const choice = await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
    });

    expect(choice).toMatchObject({
      model: "gpt-6-luna",
      route: { accountId: "acc-gpt" },
    });
    expect(choice.substitution).toBeUndefined();
    expect(runs.noticeForThread("thread-1")).toBeUndefined();
  });

  test("with no connected account, the run refuses before calling a provider", async () => {
    const catalogue = createActorModelCatalogue({
      base: base(),
      accounts: accounts([]),
      actorId: "person-1",
      installationCanRun: async () => false,
      locale: "pt-BR",
    });
    const runs = createModelChoices({
      database: emptyConversation as never,
      model: { provider: "openai" } as never,
      catalogue,
      agentModel: async () => ({
        model: { provider: "opencode-go", model: "gpt-6-astra" },
        fallback: null,
      }),
    });

    await expect(
      runs.forRun("person-1", "thread-1", { agentId: "agent-1" }),
    ).rejects.toBeInstanceOf(ModelUnavailableError);
  });
});
