/**
 * #348 r2 adversarial review — the mid-run refusal shows the limit 100× too large.
 *
 * The RUN_ERROR path passes only `{ code, message }` to `providerRefusal`; the amount falls back to
 * `spendingAmountFromMessage`, which removes every dot before parsing. "US$ 2.50" becomes 250, and
 * the Aviso says US$ 250,00. The 402 path is fine because it carries `limitMicroUsd`; the run path
 * does not.
 *
 * Severity: P2 — the warning states a wrong amount for every limit of US$ 0,01 or more.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import i18n from "@/i18n";
import { providerRefusal } from "@/lib/copilot/provider-refusal";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

test("a recusa do run mostra o limite que o servidor disse", async () => {
  await i18n.changeLanguage("pt-BR");
  const refusal = providerRefusal({
    code: "spending_limit_run",
    message:
      "This task stopped because it reached its spending limit of US$ 2.50. Ask an admin to raise the limit, or try again with a smaller request.",
  });
  expect(refusal?.message.replace(/\s/g, " ")).toContain("US$ 2,50");
});
