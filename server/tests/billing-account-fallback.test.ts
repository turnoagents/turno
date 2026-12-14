import { afterEach, describe, expect, test } from "bun:test";
import { Observable } from "rxjs";
import { runWithFallback } from "../src/agents/run-fallback";
import { createModelChoices } from "../src/channels/model-choice";
import { fallbackPlanForRun } from "../src/copilot";
import {
  accountOutOfCredit,
  clearAccountCooldowns,
  markAccountOutOfCredit,
  OUT_OF_CREDIT_COOLDOWN_MS,
} from "../src/model-accounts/account-cooldown";
import type { AccountModelCatalogue } from "../src/model-accounts/catalogue";
import { createActorModelCatalogue } from "../src/model-accounts/catalogue-for-actor";
import { sameModelFamily } from "../src/model-accounts/model-identity";
import { createModelCatalogue, type ModelOption } from "../src/model-catalogue";

/*
 * #558: a 402 is about the account, not the model. With the same model on another connected
 * account, the run moves there; with none, it takes the paid default of the first account whose
 * route still resolves. The primary account is the one the person's pick came from.
 */
const KEY = "sk-proj-not-a-real-key-0123456789";

afterEach(clearAccountCooldowns);

const primary: ModelOption = {
  id: "deepseek/deepseek-v4.1-flash",
  label: "DeepSeek V4.1 Flash",
  tier: "current" as const,
  isNew: false,
  vendor: "deepseek",
  provider: "commandcode",
  efforts: ["max"],
  account: { id: "acc-cc", label: "CommandCode", via: "key" as const },
};
const sameOnOpen: ModelOption = {
  ...primary,
  id: "deepseek-v4.1-flash",
  provider: "opencode-go",
  account: {
    id: "acc-open",
    label: "OpenCode Go",
    via: "subscription" as const,
  },
};
const otherOnOpen: ModelOption = {
  ...primary,
  id: "gpt-6-luna",
  label: "GPT-6 Luna",
  provider: "opencode-go",
  efforts: ["low", "high"],
  account: sameOnOpen.account,
};

function accounts(
  rows: readonly ModelOption[],
  noRoute: readonly string[] = [],
): AccountModelCatalogue {
  const blocked = new Set(noRoute);
  return {
    async modelsFor() {
      return rows;
    },
    async routeFor(input: { accountId: string }) {
      if (blocked.has(input.accountId)) return null;
      const row = rows.find((entry) => entry.account?.id === input.accountId);
      if (!row?.account) return null;
      return {
        accountId: row.account.id,
        poolProvider: row.provider,
        via: "subscription" as const,
      };
    },
    async refreshScope() {},
  } as unknown as AccountModelCatalogue;
}

