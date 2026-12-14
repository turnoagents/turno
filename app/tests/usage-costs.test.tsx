import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MyUsageBody } from "@/components/usage/my-usage";
import i18n from "@/i18n";
import type { UsageEnvelope, UsageRow } from "@/lib/usage/model";
import { budgetState, byAgent, quotaState } from "@/lib/usage/model";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";
import {
  AdminUsageBodyForTest,
  PricesTabForTest,
} from "./support/usage-admin-body";

/**
 * The cost screens, one test per state the product names: nothing yet, no exchange rate, a model
 * nobody priced, a subscription, and a limit reached. They read in Portuguese, which is also what
 * proves the catalogue carries every sentence.
 */
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
beforeEach(() => void i18n.changeLanguage("pt-BR"));
afterEach(() => {
  cleanup();
  void i18n.changeLanguage("en");
});

const row = (over: Partial<UsageRow>): UsageRow => ({
  agentId: "a1",
  agentName: "Pesquisador",
  userId: "u1",
  userName: "Marina",
  provider: "openai",
  model: "gpt-5.6-terra",
  source: "person_key",
  calls: 12,
  inputTokens: 120_000,
  outputTokens: 8_000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costMicroUsd: 2_300_000,
  costBrlMicro: 12_466_000,
  fxDay: "2026-11-11",
  priced: true,
  unpricedCalls: 0,
  ...over,
});

const envelope = (over: Partial<UsageEnvelope> = {}): UsageEnvelope => ({
  month: "2026-11",
  months: ["2026-11"],
  fx: { day: "2026-11-11", brlPerUsdE4: 54_200 },
  rows: [row({})],
  totals: {
    calls: 12,
    inputTokens: 120_000,
    outputTokens: 8_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicroUsd: 2_300_000,
    costBrlMicro: 12_466_000,
    unpricedCalls: 0,
  },
  budgets: [],
  ...over,
});

/** The screen reads the roster through React Query, as the real app does. */
const person = (data: UsageEnvelope, isAdmin = false) =>
  render(
    <QueryClientProvider client={queryClient}>
      <MyUsageBody data={data} isAdmin={isAdmin} locale="pt-BR" />
    </QueryClientProvider>,
  );

test("a count of one reads as one thing, not as the plural", () => {
  /*
   * "1 agentes" is what a plural-only sentence says, and it was on this screen. The wording now
   * comes from the count: Portuguese through the catalogue's `_one`/`_other`, English through the
   * `defaultValue` the screen supplies — a key with no catalogue entry has no `_one` form to pick.
   *
   * NO EXCHANGE RATE HERE, deliberately: with one the total's line shows the rate instead of the
   * call count, and the sentence under test would not be drawn at all.
   */
  const view = person(
    envelope({
      fx: null,
      rows: [row({ calls: 1 })],
      totals: { ...envelope().totals, calls: 1 },
    }),
  );
  expect(view.container.textContent).toContain("1 chamada");
  expect(view.container.textContent).not.toContain("1 chamadas");
  expect(view.container.textContent).toContain("1 agente");
  expect(view.container.textContent).not.toContain("1 agentes");
});

