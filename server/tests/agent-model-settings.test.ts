import { describe, expect, test } from "bun:test";
import {
  checkAgentModels,
  fallbackCandidates,
  fallbackEffort,
  MAX_FALLBACKS,
  type OfferedCatalogue,
  offers,
  parseAgentModelInput,
} from "../src/agents/model-settings";

/** The actor's catalogue as the run path sees it: one installation model and one account's model. */
const catalogue: OfferedCatalogue = {
  provider: "openai",
  models: [
    { id: "gpt-a", efforts: ["low", "high"] },
    { id: "gpt-b" },
    {
      id: "claude-x",
      provider: "anthropic",
      account: { id: "acc-1" },
      efforts: ["max"],
    },
  ],
};

describe("parseAgentModelInput: the shape of what the panel may send", () => {
  test("keeps only the keys present, so a partial save leaves the other as it was", () => {
    const only = parseAgentModelInput({
      model: { provider: "openai", model: "gpt-a" },
    });
    expect(only).toEqual({
      ok: true,
      value: {
        model: {
          provider: "openai",
          model: "gpt-a",
          accountId: null,
          effort: null,
        },
      },
    });
    expect(parseAgentModelInput({ fallback: null })).toEqual({
      ok: true,
      value: { fallback: null },
    });
  });

  test("refuses a policy that is neither ask nor auto, and a list longer than the limit", () => {
    expect(
      parseAgentModelInput({ fallback: { policy: "automatic", order: [] } }).ok,
    ).toBe(false);
    const order = Array.from({ length: MAX_FALLBACKS + 1 }, (_, index) => ({
      provider: "openai",
      model: `m${index}`,
    }));
    expect(
      parseAgentModelInput({ fallback: { policy: "auto", order } }).ok,
    ).toBe(false);
  });

  test("refuses an entry without a provider or model, and a non-object body", () => {
    expect(parseAgentModelInput({ model: { provider: "openai" } }).ok).toBe(
      false,
    );
    expect(
      parseAgentModelInput({
        fallback: { policy: "ask", order: [{ model: "x" }] },
      }).ok,
    ).toBe(false);
    expect(parseAgentModelInput(["model"]).ok).toBe(false);
  });

  test("a backup keeps its own effort, and an absent one reads as the model's default", () => {
    expect(
      parseAgentModelInput({
        fallback: {
          policy: "auto",
          order: [
            { provider: "openai", model: "gpt-a", reasoningEffort: "high" },
            { provider: "openai", model: "gpt-b" },
          ],
        },
      }),
    ).toEqual({
      ok: true,
      value: {
        fallback: {
          policy: "auto",
          order: [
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
          ],
        },
      },
    });
    expect(
      parseAgentModelInput({
        fallback: {
          policy: "ask",
          order: [{ provider: "openai", model: "gpt-a", reasoningEffort: 3 }],
        },
      }).ok,
    ).toBe(false);
  });
});