function base() {
  return createModelCatalogue({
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
}

function actor(rows: readonly ModelOption[], noRoute: readonly string[] = []) {
  return createActorModelCatalogue({
    base: base(),
    accounts: accounts(rows, noRoute),
    actorId: "person-1",
    installationCanRun: async () => false,
  });
}

const primaryChoice = {
  model: primary.id,
  listed: true,
  route: {
    accountId: primary.account.id,
    poolProvider: primary.provider,
    via: "key" as const,
  },
};

describe("a billing refusal moves to another account (#558)", () => {
  test("the same model on another account comes first", async () => {
    const candidates = await actor([
      primary,
      sameOnOpen,
      otherOnOpen,
    ]).billingFallbacks(primaryChoice);

    expect(candidates[0]).toMatchObject({
      model: "deepseek-v4.1-flash",
      accountId: "acc-open",
      accountLabel: "OpenCode Go",
      provider: "opencode-go",
    });
  });

  test("with no account serving that model, the first account's paid default answers", async () => {
    const candidates = await actor([primary, otherOnOpen]).billingFallbacks({
      ...primaryChoice,
      model: "deepseek/unique-to-primary",
    });

    expect(candidates[0]).toMatchObject({
      model: "gpt-6-luna",
      accountId: "acc-open",
      accountLabel: "OpenCode Go",
    });
  });

  test("a deployment key that runs out of credit spends no person's account", async () => {
    const candidates = await actor([primary, sameOnOpen]).billingFallbacks({
      ...primaryChoice,
      route: undefined,
    });

    expect(candidates).toEqual([]);
  });

  test("an account without balance is not offered", async () => {
    const candidates = await actor(
      [primary, sameOnOpen, otherOnOpen],
      ["acc-open"],
    ).billingFallbacks(primaryChoice);

    expect(candidates).toEqual([]);
  });

  test("forRun carries the account plan for a billing or plan refusal", async () => {
    const catalogue = actor([primary, sameOnOpen, otherOnOpen]);
    const runs = createModelChoices({
      database: {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [] }),
          }),
        }),
      } as never,
      model: { provider: "openai" } as never,
      catalogue,
      billingFallbacks: async (_actorId, choice) =>
        catalogue.billingFallbacks(choice),
      agentModel: async () => ({
        model: {
          provider: primary.provider,
          model: primary.id,
          accountId: primary.account.id,
          effort: "max",
        },
        fallback: null,
      }),
    });

    const choice = await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
    });

    expect(choice.route).toMatchObject({ accountId: "acc-cc" });
    expect(choice.fallback).toMatchObject({
      policy: "automatic",
      onlyFor: ["provider_out_of_credit", "provider_model_not_in_plan"],
      candidates: [{ accountId: "acc-open", model: "deepseek-v4.1-flash" }],
    });
  });

  test("an agent fallback list does not swallow the account plan for a plan refusal (#553)", async () => {
    const catalogue = actor([primary, sameOnOpen, otherOnOpen]);
    const runs = createModelChoices({
      database: {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [] }),
          }),
        }),
      } as never,
      model: { provider: "openai" } as never,
      catalogue,
      locale: "pt-BR",
      billingFallbacks: async (_actorId, choice) =>
        catalogue.billingFallbacks(choice),
      agentModel: async () => ({
        model: {
          provider: primary.provider,
          model: primary.id,
          accountId: primary.account.id,
          effort: "max",
        },
        fallback: {
          policy: "ask",
          candidates: [
            {
              provider: "opencode-go",
              model: "gpt-6-luna",
              accountId: "acc-open",
              label: "GPT-6 Luna",
              accountLabel: "OpenCode Go",
            },
          ],
        },
      }),
    });

    const choice = await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
    });
    // The agent's list stays for the refusals it answers; a plan refusal gets the account plan.
    expect(choice.fallback?.policy).toBe("ask");
    expect(choice.fallback?.planRefusal).toMatchObject({
      policy: "automatic",
      onlyFor: ["provider_out_of_credit", "provider_model_not_in_plan"],
      candidates: [{ accountId: "acc-open", model: "deepseek-v4.1-flash" }],
    });
    /*
     * The plan the copilot records for the run is a COPY of this one. The real run never sees
     * `choice.fallback` itself, so every field has to survive the copy; this was the line that
     * did not, and the reserve account was never called (#553 r3).
     */
    const recorded = fallbackPlanForRun(choice.fallback!);
    expect(recorded.planRefusal).toEqual(choice.fallback!.planRefusal);

    // The plan the copy produced, through the real switch: the reserve account's model runs.
    const tried: Array<string | undefined> = [];
    await new Promise<void>((resolve, reject) => {
      runWithFallback({
        plan: () => recorded,
        attempt: (candidate) =>
          new Observable((subscriber) => {
            tried.push(candidate?.model);
            if (!candidate) {
              subscriber.next({
                type: "CUSTOM",
                name: "openbot.error",
                value: { code: "provider_model_not_in_plan" },
              } as never);
              subscriber.next({
                type: "RUN_ERROR",
                message: "not in this account's plan",
              } as never);
            } else {
              subscriber.next({
                type: "TEXT_MESSAGE_START",
                messageId: "answer",
                role: "assistant",
              } as never);
              subscriber.next({
                type: "TEXT_MESSAGE_CONTENT",
                messageId: "answer",
                delta: "ok",
              } as never);
              subscriber.next({ type: "RUN_FINISHED" } as never);
              subscriber.complete();
            }
          }),
      }).subscribe({ next: () => {}, error: reject, complete: resolve });
    });
    expect(tried).toEqual([undefined, "deepseek-v4.1-flash"]);
  });

  test("a fallback attempt does not erase the notice the switch left (#553)", async () => {
    const catalogue = actor([primary, sameOnOpen, otherOnOpen]);
    const runs = createModelChoices({
      database: {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [] }),
          }),
        }),
      } as never,
      model: { provider: "openai" } as never,
      catalogue,
      locale: "pt-BR",
      billingFallbacks: async (_actorId, choice) =>
        catalogue.billingFallbacks(choice),
      agentModel: async () => ({
        model: {
          provider: primary.provider,
          model: primary.id,
          accountId: primary.account.id,
          effort: "max",
        },
        fallback: null,
      }),
    });

    const choice = await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
    });
    const candidate = choice.fallback?.candidates[0];
    expect(candidate).toBeDefined();
    choice.fallback?.notify?.(candidate!, "provider_model_not_in_plan");
    // The fallback attempt asks the same thread for its choice; it must not delete the notice.
    await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
      candidate,
    });
    expect(runs.noticeForThread("thread-1")).toBe(
      "A resposta veio de DeepSeek V4.1 Flash na conta OpenCode Go.",
    );
  });

  test("the headless switch leaves the account notice for the thread (#553)", async () => {
    const catalogue = actor([primary, sameOnOpen, otherOnOpen]);
    const runs = createModelChoices({
      database: {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [] }),
          }),
        }),
      } as never,
      model: { provider: "openai" } as never,
      catalogue,
      locale: "pt-BR",
      billingFallbacks: async (_actorId, choice) =>
        catalogue.billingFallbacks(choice),
      agentModel: async () => ({
        model: {
          provider: primary.provider,
          model: primary.id,
          accountId: primary.account.id,
          effort: "max",
        },
        fallback: null,
      }),
    });

    const choice = await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
    });
    const candidate = choice.fallback?.candidates[0];
    expect(candidate).toBeDefined();
    choice.fallback?.notify?.(candidate!, "provider_model_not_in_plan");

    expect(runs.noticeForThread("thread-1")).toBe(
      "A resposta veio de DeepSeek V4.1 Flash na conta OpenCode Go.",
    );
  });
});