test("a count above one keeps the plural, in both languages", async () => {
  const many = () =>
    envelope({
      fx: null,
      rows: [row({ calls: 12 })],
      totals: { ...envelope().totals, calls: 12 },
    });
  const view = person(many());
  expect(view.container.textContent).toContain("12 chamadas");
  cleanup();

  /*
   * English has no catalogue: the key is the sentence, so the `defaultValue` must carry the plural
   * — and the call count's own line only appears with no rate, as above.
   */
  await i18n.changeLanguage("en");
  const english = render(
    <QueryClientProvider client={queryClient}>
      <MyUsageBody data={many()} isAdmin={false} locale="en" />
    </QueryClientProvider>,
  );
  expect(english.container.textContent).toContain("12 calls");
  cleanup();

  const one = render(
    <QueryClientProvider client={queryClient}>
      <MyUsageBody
        data={envelope({
          fx: null,
          rows: [row({ calls: 1 })],
          totals: { ...envelope().totals, calls: 1 },
        })}
        isAdmin={false}
        locale="en"
      />
    </QueryClientProvider>,
  );
  /*
   * Asked of the two nodes that own the sentence, not of the whole page: the rendered text runs
   * sentences together ("1 agentTokens"), and a substring search for "1 call" would also match
   * inside "1 calls".
   */
  const sentences = [...one.container.querySelectorAll("p")].map(
    (node) => node.textContent?.trim() ?? "",
  );
  expect(sentences).toContain("1 agent");
  expect(sentences).toContain("1 call");
  expect(sentences).not.toContain("1 agents");
  expect(sentences).not.toContain("1 calls");
  cleanup();
  await i18n.changeLanguage("pt-BR");
});

test("empty: says nothing was spent, and draws no table", () => {
  const view = person(
    envelope({
      rows: [],
      totals: {
        ...envelope().totals,
        calls: 0,
        costMicroUsd: 0,
        costBrlMicro: 0,
      },
    }),
  );
  expect(view.getByText("Nada gasto neste mês ainda.")).toBeTruthy();
  expect(view.queryByText("Por agente")).toBeNull();
});

test("no exchange rate: dollars only, and no warning to go and configure one", () => {
  const view = person(envelope({ fx: null }));
  /*
   * THE DOLLAR STANDS BY ITSELF. A missing rate is a choice the deployment made, not a fault the
   * reader is responsible for: nobody is charged for it, so there is no strip sending them off to
   * set one, and the total's line carries the dollar amount rather than "no exchange rate yet".
   */
  expect(view.container.textContent).toContain("US$ 2,30");
  expect(view.container.textContent).not.toContain("R$ 12");
  expect(view.container.textContent).not.toContain("câmbio");
  expect(view.container.textContent).not.toContain("dólares");
  // The amount is the total itself, so the line under it counts the calls rather than repeating it.
  expect(view.container.textContent).toContain("12 chamadas");
  expect(view.container.textContent).not.toContain("no exchange rate yet");
});

test("no exchange rate, as an administrator: the figures read in dollars, with no strip", () => {
  const view = person(envelope({ fx: null }), true);
  /*
   * The administrator keeps the "Add exchange rate" button in the page header — it is an option,
   * not a bill — and the body carries no second invitation.
   */
  expect(view.container.textContent).toContain("US$ 2,30");
  expect(view.container.textContent).not.toContain("Peça a quem administra");
  expect(view.container.textContent).not.toContain("câmbio");
});

test("unknown price: said so, and never as zero reais", () => {
  const unknown = row({
    agentId: "a2",
    agentName: "Planilhas",
    model: "modelo-local",
    costMicroUsd: 0,
    costBrlMicro: 0,
    priced: false,
    unpricedCalls: 12,
  });
  const view = person(
    envelope({
      rows: [unknown],
      totals: {
        ...envelope().totals,
        costMicroUsd: 0,
        costBrlMicro: 0,
        unpricedCalls: 12,
      },
    }),
  );
  // The headline and the row both say it; neither says a number.
  expect(view.getAllByText("Preço desconhecido").length).toBeGreaterThan(0);
  expect(view.container.textContent).not.toContain("R$ 0,00");
  expect(view.container.textContent).not.toContain("US$ 0,00 ·");
});

test("a subscription: included in the plan, tokens, no money and no limit", () => {
  const plan = row({
    agentId: "a3",
    agentName: "Relatório semanal",
    source: "hermes_plan",
    costMicroUsd: null,
    costBrlMicro: null,
  });
  const view = person(
    envelope({
      rows: [plan],
      totals: { ...envelope().totals, costMicroUsd: 0, costBrlMicro: 0 },
      budgets: [
        { agentId: "a3", monthlyLimitMicroUsd: 1_000_000, enabled: true },
      ],
    }),
  );
  expect(view.getAllByText("Incluído no plano").length).toBeGreaterThan(0);
  // The plan's agent has a limit on file, and it still draws none: plan usage never counts.
  expect(view.queryByRole("progressbar")).toBeNull();
  const agent = byAgent([plan], [])[0];
  expect(agent?.costMicroUsd).toBe(0);
});