describe("checkAgentModels: the catalogue decides what a pick may be", () => {
  test("a model the actor's catalogue offers passes, with an effort it takes", () => {
    expect(
      checkAgentModels(
        {
          model: {
            provider: "openai",
            model: "gpt-a",
            accountId: null,
            effort: "high",
          },
        },
        catalogue,
      ),
    ).toBeNull();
  });

  test("a model not offered, or an effort it does not take, is refused with a sentence for the person", () => {
    expect(
      checkAgentModels(
        { model: { provider: "openai", model: "gpt-zzz", accountId: null } },
        catalogue,
      ),
    ).toMatch(/isn't available/);
    expect(
      checkAgentModels(
        {
          model: {
            provider: "openai",
            model: "gpt-b",
            accountId: null,
            effort: "high",
          },
        },
        catalogue,
      ),
    ).toMatch(/can't think at that level/);
  });

  test("an account-specific model is offered only from that account", () => {
    expect(
      checkAgentModels(
        {
          model: {
            provider: "anthropic",
            model: "claude-x",
            accountId: "acc-1",
          },
        },
        catalogue,
      ),
    ).toBeNull();
    expect(
      checkAgentModels(
        {
          model: {
            provider: "anthropic",
            model: "claude-x",
            accountId: "acc-2",
          },
        },
        catalogue,
      ),
    ).toMatch(/isn't available/);
    expect(
      offers(catalogue, {
        provider: "openai",
        model: "claude-x",
        accountId: null,
      }),
    ).toBeNull();
  });

  test("the fallback list may not repeat the Bot's own model, nor a model already in it", () => {
    const primary = { provider: "openai", model: "gpt-a", accountId: null };
    expect(
      checkAgentModels(
        {
          model: primary,
          fallback: {
            policy: "auto",
            order: [{ provider: "openai", model: "gpt-a" }],
          },
        },
        catalogue,
      ),
    ).toMatch(/repeat the Bot's own model/);
    expect(
      checkAgentModels(
        {
          model: primary,
          fallback: {
            policy: "auto",
            order: [
              { provider: "openai", model: "gpt-b" },
              { provider: "openai", model: "gpt-b" },
            ],
          },
        },
        catalogue,
      ),
    ).toMatch(/repeat a model/);
  });

  test("a fallback model that was withdrawn blocks the save until it is replaced", () => {
    expect(
      checkAgentModels(
        {
          fallback: {
            policy: "ask",
            order: [{ provider: "openai", model: "gpt-gone" }],
          },
        },
        catalogue,
      ),
    ).toMatch(/fallback list isn't available/);
  });

  test("a backup effort is checked against that model's own list", () => {
    expect(
      checkAgentModels(
        {
          fallback: {
            policy: "auto",
            order: [
              { provider: "openai", model: "gpt-a", reasoningEffort: "low" },
            ],
          },
        },
        catalogue,
      ),
    ).toBeNull();
    expect(
      checkAgentModels(
        {
          fallback: {
            policy: "auto",
            order: [
              { provider: "openai", model: "gpt-a", reasoningEffort: "max" },
            ],
          },
        },
        catalogue,
      ),
    ).toMatch(/fallback list can't think at that level/);
    expect(
      checkAgentModels(
        {
          fallback: {
            policy: "auto",
            order: [
              { provider: "openai", model: "gpt-b", reasoningEffort: "low" },
            ],
          },
        },
        catalogue,
      ),
    ).toMatch(/fallback list can't think at that level/);
  });
});

describe("fallbackCandidates: the policy the run path reads", () => {
  test("auto means the run may switch on its own, ask means it must confirm first", () => {
    const order = [{ provider: "openai", model: "gpt-b", accountId: "acc-1" }];
    expect(fallbackCandidates({ policy: "auto", order })).toEqual({
      policy: "automatic",
      candidates: [
        {
          provider: "openai",
          model: "gpt-b",
          accountId: "acc-1",
          effort: null,
        },
      ],
    });
    expect(fallbackCandidates({ policy: "ask", order }).policy).toBe("ask");
    expect(fallbackCandidates(null)).toEqual({ policy: "ask", candidates: [] });
  });

  test("each candidate carries the effort its entry named", () => {
    expect(
      fallbackCandidates({
        policy: "auto",
        order: [
          {
            provider: "openai",
            model: "gpt-b",
            accountId: null,
            reasoningEffort: "high",
          },
        ],
      }).candidates[0],
    ).toEqual({
      provider: "openai",
      model: "gpt-b",
      accountId: null,
      effort: "high",
    });
  });
});

test("a fallback resolves the exact account's published default without inventing one", () => {
  const listing = {
    provider: "openai",
    models: [
      {
        id: "gpt-a",
        provider: "openai",
        account: { id: "one" },
        efforts: ["low", "high"],
        defaultEffort: "low",
      },
      {
        id: "gpt-a",
        provider: "openai",
        account: { id: "two" },
        efforts: ["low", "high"],
        defaultEffort: "high",
      },
      {
        id: "gpt-a",
        provider: "openai",
        account: { id: "three" },
        efforts: ["low"],
      },
    ],
  };
  expect(
    fallbackEffort(listing, {
      provider: "openai",
      model: "gpt-a",
      accountId: "two",
    }),
  ).toBe("high");
  expect(
    fallbackEffort(listing, {
      provider: "openai",
      model: "gpt-a",
      accountId: "two",
      reasoningEffort: "low",
    }),
  ).toBe("low");
  expect(
    fallbackEffort(listing, {
      provider: "openai",
      model: "gpt-a",
      accountId: "three",
    }),
  ).toBeNull();
});

/**
 * #458: a reserved model migrated from OpenBot carries no `accountId`, and that must not block a
 * change to the primary model.
 *
 * THE CEO'S MAC. Agents migrated from OpenBot (#441) hold a fallback like
 * `{provider:"claude-code", model:"claude-haiku-5-5"}` with no account, and several hold a fallback
 * identical to the primary. When the offered model belongs to an account, `offers()` demanded the
 * exact account and found none, so every `PATCH` — including one that only changes the primary —
 * answered 400 "A model in the fallback list isn't available for this Bot". The picker snapped back.
 */
describe("a migrated Bot's reservation (#458)", () => {
  /** A catalogue where the model is offered by two accounts and the installation. */
  const withAccounts = {
    provider: "anthropic",
    exposure: "allowed",
    models: [
      {
        id: "claude-haiku-5-5",
        label: "Claude Haiku 5.5",
        tier: "current" as const,
        isNew: false,
        vendor: "Anthropic",
        provider: "claude-code",
        account: {
          id: "acc-1",
          label: "Plano 1",
          via: "subscription" as const,
        },
      },
      {
        id: "claude-haiku-5-5",
        label: "Claude Haiku 5.5",
        tier: "current" as const,
        isNew: false,
        vendor: "Anthropic",
        provider: "claude-code",
        account: {
          id: "acc-2",
          label: "Plano 2",
          via: "subscription" as const,
        },
      },
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        tier: "current" as const,
        isNew: false,
        vendor: "Anthropic",
        provider: "claude-code",
        account: {
          id: "acc-1",
          label: "Plano 1",
          via: "subscription" as const,
        },
      },
    ],
  };

  test("a candidate with no account is offered when any account serves that model", () => {
    expect(
      offers(withAccounts, {
        provider: "claude-code",
        model: "claude-haiku-5-5",
      }),
    ).toMatchObject({ id: "claude-haiku-5-5" });
  });

  test("changing only the primary model is not refused for an old reservation", () => {
    /*
     * The person picks Opus for the Bot; the reservation left by the migration names Haiku with no
     * account. The reservation is not what this request is about, so it does not get to refuse it.
     */
    expect(
      checkAgentModels(
        {
          model: {
            provider: "claude-code",
            model: "claude-opus-5-5",
            accountId: "acc-1",
          },
        },
        withAccounts,
      ),
    ).toBeNull();
  });

  test("a reservation that repeats the primary is dropped, not refused", () => {
    // Several migrated agents hold the same model twice (Ledger, Orion, Iris, Atlas).
    expect(
      checkAgentModels(
        {
          model: {
            provider: "claude-code",
            model: "claude-opus-5-5",
            accountId: "acc-1",
          },
          fallback: {
            policy: "ask",
            order: [{ provider: "claude-code", model: "claude-opus-5-5" }],
          },
        },
        withAccounts,
      ),
    ).toBeNull();
  });

  test("a reservation sent on purpose still has to be offered", () => {
    // The tolerance is for a reservation already stored, not for one the person is asking to save.
    expect(
      checkAgentModels(
        {
          fallback: {
            policy: "ask",
            order: [{ provider: "claude-code", model: "claude-gone-5" }],
          },
        },
        withAccounts,
      ),
    ).toMatch(/fallback list isn't available/);
  });
});
