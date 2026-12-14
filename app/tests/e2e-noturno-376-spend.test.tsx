import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, within } from "@testing-library/react";
import { SpendHeadline } from "@/components/usage/parts";
import i18n from "@/i18n";
import type { AgentUsage, UsageEnvelope } from "@/lib/usage/model";

/*
 * #376, D16: with every call on a subscription, the month's headline said "Unknown price" and the
 * small line under it "US$ 0,00 · 14 calls". The plan is not a price that went missing.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});
afterEach(() => cleanup());
beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
});

const totals: UsageEnvelope["totals"] = {
  calls: 14,
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costMicroUsd: 0,
  costBrlMicro: 0,
  unpricedCalls: 0,
};

const agent = (overrides: Partial<AgentUsage>): AgentUsage => ({
  agentId: "a",
  agentName: "Vega",
  userName: null,
  models: [],
  calls: 14,
  tokens: 0,
  costMicroUsd: 0,
  costBrlMicro: 0,
  planCalls: 0,
  planTokens: 0,
  unpricedCalls: 0,
  anyPriced: false,
  budget: undefined,
  spentMicroUsd: 0,
  ...overrides,
});

test("every call on a plan: Included in the plan, never Unknown price", () => {
  const view = render(
    <SpendHeadline
      agents={[agent({ calls: 14, planCalls: 14 })]}
      fx={null}
      locale="pt-BR"
      totals={totals}
    />,
  );
  expect(view.container.textContent).toBe("Incluído no plano");
});

test("nothing priced and nothing on a plan: Unknown price", () => {
  const view = render(
    <SpendHeadline
      agents={[agent({ unpricedCalls: 14 })]}
      fx={null}
      locale="pt-BR"
      totals={totals}
    />,
  );
  expect(view.container.textContent).toBe("Preço desconhecido");
});

test("a priced call wins over the plan label", () => {
  const view = render(
    <SpendHeadline
      agents={[
        agent({ planCalls: 10 }),
        agent({
          agentId: "b",
          calls: 4,
          anyPriced: true,
          costMicroUsd: 250_000,
        }),
      ]}
      fx={null}
      locale="pt-BR"
      totals={{ ...totals, costMicroUsd: 250_000 }}
    />,
  );
  expect(view.container.textContent).toBe("US$ 0,25");
});

test("an empty month is a real zero, not a missing price", () => {
  const view = render(
    <SpendHeadline agents={[]} fx={null} locale="pt-BR" totals={totals} />,
  );
  expect(view.container.textContent).toBe("US$ 0,00");
  expect(within(view.container).queryByText("Preço desconhecido")).toBeNull();
});