test("by account: the plan line says included, with its quota bar, and the company key is named", () => {
  const view = person(
    envelope({
      accounts: [
        {
          accountId: "acc-plan",
          label: "Conta da Ana",
          provider: "openai-codex",
          vendor: "openai",
          kind: "subscription",
          owner: "person",
          source: "hermes_plan",
          calls: 2,
          inputTokens: 24,
          outputTokens: 16,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costMicroUsd: null,
          costBrlMicro: null,
          priced: false,
          pricedCalls: 0,
          unpricedCalls: 0,
          plan: true,
          quota: {
            accountId: "acc-plan",
            provider: "openai-codex",
            plan: "Pro",
            fetchedAt: "2026-11-17T10:00:00.000Z",
            windows: [
              {
                key: "session",
                usedPercent: 40,
                resetAt: "2026-11-17T20:00:00.000Z",
                scope: "account",
              },
            ],
          },
        },
        {
          accountId: "acc-company",
          label: "Conta da empresa",
          provider: "openai-api",
          vendor: "openai",
          kind: "api_key",
          owner: "company",
          source: "company_key",
          calls: 3,
          inputTokens: 7,
          outputTokens: 3,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costMicroUsd: 1_000,
          costBrlMicro: 5_420,
          priced: true,
          pricedCalls: 3,
          unpricedCalls: 0,
          plan: false,
        },
      ],
    }),
  );
  expect(view.getByText("Por conta")).toBeTruthy();
  expect(view.getAllByTestId("usage-account-row")).toHaveLength(2);
  expect(view.container.textContent).toContain("Conta da Ana");
  expect(view.container.textContent).toContain("ChatGPT · 2 chamadas");
  expect(view.container.textContent).toContain("24 entrada · 16 saída");
  expect(view.container.textContent).toContain("40 tokens");
  expect(view.getAllByText("Incluído no plano").length).toBeGreaterThan(0);
  expect(view.container.textContent).toContain("Conta da empresa");
  expect(view.container.textContent).toContain("OpenAI API · 3 chamadas");
  // The plan's quota belongs to the account row, not only to the separate quota cards.
  expect(view.getAllByTestId("plan-usage")).toHaveLength(1);
  expect(view.container.textContent).toContain("60% restante");
});

test("a quota in the account row is not said again as a plan card", () => {
  const quota = {
    accountId: "acc-plan",
    provider: "openai-codex",
    plan: "Pro",
    fetchedAt: "2026-11-17T10:00:00.000Z",
    windows: [
      {
        key: "session" as const,
        usedPercent: 40,
        resetAt: "2026-11-17T20:00:00.000Z",
        scope: "account" as const,
      },
    ],
  };
  const view = person(
    envelope({
      accounts: [
        {
          accountId: "acc-plan",
          label: "Conta da Ana",
          provider: "openai-codex",
          vendor: "openai",
          kind: "subscription",
          owner: "person",
          source: "hermes_plan",
          calls: 2,
          inputTokens: 2,
          outputTokens: 2,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costMicroUsd: null,
          costBrlMicro: null,
          priced: false,
          pricedCalls: 0,
          unpricedCalls: 0,
          plan: true,
          quota,
        },
      ],
      planQuota: [quota],
    }),
  );
  expect(view.container.textContent).toContain("60% restante");
  expect(view.queryByText("Cota do plano")).toBeNull();
});

