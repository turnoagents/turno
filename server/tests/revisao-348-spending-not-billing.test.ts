/**
 * #348 r2, R2/R7: Turno's own spending-limit refusals say "spending limit", and the provider's
 * out-of-credit classifier used to take them for a provider refusal. They must keep their own code.
 */
import { expect, test } from "bun:test";
import {
  readRefusal,
  readRefusalText,
  spendingLimitOf,
} from "../src/agents/provider-refusal";
import { billingRefusal } from "../src/model-billing";
import {
  RunBudgetExceededError,
  SpendingLimitUnavailableError,
  SpendingLimitUnknownPriceError,
} from "../src/usage/run-budget";

const errors = () => [
  new RunBudgetExceededError(2_500_000, 2_600_000),
  new RunBudgetExceededError(3_000_000, 3_100_000, "spending_limit_month"),
  new SpendingLimitUnavailableError(),
  new SpendingLimitUnknownPriceError("anthropic/claude"),
];

test("a spending-limit error is never a provider's billing refusal", () => {
  for (const error of errors()) {
    expect(billingRefusal(error, "Anthropic")).toBeUndefined();
    expect(readRefusal(error)).toBeUndefined();
    // Also when a retry wraps it, as the AI SDK does.
    const wrapped = Object.assign(new Error("Failed after 3 attempts"), {
      lastError: error,
    });
    expect(billingRefusal(wrapped, "Anthropic")).toBeUndefined();
  }
});

test("the run error keeps the spending code and the exact limit", () => {
  const limit = spendingLimitOf(
    new RunBudgetExceededError(2_500_000, 2_600_000),
  );
  expect(limit?.code).toBe("spending_limit_run");
  expect(limit?.limitMicroUsd).toBe(2_500_000);
  expect(spendingLimitOf(new SpendingLimitUnavailableError())?.code).toBe(
    "spending_limit_unavailable",
  );
  expect(spendingLimitOf(new Error("rate limited"))).toBeNull();
});

test("a RUN_ERROR that carries a spending code is not read as a provider refusal", () => {
  expect(
    readRefusalText(
      "This task stopped because it reached its spending limit of US$ 2.50.",
      "spending_limit_run",
    ),
  ).toBeUndefined();
});

test("a provider's real out-of-credit refusal is still recognised", () => {
  const provider = Object.assign(new Error("Your credit balance is too low"), {
    statusCode: 400,
    responseBody: JSON.stringify({
      error: {
        message: "Your credit balance is too low to access the Anthropic API.",
      },
    }),
  });
  expect(billingRefusal(provider, "Anthropic")).toBeDefined();
});

test("a run the ceiling ends still reports what it used (#348 L1)", async () => {
  const { Observable } = await import("rxjs");
  const { sayingProviderRefusals } = await import(
    "../src/agents/provider-refusal"
  );
  const used = [
    { provider: "anthropic.messages", model: "m", inputTokens: 1000 },
  ];
  const refusal = Object.assign(
    new RunBudgetExceededError(2_500_000, 4_000_000),
    {
      usage: used,
    },
  );
  const source = new Observable((subscriber) => {
    subscriber.next({ type: "RUN_STARTED", threadId: "t", runId: "r" });
    subscriber.error(refusal);
  });
  const events: Record<string, unknown>[] = [];
  await new Promise<void>((resolve, reject) =>
    sayingProviderRefusals(source as never, { id: "bot" }, undefined, {
      untilError: true,
    }).subscribe({
      next: (event) => events.push(event as never),
      complete: resolve,
      error: reject,
    }),
  );
  const code = events.find((event) => event.type === "CUSTOM");
  expect((code?.value as { code?: string })?.code).toBe("spending_limit_run");
  expect((code?.value as { limitMicroUsd?: number })?.limitMicroUsd).toBe(
    2_500_000,
  );
  expect((code?.value as { usage?: unknown })?.usage).toBeUndefined();
  const end = events.find((event) => event.type === "RUN_ERROR");
  expect(end?.code).toBe("spending_limit_run");
  expect(end?.usage).toEqual(used);
});
