import { describe, expect, test } from "bun:test";
import {
  mayOfferFallback,
  runFallbackChain,
  validateFallbackChain,
} from "../src/agents/fallback-chain";
import type { ModelCatalogue } from "../src/model-catalogue";

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "base",
  choosable: true,
  usable: true,
  models: [
    { id: "base", label: "Base", tier: "current", isNew: false },
    {
      id: "other",
      efforts: ["high"],
      label: "Other",
      tier: "current",
      isNew: false,
      provider: "openai-api",
      account: { id: "mine", label: "My account" },
    },
  ],
};
const candidate = { provider: "openai-api", model: "other", accountId: "mine" };

describe("fallback policy", () => {
  test("requires the exact provider, model and account present in the actor catalogue", () => {
    expect(
      validateFallbackChain(
        { policy: "ask", candidates: [candidate] },
        catalogue,
      ),
    ).toBe(true);
    expect(
      validateFallbackChain(
        {
          policy: "automatic",
          candidates: [{ ...candidate, accountId: "someone-else" }],
        },
        catalogue,
      ),
    ).toBe(false);
    expect(
      validateFallbackChain(
        {
          policy: "ask",
          candidates: [{ ...candidate, provider: "anthropic" }],
        },
        catalogue,
      ),
    ).toBe(false);
    expect(
      validateFallbackChain(
        { policy: "ask", candidates: [candidate, candidate] },
        catalogue,
      ),
    ).toBe(false);
    expect(
      validateFallbackChain(
        {
          policy: "ask",
          candidates: [{ ...candidate, effort: "high" }],
        },
        catalogue,
      ),
    ).toBe(true);
    expect(
      validateFallbackChain(
        {
          policy: "ask",
          candidates: [{ ...candidate, effort: "" }],
        },
        catalogue,
      ),
    ).toBe(false);
  });
  test("only eligible provider failures before any effect offer a fallback", () => {
    expect(mayOfferFallback("provider_model_unavailable", false)).toBe(true);
    expect(mayOfferFallback("provider_model_unavailable", true)).toBe(false);
    expect(mayOfferFallback("provider_context_too_long", false)).toBe(false);
    expect(mayOfferFallback("provider_request_too_large", false)).toBe(false);
    expect(mayOfferFallback("provider_refused", false)).toBe(false);
  });

  test("a plan refusal is never switched on: the next attempt is what the person would see (#381 R03)", () => {
    /*
     * THE DEFECT. Switching on it moved the run to the next candidate, whose own refusal
     * (`provider_unavailable`, because the model was cooling down) replaced the plan's on screen —
     * "try again in a few minutes" about a model the account can never run.
     */
    expect(mayOfferFallback("provider_model_not_in_plan", false)).toBe(false);
    expect(mayOfferFallback("provider_model_not_in_plan", true)).toBe(false);
  });

  test("the account failover may answer a plan refusal explicitly (#553)", () => {
    expect(mayOfferFallback("provider_model_not_in_plan", false, true)).toBe(
      true,
    );
    expect(mayOfferFallback("provider_model_not_in_plan", true, true)).toBe(
      false,
    );
    // The opt-in is only for the plan code; it does not open the other permanent refusals.
    expect(mayOfferFallback("provider_context_too_long", false, true)).toBe(
      false,
    );
  });

  test("ask policy never invokes a provider when the person refuses", async () => {
    let calls = 0;
    const failure = {
      ok: false,
      code: "provider_model_unavailable",
      effectsStarted: false,
    } as const;
    const result = await runFallbackChain({
      initial: failure,
      chain: { policy: "ask", candidates: [candidate] },
      ask: async () => false,
      attempt: async () => {
        calls++;
        return { ok: true, value: "unexpected" };
      },
    });
    expect(result).toEqual(failure);
    expect(calls).toBe(0);
  });

  test("automatic policy tries candidates in order and stops on success", async () => {
    const attempts: string[] = [];
    const other = { ...candidate, model: "third" };
    const result = await runFallbackChain({
      initial: {
        ok: false,
        code: "provider_model_unavailable",
        effectsStarted: false,
      },
      chain: { policy: "automatic", candidates: [candidate, other] },
      ask: async () => {
        throw new Error("automatic must not ask");
      },
      attempt: async (value) => {
        attempts.push(value.model);
        return value === candidate
          ? { ok: false, code: "provider_rate_limited", effectsStarted: false }
          : { ok: true, value: "done" };
      },
    });
    expect(attempts).toEqual(["other", "third"]);
    expect(result).toEqual({ ok: true, value: "done" });
  });
});