test("limit reached: names the agent and how to raise it", () => {
  const view = person(
    envelope({
      budgets: [
        {
          agentId: "a1",
          monthlyLimitMicroUsd: 2_000_000,
          enabled: true,
          limitCurrency: "brl",
          limitOriginalMicro: 10_840_000,
          limitFxE4: 54_200,
        },
      ],
    }),
  );
  const alert = view.getByRole("alert");
  expect(alert.textContent).toContain("Pesquisador chegou ao limite do mês");
  expect(alert.textContent).toContain(
    "Peça a quem administra para aumentar em Admin › Uso e custos",
  );
  // The limit shows in the currency it was typed in, with no approximation.
  expect(view.container.textContent).toContain("de R$ 10,84");
  expect(view.container.textContent).not.toContain("≈");
});

test("the limit's state is the server's, and unpriced calls warn that the total may be low", () => {
  const view = person(
    envelope({
      rows: [row({ unpricedCalls: 3 })],
      totals: { ...envelope().totals, unpricedCalls: 3 },
      // Spent is far below the limit here, yet the server says the limit is reached: its word wins.
      budgets: [
        {
          agentId: "a1",
          monthlyLimitMicroUsd: 100_000_000,
          enabled: true,
          spentMicroUsd: 2_300_000,
          limitStatus: "reached",
        },
      ],
    }),
  );
  expect(view.getByRole("alert").textContent).toContain(
    "Pesquisador chegou ao limite do mês",
  );
  expect(view.container.textContent).toContain(
    "Pode estar subestimado: 3 chamadas sem preço.",
  );
});

test("a partly priced agent shows what could be priced and how many calls could not", () => {
  const view = person(envelope({ rows: [row({ unpricedCalls: 3 })] }));
  expect(view.container.textContent).toContain("3 chamadas sem preço");
  expect(view.container.textContent).toContain("R$ 12,47");
});

test("the plan quota: a bar per window, the server's sentence when there is no reading, never 0 %", () => {
  const view = person(
    envelope({
      planQuota: [
        {
          provider: "claude",
          plan: "Max",
          fetchedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
          windows: [
            {
              key: "session",
              usedPercent: 40,
              resetAt: new Date(Date.now() + 3_600_000).toISOString(),
            },
            {
              key: "week_model",
              usedPercent: 100,
              resetAt: null,
              scope: "model",
            },
          ],
        },
        {
          provider: "chatgpt",
          windows: [],
          fetchedAt: null,
          unavailableReason: "Cota disponível no app do Claude",
        },
      ],
    }),
  );
  expect(view.getByText("Cota do plano")).toBeTruthy();
  expect(view.container.textContent).toContain("Sessão de 5 h");
  expect(view.container.textContent).toContain("60% restante");
  expect(view.container.textContent).toContain("Semana do modelo");
  expect(view.container.textContent).toContain("atualizado");
  expect(view.container.textContent).toContain(
    "Cota disponível no app do Claude",
  );
  expect(view.getAllByRole("progressbar")).toHaveLength(2);
});

test("a plan quota with no reading says why in words, never the server's code", () => {
  /*
   * `not_read_yet` is the server's word for "nobody asked the provider yet". It used to reach the
   * card as it was written, on both branches: the empty card and a window with no percentage. The
   * person read a code in English they could not act on.
   */
  const view = person(
    envelope({
      planQuota: [
        {
          provider: "chatgpt",
          windows: [],
          fetchedAt: null,
          unavailableReason: "not_read_yet",
        },
        {
          provider: "claude",
          windows: [
            {
              key: "session",
              usedPercent: null,
              resetAt: null,
              scope: "account",
            },
          ],
          fetchedAt: null,
          unavailableReason: "helper_failed",
        },
        {
          provider: "openai",
          windows: [],
          fetchedAt: null,
          unavailableReason: "account_not_found",
        },
      ],
    }),
  );
  const text = view.container.textContent ?? "";
  expect(text).toContain("Ainda não consultada");
  expect(text).toContain("Não foi possível ler o uso agora");
  expect(text).toContain("A conta não foi encontrada");
  expect(text).not.toContain("not_read_yet");
  expect(text).not.toContain("helper_failed");
  expect(text).not.toContain("account_not_found");
});