/*
 * #621: the real handoff had a CommandCode DeepSeek account without credit. The same model on
 * OpenCode Go was spelled without the vendor prefix, the fallback proposed a different account
 * that was no longer available, and the next minute it tried the spent account again.
 */
describe("#621 — same model across accounts, never an unavailable account", () => {
  const runsFor = (catalogue: ActorCatalogue) =>
    createModelChoices({
      database: {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [] }),
          }),
        }),
      } as never,
      model: { provider: "openai" } as never,
      catalogue,
      billingFallbacks: async (_actorId, choice) =>
        catalogue.billingFallbacks(choice),
      agentModel: async () => ({
        model: {
          provider: primary.provider,
          model: primary.id,
          accountId: primary.account!.id,
          effort: "max",
        },
        fallback: null,
      }),
    });

  type ActorCatalogue = ReturnType<typeof actor>;

  test("the route prefix is not part of the model, and the version still is", () => {
    expect(
      sameModelFamily("deepseek/deepseek-v4.1-flash", "deepseek-v4.1-flash"),
    ).toBe(true);
    expect(sameModelFamily("deepseek-v4.1-flash", "deepseek-v4.1-pro")).toBe(
      false,
    );
    expect(sameModelFamily("fast", "deepseek-v4.1-flash")).toBe(false);
  });

  test("an unavailable account is never chosen, even when its listing is there", async () => {
    const noBalance: ModelOption = {
      ...sameOnOpen,
      accountStatus: "no_balance",
    };
    const catalogue = actor([primary, noBalance]);
    // No other account serves the model: the plan is empty, not the unavailable account.
    expect(await catalogue.billingFallbacks(primaryChoice)).toEqual([]);
    // And the run does not pick it as the saved model either.
    const choice = await catalogue.choose({
      model: noBalance.id,
      provider: noBalance.provider,
      accountId: noBalance.account?.id,
    });
    expect(choice.route?.accountId).not.toBe("acc-open");
  });

  test("a spent primary is benched, so the next run starts on the other account", async () => {
    const catalogue = actor([primary, sameOnOpen]);
    const runs = runsFor(catalogue);
    const first = await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
    });
    expect(first.route).toMatchObject({ accountId: "acc-cc" });
    const candidate = first.fallback?.candidates[0];
    expect(candidate).toBeDefined();

    // The refusal marks the primary account before the handoff's next minute.
    first.fallback?.failed?.(null, "provider_out_of_credit");
    expect(accountOutOfCredit("acc-cc")).toBe(true);

    const second = await runs.forRun("person-1", "thread-1", {
      agentId: "agent-1",
    });
    expect(second.route).toMatchObject({ accountId: "acc-open" });
    expect(second.model).toBe("deepseek-v4.1-flash");
  });

  test("a candidate with the other account's prefix resolves to the bare id", async () => {
    const catalogue = actor([primary, sameOnOpen]);
    const runs = runsFor(catalogue);
    const choice = await runs.forRun("person-1", "thread-1", {
      candidate: {
        provider: "opencode-go",
        model: "deepseek/deepseek-v4.1-flash",
        accountId: "acc-open",
        effort: "max",
      },
    });
    expect(choice.route).toMatchObject({ accountId: "acc-open" });
    expect(choice.model).toBe("deepseek-v4.1-flash");
  });

  test("the credit cooldown has a clock and lifts by itself", () => {
    markAccountOutOfCredit("acc-cc", 1_000);
    expect(accountOutOfCredit("acc-cc", 1_000)).toBe(true);
    expect(
      accountOutOfCredit("acc-cc", 1_000 + OUT_OF_CREDIT_COOLDOWN_MS - 1),
    ).toBe(true);
    expect(
      accountOutOfCredit("acc-cc", 1_000 + OUT_OF_CREDIT_COOLDOWN_MS),
    ).toBe(false);
  });

  test("the run reports the refused attempt to the plan, so the account is benched", async () => {
    const failed: Array<{ accountId: string | null; reason: string }> = [];
    const candidate = {
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      accountId: "acc-open",
    };
    const plan = {
      policy: "automatic" as const,
      candidates: [candidate],
      onlyFor: ["provider_out_of_credit"] as const,
      failed: (current: typeof candidate | null, reason: string) => {
        failed.push({ accountId: current?.accountId ?? null, reason });
      },
    };
    const tried: Array<string | undefined> = [];
    await new Promise<void>((resolve, reject) => {
      runWithFallback({
        plan: () => plan,
        attempt: (next) =>
          new Observable((subscriber) => {
            tried.push(next?.model);
            if (!next) {
              subscriber.next({
                type: "CUSTOM",
                name: "openbot.error",
                value: { code: "provider_out_of_credit" },
              } as never);
              subscriber.next({
                type: "RUN_ERROR",
                message: "insufficient credits",
              } as never);
            } else {
              subscriber.next({ type: "RUN_FINISHED" } as never);
              subscriber.complete();
            }
          }),
      }).subscribe({ next: () => {}, error: reject, complete: resolve });
    });
    expect(failed).toEqual([
      { accountId: null, reason: "provider_out_of_credit" },
    ]);
    expect(tried).toEqual([undefined, "deepseek-v4.1-flash"]);
  });
});