test("a quota reason that is already a sentence is shown as the server wrote it", () => {
  const view = person(
    envelope({
      planQuota: [
        {
          provider: "chatgpt",
          windows: [],
          fetchedAt: null,
          unavailableReason: "Cota disponível no app do Claude",
        },
      ],
    }),
  );
  expect(view.container.textContent).toContain(
    "Cota disponível no app do Claude",
  );
});

test("states: limit and quota thresholds", () => {
  const on = { enabled: true, monthlyLimitMicroUsd: 10_000_000 };
  expect(budgetState(on, 7_999_999).state).toBe("ok");
  expect(budgetState(on, 8_000_000).state).toBe("near");
  expect(budgetState(on, 10_000_000).state).toBe("reached");
  expect(budgetState({ ...on, enabled: false }, 99).state).toBe("off");
  expect(quotaState(null)).toBe("unknown");
  expect(quotaState(79)).toBe("quiet");
  expect(quotaState(80)).toBe("near");
  expect(quotaState(100)).toBe("full");
});

test("admin, nothing recorded and no rate: three steps and the empty message", () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AdminUsageBodyForTest
        data={envelope({ rows: [], fx: null, budgets: [], unpriced: [] })}
      />
    </QueryClientProvider>,
  );
  /*
   * THE RATE IS STILL OFFERED HERE, AS A STEP — it is an option the administrator may take, not a
   * warning that the numbers are wrong. What left the screen is the strip above the figures that
   * said the amounts were not trustworthy without it.
   */
  expect(view.getByText("Cadastre o câmbio")).toBeTruthy();
  expect(view.getByText("Defina os preços")).toBeTruthy();
  expect(view.getByText("Ponha um limite")).toBeTruthy();
  expect(view.getByText("Nenhuma chamada registrada neste mês.")).toBeTruthy();
});

test("admin: the company's account has its own line, separate from the agents", () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AdminUsageBodyForTest
        data={envelope({
          accounts: [
            {
              accountId: "acc-company",
              label: "Conta da empresa",
              provider: "openai-api",
              vendor: "openai",
              kind: "api_key",
              owner: "company",
              source: "company_key",
              calls: 3,
              inputTokens: 7,
              outputTokens: 3,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              costMicroUsd: 1_000,
              costBrlMicro: 5_420,
              priced: true,
              pricedCalls: 3,
              unpricedCalls: 0,
              plan: false,
            },
          ],
        })}
      />
    </QueryClientProvider>,
  );
  expect(view.getByText("Por conta")).toBeTruthy();
  expect(view.container.textContent).toContain("Conta da empresa");
  expect(view.container.textContent).toContain("OpenAI API · 3 chamadas");
});

test("admin: a company quota in the account row is not repeated as a card", () => {
  const quota = {
    accountId: "acc-company-plan",
    provider: "openai-codex",
    plan: "Pro",
    fetchedAt: "2026-11-17T10:00:00.000Z",
    windows: [
      {
        key: "session" as const,
        usedPercent: 40,
        resetAt: "2026-11-17T20:00:00.000Z",
        scope: "account" as const,
      },
    ],
  };
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AdminUsageBodyForTest
        data={envelope({
          accounts: [
            {
              accountId: "acc-company-plan",
              label: "Plano da empresa",
              provider: "openai-codex",
              vendor: "openai",
              kind: "subscription",
              owner: "company",
              source: "hermes_plan",
              calls: 2,
              inputTokens: 2,
              outputTokens: 2,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              costMicroUsd: null,
              costBrlMicro: null,
              priced: false,
              pricedCalls: 0,
              unpricedCalls: 0,
              plan: true,
              quota,
            },
          ],
          planQuota: [quota],
        })}
      />
    </QueryClientProvider>,
  );
  expect(view.container.textContent).toContain("60% restante");
  expect(view.queryByText("Cota do plano")).toBeNull();
});

test("admin, spending and no rate: the figures read in dollars, with no warning above them", () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AdminUsageBodyForTest data={envelope({ fx: null })} />
    </QueryClientProvider>,
  );
  // The total is a dollar figure, and nothing tells the reader it is a problem.
  expect(view.container.textContent).toContain("US$ 2,30");
  expect(view.container.textContent).not.toContain(
    "Não há câmbio cadastrado. Os valores aparecem em dólares.",
  );
  expect(view.container.textContent).not.toContain("no exchange rate yet");
});

test("admin: a limit typed in dollars opens in dollars, not in reais", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AdminUsageBodyForTest
        data={envelope({
          budgets: [
            {
              agentId: "a1",
              monthlyLimitMicroUsd: 15_000_000,
              enabled: true,
              limitCurrency: "usd",
              limitOriginalMicro: 15_000_000,
              limitFxE4: null,
              spentMicroUsd: 2_300_000,
              limitStatus: "ok",
            },
          ],
        })}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(view.getAllByText("Alterar limite")[0] as HTMLElement);
  const dollars = await waitFor(() => {
    const found = document.body.querySelector('[aria-pressed="true"]');
    if (!found) throw new Error("no currency");
    return found;
  });
  expect(dollars.textContent).toBe("US$");
  const field = document.body.querySelector<HTMLInputElement>(
    'input[inputmode="decimal"]',
  );
  expect(field?.value).toBe("15,00");
});

test('admin, empty: the exchange rate is offered once, and "See agents" opens the list of agents', () => {
  let opened = 0;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AdminUsageBodyForTest
        data={envelope({ rows: [], fx: null, budgets: [], unpriced: [] })}
        onAgents={() => {
          opened += 1;
        }}
      />
    </QueryClientProvider>,
  );
  // The header carries the other one; inside the page there is the first step and no strip.
  expect(view.getAllByText("Cadastrar câmbio")).toHaveLength(1);
  fireEvent.click(view.getByText("Ver agentes"));
  expect(opened).toBe(1);
});

test("prices: search narrows thousands of models, a page is drawn, the rest waits for Show more", async () => {
  const prices = Array.from({ length: 120 }, (_, index) => ({
    provider: index % 2 ? "openai" : "anthropic",
    model: `modelo-${String(index).padStart(3, "0")}`,
    inputMicroUsdPerMillion: 1_000_000,
    outputMicroUsdPerMillion: 2_000_000,
    cacheReadMicroUsdPerMillion: null,
    cacheWriteMicroUsdPerMillion: null,
    source: "Tabela padrão",
  }));
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ prices }), {
    preconnect: real.preconnect,
  });
  try {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <PricesTabForTest
          data={envelope({
            unpriced: [{ provider: "openai", model: "sem-preco", calls: 3 }],
          })}
        />
      </QueryClientProvider>,
    );
    await view.findByText("50 de 121 modelos");
    // The one with no price is first, wherever it is in the catalogue.
    expect(view.getAllByText("sem-preco").length).toBeGreaterThan(0);
    fireEvent.click(view.getByText("Mostrar mais"));
    await view.findByText("100 de 121 modelos");
    await userEvent.type(view.getByLabelText("Buscar modelos"), "modelo-07");
    await view.findByText("10 de 10 modelos");
    await userEvent.type(view.getByLabelText("Buscar modelos"), "nada-disso", {
      initialSelectionStart: 0,
      initialSelectionEnd: 20,
    });
    await view.findByText("Nenhum modelo com “nada-disso”.");
  } finally {
    globalThis.fetch = real;
  }
});

test("an empty price list and a month with no calls use the shared empty state (#293)", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ prices: [] }), {
    preconnect: real.preconnect,
  });
  try {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <PricesTabForTest data={envelope({})} />
      </QueryClientProvider>,
    );
    const title = await view.findByText("Nenhum preço ainda.");
    expect(title.getAttribute("data-slot")).toBe("empty-title");
    expect(view.container.querySelector("[data-slot=empty-icon]")).toBeTruthy();
  } finally {
    globalThis.fetch = real;
  }
});
