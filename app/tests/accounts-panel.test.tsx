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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountsPanel } from "@/components/accounts/accounts-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { accountKeys } from "@/lib/accounts/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { modelKeys } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const row = (n: number, extra: Record<string, unknown>) => ({
  id: ID(n),
  provider: "openrouter",
  vendor: "openrouter",
  label: `Account ${n}`,
  kind: "api_key",
  priority: n - 1,
  status: "ok",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: null,
  ...extra,
});

let accounts: Record<string, unknown>[];
let companyAccounts: Record<string, unknown>[] | null;
let strategies: Record<string, string | null>;
let calls: { method: string; path: string; body: unknown }[];
let forbidden: boolean;
let providerFails: boolean;

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  void i18n.changeLanguage("en");
  forbidden = false;
  providerFails = false;
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
    workspaceMode: "company",
  });
  // An AI answers unless a test says otherwise (#560).
  queryClient.setQueryData(modelKeys.catalogue, {
    usable: true,
    models: [],
    choosable: false,
  } as never);
  calls = [];
  strategies = {};
  accounts = [];
  companyAccounts = null;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") calls.push({ method, path, body });
      if (forbidden) return Response.json({ error: "no" }, { status: 403 });
      if (path.endsWith("/providers") && providerFails)
        return Response.json(
          {
            error: "providers_unavailable",
            message:
              "Não foi possível carregar a lista de provedores de IA. Tente novamente.",
          },
          { status: 502 },
        );
      if (path.endsWith("/providers"))
        return Response.json({
          providers: [
            {
              vendor: "openai",
              label: "ChatGPT / OpenAI",
              keyProvider: "openai-api",
              subscriptionProvider: "openai-codex",
              keyUrl: null,
              perPersonKey: true,
              acceptsSubscription: true,
              available: true,
            },
            {
              vendor: "openrouter",
              label: "OpenRouter",
              keyProvider: "openrouter",
              subscriptionProvider: null,
              keyUrl: null,
              perPersonKey: true,
              acceptsSubscription: false,
              available: true,
            },
            {
              vendor: "anthropic",
              label: "Anthropic",
              keyProvider: "anthropic",
              subscriptionProvider: "anthropic",
              keyUrl: null,
              perPersonKey: true,
              acceptsSubscription: true,
              available: true,
            },
          ],
        });
      if (method === "GET" && path.endsWith("/model-accounts")) {
        const company = path.includes("/api/admin/");
        return Response.json({
          accounts: company ? (companyAccounts ?? accounts) : accounts,
          strategies,
        });
      }
      if (method === "POST" && path.endsWith("/model-accounts")) {
        const replaces = (body as { replaces?: string } | undefined)?.replaces;
        const account =
          accounts.find((item) => item.id === replaces) ?? accounts[0];
        return Response.json({ account }, { status: replaces ? 200 : 201 });
      }
      if (method === "PATCH") {
        // A rename ends at the account id; a move adds `/priority` after it.
        const rename = path.endsWith("/priority")
          ? null
          : path.split("/").at(-1);
        if (rename) {
          const renamed = accounts.find((item) => item.id === rename);
          if (renamed) {
            renamed.label = (body as { label: string }).label;
            return Response.json({ account: renamed });
          }
        }
        const id = path.split("/").at(-2);
        const target = accounts.find((item) => item.id === id);
        const moved = (body as { priority: number }).priority;
        const queue = accounts
          .filter((item) => item.provider === target?.provider)
          .sort((a, b) => Number(a.priority) - Number(b.priority));
        queue.splice(queue.indexOf(target as never), 1);
        queue.splice(moved, 0, target as never);
        queue.forEach((item, index) => {
          item.priority = index;
        });
        return Response.json({ account: target });
      }
      if (method === "DELETE") {
        const id = path.split("/").at(-1);
        accounts = accounts.filter((item) => item.id !== id);
        return Response.json({ deleted: true });
      }
      if (method === "PUT") {
        const next = body as { provider: string; strategy: string };
        strategies[next.provider] = next.strategy;
        return Response.json(next);
      }
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const open = (scope: "me" | "company" = "me") =>
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AccountsPanel scope={scope} />
      </TooltipProvider>
    </QueryClientProvider>,
  );

/** The row of one account, found by the name it draws. */
const rowOf = (view: ReturnType<typeof open>, name: string) =>
  [...view.container.querySelectorAll("[data-account-row]")].find((element) =>
    element.textContent?.includes(name),
  ) as HTMLElement;

/**
 * The Manage sheet of one account (#557): the usage bars, rename, order, refresh and remove moved
 * there from the row, so the actions are reached through it.
 */
async function openManage(view: ReturnType<typeof open>, name: string) {
  fireEvent.click(
    within(rowOf(view, name)).getByRole("button", {
      name: /^Manage /,
    }),
  );
  return view.findByRole("dialog");
}

async function closeManage(view: ReturnType<typeof open>) {
  fireEvent.click(
    within(await view.findByRole("dialog")).getByRole("button", {
      name: "Close",
    }),
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
}

test("with no account, it says the company's AI is what is in use", async () => {
  const view = open();
  await view.findByText("No account of yours yet.");
  expect(view.container.textContent).toContain("company's AI");
});

test("with no account and no AI that can run, it says agents don't work", async () => {
  queryClient.setQueryData(modelKeys.catalogue, {
    usable: false,
    models: [],
    choosable: false,
  } as never);
  const view = open();
  await view.findByText("No account of yours yet.");
  expect(view.container.textContent).toContain(
    "Agents don't work without an AI account.",
  );
  expect(view.container.textContent).not.toContain("company's AI");
});

test("a company with no account and no AI says so instead of the installation", async () => {
  queryClient.setQueryData(modelKeys.catalogue, {
    usable: false,
    models: [],
    choosable: false,
  } as never);
  const view = open("company");
  await view.findByText("No company account yet.");
  expect(view.container.textContent).toContain(
    "Your agents don't work without an AI account.",
  );
  expect(view.container.textContent).not.toContain(
    "agents use the installation's AI",
  );
});

test("the empty state has its own Add account press, which opens the sheet (#293)", async () => {
  const view = open();
  await view.findByText("No account of yours yet.");
  const box = view.container.querySelector(
    "[data-slot=accounts-empty]",
  ) as HTMLElement;
  expect(box).toBeTruthy();
  // The page's "+ Add account" is another press; this one sits in the empty box.
  const press = within(box).getByRole("button", { name: "+ Add account" });
  fireEvent.click(press);
  expect(await view.findByRole("dialog")).toBeTruthy();
});

test("each status is said in words, not only in colour, and an unknown one needs attention", async () => {
  accounts = [
    row(1, { status: "ok" }),
    row(2, { status: "no_balance" }),
    row(3, { status: "paused", pausedUntil: "2099-11-12T17:30:00.000Z" }),
    row(4, { status: "paused" }),
    row(5, { status: "invalid" }),
    row(6, { status: "from-the-future" }),
    row(7, { status: "reconnect" }),
  ];
  const view = open();
  await view.findByText("Account working");
  /*
   * THE STATE IS SAID ONCE (CEO 05/12, #690): in the badge only; the summary line stops at the
   * kind of account ("OpenRouter · Chave"). The unknown status counts as attention.
   */
  expect(view.getAllByText("No balance")).toHaveLength(1);
  expect(view.queryByText(/· No balance$/)).toBeNull();
  expect(view.getAllByText(/^Paused until /)).toHaveLength(1);
  expect(view.queryByText(/· Paused until /)).toBeNull();
  expect(view.getAllByText("Account paused")).toHaveLength(1);
  expect(view.queryByText(/· Account paused$/)).toBeNull();
  // Two accounts in this list need reconnecting: the reconnect one and the unknown one.
  expect(view.getAllByText("Needs reconnecting")).toHaveLength(2);
  expect(view.queryAllByText(/· Needs reconnecting$/)).toHaveLength(0);
  expect(view.getAllByText("Needs attention")).toHaveLength(1);
  expect(view.queryByText(/· Needs attention$/)).toBeNull();
});

test("a plan account is named by its e-mail and sits in the same card as the key", async () => {
  accounts = [
    row(1, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      accountIdentifier: "maya@example.com",
      /*
       * THE APP'S OWN NAME, NOT ONE SOMEBODY CHOSE (#129, Atlas after the main check). A plan sign-in
       * arrives labelled "Main account"; the e-mail says more, so the identifier wins over a label
       * the app wrote itself. A label a person typed still wins over both — the next test covers it.
       */
      label: "Main account",
    }),
    row(2, { provider: "openai-api", vendor: "openai", label: "Work key" }),
  ];
  const view = open();
  await view.findByText("maya@example.com");
  expect(view.getByText("Work key")).toBeTruthy();
  // One card holds the plan and the key; the provider no longer gets a card of its own.
  expect(
    view.container.querySelectorAll("[data-slot=accounts-card]"),
  ).toHaveLength(1);
  // Never the key, never a long identifier.
  expect(view.container.textContent).not.toContain("sk-");
});

test("a name somebody typed wins over the e-mail", async () => {
  accounts = [
    row(1, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      accountIdentifier: "maya@example.com",
      label: "Trabalho",
    }),
  ];
  const view = open();
  await view.findByText("Trabalho");
  // The identifier is not shown beside it: one name per card, and this one was chosen.
  expect(view.queryByText("maya@example.com")).toBeNull();
});

test("moving an account sends its new place, and the queue is renumbered from the server's answer", async () => {
  accounts = [row(1, {}), row(2, {}), row(3, {})];
  const view = open();
  await view.findByText("Account 3");
  const sheet = await openManage(view, "Account 3");
  fireEvent.click(within(sheet).getByRole("button", { name: "Move up" }));
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      body: { priority: 1 },
    }),
  );
  await waitFor(() => {
    const names = [
      ...view.container.querySelectorAll("[data-account-row]"),
    ].map((node) => node.querySelector("span.block.font-medium")?.textContent);
    expect(names).toEqual(["Account 1", "Account 3", "Account 2"]);
  });
  await closeManage(view);
  // The first cannot go up; the sheet says which button is not available.
  const first = await openManage(view, "Account 1");
  expect(
    (
      within(first).getByRole("button", {
        name: "Move up",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

test("the way to alternate appears from two accounts, and saves the choice for that queue", async () => {
  accounts = [row(1, {})];
  const one = open();
  await one.findByText("Account 1");
  expect(one.queryByLabelText(/^How to alternate · /)).toBeNull();
  cleanup();
  queryClient.clear();
  accounts = [row(1, {}), row(2, {})];
  strategies = { openrouter: "fill_first" };
  const view = open();
  const select = (await view.findByLabelText(
    /^How to alternate · /,
  )) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "round_robin" } });
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      body: { provider: "openrouter", strategy: "round_robin" },
    }),
  );
  await view.findByText(
    "Takes turns on each conversation, so the accounts wear evenly.",
  );
});

test("no way to alternate is picked for the person, in the section below the card", async () => {
  accounts = [row(1, {}), row(2, {})];
  strategies = { openrouter: null };
  const view = open();
  const select = (await view.findByLabelText(
    /^How to alternate · /,
  )) as HTMLSelectElement;
  // Nothing chosen yet: the selector asks, and the line below says what the list order does.
  expect(select.value).toBe("");
  await view.findByText(
    "No way chosen yet: the list order applies, the first account first.",
  );
  // The selector lives in its own section below the accounts card (#557).
  const section = view.container.querySelector(
    "section[aria-label='How to alternate']",
  );
  expect(section?.contains(select)).toBe(true);
  // Choosing the very same default is still a choice: it is kept and its sentence shows.
  fireEvent.change(select, { target: { value: "fill_first" } });
  await view.findByText(
    "Moves to the next only when the first stops or has no balance.",
  );
});

test("a way the server already holds, other than the default, counts as chosen", async () => {
  accounts = [row(1, {}), row(2, {})];
  strategies = { openrouter: "least_used" };
  const view = open();
  const select = (await view.findByLabelText(
    /^How to alternate · /,
  )) as HTMLSelectElement;
  expect(select.value).toBe("least_used");
});

test("the name on the row can be changed, and Enter saves it to the server", async () => {
  accounts = [row(1, {}), row(2, {})];
  const view = open();
  await view.findByText("Account 1");
  // Rename lives in the Manage sheet, with the field carrying what the row already says.
  const sheet = await openManage(view, "Account 1");
  fireEvent.click(within(sheet).getByRole("button", { name: "Rename" }));
  const field = view.getByLabelText("Account name") as HTMLInputElement;
  expect(field.value).toBe("Account 1");
  /*
   * Typed with userEvent, not a bare keydown: this harness only routes keys it dispatches itself
   * into React's handlers, and a keydown built by hand reached the DOM and nothing else.
   */
  const user = userEvent.setup({ document });
  await user.clear(field);
  await user.type(field, "Trabalho{Enter}");
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      body: { label: "Trabalho" },
    }),
  );
  await new Promise((r) => setTimeout(r, 500));
  await waitFor(() => expect(view.getAllByText("Trabalho")).toHaveLength(2));
  expect(accounts.find((item) => item.id === ID(1))?.label).toBe("Trabalho");
});

test("Esc closes the name field and changes nothing", async () => {
  accounts = [row(1, {})];
  const view = open();
  await view.findByText("Account 1");
  const sheet = await openManage(view, "Account 1");
  fireEvent.click(within(sheet).getByRole("button", { name: "Rename" }));
  const field = view.getByLabelText("Account name") as HTMLInputElement;
  const user = userEvent.setup({ document });
  await user.clear(field);
  await user.type(field, "Trabalho{Escape}");
  await waitFor(() => expect(view.queryByLabelText("Account name")).toBeNull());
  expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
  expect(view.getByText("Account 1")).toBeTruthy();
});

test("the Manage sheet offers Rename, for the keyboard and the phone", async () => {
  accounts = [row(1, {})];
  const view = open();
  await view.findByText("Account 1");
  const sheet = await openManage(view, "Account 1");
  fireEvent.click(within(sheet).getByRole("button", { name: "Rename" }));
  expect(view.getByLabelText("Account name")).toBeTruthy();
});

test("a refused name keeps the field open with what the person typed", async () => {
  accounts = [row(1, {})];
  const view = open();
  await view.findByText("Account 1");
  const sheet = await openManage(view, "Account 1");
  fireEvent.click(within(sheet).getByRole("button", { name: "Rename" }));
  const field = view.getByLabelText("Account name") as HTMLInputElement;
  forbidden = true;
  const user = userEvent.setup({ document });
  await user.clear(field);
  await user.type(field, "Trabalho{Enter}");
  await view.findByText("That didn't work. Try again in a moment.");
  expect((view.getByLabelText("Account name") as HTMLInputElement).value).toBe(
    "Trabalho",
  );
});

test("removing asks first, and only the confirmation deletes", async () => {
  accounts = [row(1, {}), row(2, {})];
  const view = open();
  await view.findByText("Account 2");
  const sheet = await openManage(view, "Account 2");
  fireEvent.click(within(sheet).getByRole("button", { name: "Remove" }));
  expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
  fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
  expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
  fireEvent.click(within(sheet).getByRole("button", { name: "Remove" }));
  fireEvent.click(await within(sheet).findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: "DELETE" }));
  await waitFor(() => expect(view.queryByText("Account 2")).toBeNull());
});

test("when the server says no, the person is told why and nothing else is offered", async () => {
  forbidden = true;
  const view = open();
  await view.findByText(
    "Your administrator turned off connecting your own account.",
  );
  expect(view.queryByRole("button", { name: "+ Add account" })).toBeNull();
});

test("a personal plan that is also the company's carries the badge, and the company's list does not", async () => {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "ceo",
    email: "ceo@turno.local",
    role: "admin",
    onboarding: null,
  });
  accounts = [
    row(1, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      label: "GPT",
      accountIdentifier: "ceo@turno.local",
    }),
  ];
  companyAccounts = [
    row(2, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      label: "Conta 1",
      accountIdentifier: "CEO@TURNO.LOCAL",
    }),
  ];
  const view = open();
  await view.findByText("GPT");
  expect(await view.findByText("Also the company's")).toBeTruthy();
  cleanup();

  const company = open("company");
  await company.findByText("CEO@TURNO.LOCAL");
  expect(company.queryByText("Also the company's")).toBeNull();
});

test("the company's panel says who it is for", async () => {
  accounts = [row(1, {})];
  const view = open("company");
  await view.findByText("Account 1");
  expect(view.container.textContent).toContain(
    "People who connect their own account use theirs first.",
  );
});

/*
 * USAGE-UI: the plan's usage belongs to the account, on the account's own row, for every plan
 * account. The cases the CEO asked for: an account with no usage data, one with nothing left, and
 * several accounts of the same provider, each showing its own.
 */
const quotaRow = (
  n: number,
  windows: Array<{
    key: string;
    usedPercent: number | null;
    resetAt: string | null;
  }>,
) => ({
  accountId: ID(n),
  provider: "openai-codex",
  vendor: "openai",
  plan: "ChatGPT Plus",
  fetchedAt: "2026-11-14T15:00:00.000Z",
  windows,
});

/** Answers the engine and the usage envelope the rows read. */
/** The quota read, with or without `?fresh=1` (what "Refresh usage" asks for). */
const isQuota = (path: string) =>
  path.split("?")[0]?.endsWith("/quota") === true;

function serveUsage(quotas: ReturnType<typeof quotaRow>[]) {
  const before = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/usage/me"))
        return Response.json({
          month: "2026-11",
          months: ["2026-11"],
          fx: null,
          rows: [],
          totals: {
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costMicroUsd: 0,
            costBrlMicro: 0,
            unpricedCalls: 0,
          },
          budgets: [],
          planQuota: quotas,
        });
      return before(input, init);
    },
    { preconnect: before.preconnect },
  ) as typeof globalThis.fetch;
  return () => {
    globalThis.fetch = before;
  };
}

test("while the quota read is open the row says it is reading, not that there is no usage (#559)", async () => {
  accounts = [
    row(1, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      accountIdentifier: "maya@example.com",
    }),
  ];
  const restore = serveUsage([]);
  /*
   * THE PROVIDER READ TAKES ~20 s IN PRODUCTION (#559). A promise held here is that wait: the row
   * must say "Lendo uso…" while it is open, and only fall back to "Uso indisponível" if it ends
   * with nothing. Before, the empty state was drawn from the first frame.
   */
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const before = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" && isQuota(String(input))) {
        await gate;
        return Response.json({
          quota: {
            ...quotaRow(1, [
              { key: "session", usedPercent: 25, resetAt: null },
            ]),
            accountId: ID(1),
            provider: "openai-codex",
          },
        });
      }
      return before(input, init);
    },
    { preconnect: before.preconnect },
  ) as typeof globalThis.fetch;
  try {
    const view = open();
    await view.findByText("maya@example.com");
    await view.findByText(/Reading usage…/);
    expect(view.queryByText(/Usage unavailable/)).toBeNull();
    release();
    await view.findByText(/75% left/);
    expect(view.queryByText(/Reading usage…/)).toBeNull();
  } finally {
    globalThis.fetch = before;
    restore();
  }
});

test("the row headlines the tightest window, not the first one the plan measures (#559)", async () => {
  accounts = [
    row(1, {
      provider: "commandcode",
      vendor: "commandcode",
      kind: "subscription",
    }),
  ];
  const restore = serveUsage([
    quotaRow(1, [
      // Session full, month spent: the month is what stops the account.
      { key: "session", usedPercent: 0, resetAt: null },
      { key: "week", usedPercent: 3, resetAt: "2026-12-04T12:00:00.000Z" },
      { key: "month", usedPercent: 100, resetAt: "2026-12-20T12:00:00.000Z" },
    ]),
  ]);
  try {
    const view = open();
    await view.findByText("Account 1");
    await waitFor(() => expect(view.getByText(/· 0% left/)).toBeTruthy());
    expect(view.queryByText(/· 100% left/)).toBeNull();
  } finally {
    restore();
  }
});

test("a key account with a stored 0% says there is no usage data, not 0% (#606)", async () => {
  /*
   * THE PROVIDER HAS NO READER (#669 changed the fixture, not the rule). It used to be
   * `commandcode`, which HAS one now: a key of a provider the server reads shows its usage, so the
   * case this test describes — a snapshot filed under a key nobody reads — is any other provider.
   * The snapshot's provider is the other one on purpose: a key's reading belongs to its own
   * provider's reader.
   */
  accounts = [
    row(1, {
      provider: "openrouter",
      vendor: "openrouter",
      kind: "api_key",
    }),
  ];
  const restore = serveUsage([
    quotaRow(1, [
      { key: "session", usedPercent: 0, resetAt: null },
      { key: "month", usedPercent: 100, resetAt: "2026-12-20T12:00:00.000Z" },
    ]),
  ]);
  try {
    const view = open();
    await view.findByText("Account 1");
    await view.findByText(/No usage data for this account/);
    expect(view.queryByText(/% left/)).toBeNull();
    expect(view.queryByText(/Reading usage/)).toBeNull();
  } finally {
    restore();
  }
});

test("an account with no usage data says so, and never shows a made-up 100%", async () => {
  accounts = [
    row(1, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      accountIdentifier: "maya@example.com",
    }),
  ];
  const restore = serveUsage([]);
  try {
    const view = open();
    await view.findByText("maya@example.com");
    await view.findByText(/Usage unavailable/);
    expect(view.queryByText(/% left/)).toBeNull();
  } finally {
    restore();
  }
});

for (const status of ["invalid", "reconnect"] as const) {
  test(`a ${status} account shows no usage block`, async () => {
    accounts = [
      row(1, {
        provider: "openai-codex",
        vendor: "openai",
        kind: "subscription",
        status,
        accountIdentifier: "maya@example.com",
      }),
    ];
    const restore = serveUsage([
      quotaRow(1, [
        {
          key: "session",
          usedPercent: 100,
          resetAt: "2026-11-14T18:32:00.000Z",
        },
      ]),
    ]);
    try {
      const view = open();
      await view.findByText("maya@example.com");
      expect(view.queryByTestId("plan-usage")).toBeNull();
      // The state is drawn once, in the badge (CEO 05/12).
      // Both the server's `invalid` and its `reconnect` mean the same to a person (#557).
      expect(view.getAllByText("Needs reconnecting")).toHaveLength(1);
      expect(view.queryByText(/· Needs reconnecting$/)).toBeNull();
    } finally {
      restore();
    }
  });
}

test("a reconnect account opens the sign-in instead of only saying it needs reconnecting", async () => {
  accounts = [row(1, { status: "reconnect" })];
  const view = open();
  await view.findByText("Needs reconnecting");
  // The action is a button on the row now, not an item inside the ⋯ menu (#467).
  fireEvent.click(await view.findByRole("button", { name: "Reconnect" }));
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Reconnect account");
  expect(dialog.textContent).toContain("OpenRouter");
});

test("a Claude key account reconnects straight into the key form", async () => {
  accounts = [
    row(1, {
      provider: "anthropic",
      vendor: "anthropic",
      kind: "api_key",
      status: "reconnect",
    }),
  ];
  const view = open();
  await view.findByText("Needs reconnecting");
  fireEvent.click(await view.findByRole("button", { name: "Reconnect" }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() =>
    expect(dialog.textContent).toContain("Get a key at Claude."),
  );
  expect(dialog.textContent).not.toContain("How do you want to sign in?");
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Key"), "sk-fresh");
  await user.click(view.getByRole("button", { name: "Test and connect" }));
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      body: { replaces: ID(1) },
    }),
  );
});

test("nothing left is 0% left, in red, and still says when it comes back", async () => {
  accounts = [
    row(1, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      accountIdentifier: "maya@example.com",
    }),
  ];
  const restore = serveUsage([
    quotaRow(1, [
      { key: "session", usedPercent: 100, resetAt: "2026-11-14T18:32:00.000Z" },
      { key: "week", usedPercent: 63, resetAt: "2026-11-20T18:26:00.000Z" },
    ]),
  ]);
  try {
    const view = open();
    await view.findByText("maya@example.com");
    await openManage(view, "maya@example.com");
    const left = await view.findAllByTestId("plan-usage-left");
    expect(left.map((node) => node.textContent)).toEqual([
      "0% left",
      "37% left",
    ]);
    // The empty one is the one that is drawn in red.
    expect(left[0]?.className).toContain("text-destructive");
    expect(left[1]?.className).not.toContain("text-destructive");
    // One line per window, with the label a person reads and the time until it comes back.
    // The same window name everywhere since #195 (aba030dc2). The sheet is a portal, outside the
    // render's container, so its words are read from the dialog.
    const sheet = await view.findByRole("dialog");
    expect(sheet.textContent).toContain("5-hour session");
    expect(sheet.textContent).toContain("Week");
    expect(sheet.textContent).toMatch(/(\d+ d|\d+ h|\d+ min)/);
  } finally {
    restore();
  }
});

test("a window with no reset keeps the renewal column and says it was not informed", async () => {
  accounts = [
    row(1, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      accountIdentifier: "maya@example.com",
    }),
  ];
  const restore = serveUsage([
    quotaRow(1, [
      { key: "session", usedPercent: 18, resetAt: null },
      { key: "week", usedPercent: 54, resetAt: "2026-11-20T18:26:00.000Z" },
    ]),
  ]);
  try {
    const view = open();
    await view.findByText("maya@example.com");
    // The row headlines the tightest window (the week, at 46%); the full set is in the sheet.
    await view.findByText(/46% left/);
    const sheet = await openManage(view, "maya@example.com");
    // The missing reset is said in the same column as the real time, not left as a gap that
    // moves the percentage and changes the row's height (#323, CEO 18/11).
    const session = sheet.querySelector("[data-window='session']");
    const week = sheet.querySelector("[data-window='week']");
    expect(session?.textContent).toContain("Renewal not informed");
    expect(week?.textContent).not.toContain("Renewal not informed");
    expect(week?.textContent).toMatch(/(\d+ d|\d+ h|\d+ min)/);
  } finally {
    restore();
  }
});

test("several accounts of one provider each show their own usage", async () => {
  accounts = [
    row(1, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      accountIdentifier: "maya@example.com",
      priority: 0,
    }),
    row(2, {
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      accountIdentifier: "second@example.com",
      priority: 1,
    }),
  ];
  const restore = serveUsage([
    quotaRow(1, [{ key: "session", usedPercent: 25, resetAt: null }]),
    quotaRow(2, [{ key: "session", usedPercent: 90, resetAt: null }]),
  ]);
  try {
    const view = open();
    await view.findByText("maya@example.com");
    await view.findByText("second@example.com");
    // Each row headlines its OWN reading, never the other account's.
    expect(view.getByText(/75% left/)).toBeTruthy();
    expect(view.getByText(/10% left/)).toBeTruthy();
    // The full set is in the sheet of that account. 10% is amber, not yet red.
    const sheet = await openManage(view, "second@example.com");
    const rows = [...within(sheet).getAllByTestId("plan-usage-left")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toBe("10% left");
    expect(rows[0]?.className).toContain("text-amber-600");
  } finally {
    restore();
  }
});

test("Settings › AI asks for each eligible account's usage instead of waiting for the sidebar", async () => {
  accounts = [
    row(1, {
      provider: "commandcode",
      vendor: "commandcode",
      kind: "subscription",
    }),
  ];
  const restoreUsage = serveUsage([]);
  const usageFetch = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method === "POST" && isQuota(path)) {
        reads += 1;
        return Response.json({
          quota: {
            ...quotaRow(1, [
              { key: "session", usedPercent: 25, resetAt: null },
            ]),
            provider: "commandcode",
            vendor: "commandcode",
          },
        });
      }
      return usageFetch(input, init);
    },
    { preconnect: usageFetch.preconnect },
  ) as typeof globalThis.fetch;
  try {
    const view = open();
    await view.findByText("Account 1");
    await view.findByText(/75% left/);
    expect(view.queryByText("Usage unavailable")).toBeNull();
    expect(reads).toBe(1);

    const sheet = await openManage(view, "Account 1");
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Refresh usage" }),
    );
    await waitFor(() => expect(reads).toBe(2));
  } finally {
    globalThis.fetch = usageFetch;
    restoreUsage();
  }
});

test("a provider-list failure is visible in the page and the picker, and retry recovers", async () => {
  providerFails = true;
  const view = open();
  await view.findByRole("alert");
  expect(view.getByRole("alert").textContent).toContain(
    "Couldn't load the list of AI providers",
  );
  fireEvent.click(view.getByRole("button", { name: "+ Add account" }));
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "Couldn't load the list of AI providers",
  );
  providerFails = false;
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(await view.findByText("OpenRouter")).toBeTruthy();
});

test("every account opens the same Manage sheet, and a move that does not apply says why", async () => {
  accounts = [
    row(1, {
      provider: "commandcode",
      vendor: "commandcode",
      label: "CommandCode",
      kind: "api_key",
    }),
    row(2, {
      provider: "openai-codex",
      vendor: "openai",
      label: "ChatGPT",
      kind: "subscription",
      accountIdentifier: "chat@example.com",
    }),
    row(3, {
      provider: "claude-code",
      vendor: "anthropic",
      label: "Claude",
      kind: "subscription",
      accountIdentifier: "claude@example.com",
    }),
  ];
  const view = open();
  await view.findByText("CommandCode");
  // Every row has the same one press, and no row carries the four actions itself (#557).
  for (const name of ["CommandCode", "ChatGPT", "Claude"]) {
    const row = rowOf(view, name);
    expect(within(row).getByRole("button", { name: /^Manage / })).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Reconnect" })).toBeNull();
  }
  const sheet = await openManage(view, "CommandCode");
  for (const name of [
    "Rename",
    "Refresh usage",
    "Move up",
    "Move down",
    "Remove",
  ])
    expect(within(sheet).getByRole("button", { name })).toBeTruthy();
  await closeManage(view);
  // Claude's e-mail is managed by Claude Code: no Rename, and both moves say why they are off.
  const claude = await openManage(view, "Claude");
  expect(within(claude).queryByRole("button", { name: "Rename" })).toBeNull();
  const up = within(claude).getByRole("button", {
    name: "Move up",
  }) as HTMLButtonElement;
  expect(up.disabled).toBe(true);
  expect(up.getAttribute("title")).toBe(
    "Claude accounts are managed by Claude Code and cannot be reordered.",
  );
});

test("usage nobody could read says so in the bars' place, with the reason", async () => {
  /*
   * A KEY WHOSE PROVIDER HAS NO READER (#669). It used to be CommandCode, which has one now and
   * is asked for its usage like a plan; the sentence this test proves is about the providers the
   * server cannot read at all.
   */
  accounts = [
    row(1, {
      provider: "openrouter",
      vendor: "openrouter",
      label: "OpenRouter",
      kind: "api_key",
    }),
  ];
  const view = open();
  await view.findByText(/No usage data for this account/);
  // The reason left the tooltip with the bars: it is written in the Manage sheet (#557).
  const sheet = await openManage(view, "OpenRouter");
  expect(
    within(sheet).getByText(
      "This account uses a key; usage isn't reported here.",
    ),
  ).toBeTruthy();
});

test("Solo empty state says an account is needed without mentioning company", async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
    workspaceMode: "solo",
  });
  const view = open();
  expect(
    await view.findByText("Add an AI account so your agents can work."),
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain("company");
});

/**
 * #467: a Claude account whose login is gone. One state on its row, no "usage unavailable" beside
 * it, and "Refresh usage" always answers in words: what it found, or why it could not.
 */
const CLAUDE_ID = "claude-code:11111111-1111-4111-8111-111111111111";
const claudeNeedingReconnect = () => ({
  id: CLAUDE_ID,
  provider: "claude-code",
  vendor: "anthropic",
  label: "claude@example.com",
  kind: "subscription",
  priority: 1,
  status: "invalid",
  pausedUntil: null,
  lastError: "not_logged_in",
  accountIdentifier: "claude@example.com",
});

async function pressRefreshUsage(view: ReturnType<typeof open>, name: string) {
  if (!view.queryByRole("dialog")) await openManage(view, name);
  fireEvent.click(
    within(await view.findByRole("dialog")).getByRole("button", {
      name: "Refresh usage",
    }),
  );
}

function answerQuota(answer: () => Response) {
  const before = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" && isQuota(String(input))) return answer();
      return before(input, init);
    },
    { preconnect: before.preconnect },
  ) as typeof globalThis.fetch;
}

test("a Claude account that needs reconnecting shows its e-mail, one state and no usage placeholder (#467)", async () => {
  accounts = [claudeNeedingReconnect()];
  const restoreUsage = serveUsage([]);
  try {
    const view = open();
    await view.findByText("claude@example.com");
    await view.findByText("Needs reconnecting");
    expect(view.queryByText("Usage unavailable")).toBeNull();
    expect(view.queryByText("Needs attention")).toBeNull();
  } finally {
    restoreUsage();
  }
});

test("Refresh usage on that account says why it cannot read, in words (#467)", async () => {
  accounts = [claudeNeedingReconnect()];
  const restoreUsage = serveUsage([]);
  try {
    const view = open();
    await view.findByText("claude@example.com");
    answerQuota(() =>
      Response.json({
        quota: {
          provider: "claude-code",
          windows: [],
          fetchedAt: null,
          unavailableReason: "O login do Claude venceu. Reconecte a conta.",
        },
      }),
    );
    await pressRefreshUsage(view, "claude@example.com");
    await view.findByText("O login do Claude venceu. Reconecte a conta.");
  } finally {
    restoreUsage();
  }
});

test("Refresh usage shows the server's message when the route fails, and never nothing (#467)", async () => {
  accounts = [claudeNeedingReconnect()];
  const restoreUsage = serveUsage([]);
  try {
    const view = open();
    await view.findByText("claude@example.com");
    answerQuota(() =>
      Response.json(
        { error: "usage_failed", message: "Não foi possível ler o uso." },
        { status: 502 },
      ),
    );
    await pressRefreshUsage(view, "claude@example.com");
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe("Não foi possível ler o uso.");
    // A body with no message still gets a sentence.
    answerQuota(() => new Response("", { status: 500 }));
    await pressRefreshUsage(view, "claude@example.com");
    await waitFor(() =>
      expect(view.getByRole("alert").textContent).toBe(
        "Couldn't read this account's usage. Try again.",
      ),
    );
  } finally {
    restoreUsage();
  }
});

test("Reconnect opens the sign-in of THAT account (#467)", async () => {
  accounts = [claudeNeedingReconnect()];
  const restoreUsage = serveUsage([]);
  try {
    const view = open();
    await view.findByText("claude@example.com");
    // One Reconnect per row, on the row itself: it opens the sign-in of THIS account (#467).
    fireEvent.click(await view.findByRole("button", { name: "Reconnect" }));
    await view.findByText("Reconnect account");
  } finally {
    restoreUsage();
  }
});

test("a Claude row says why it needs reconnecting, from the server's code, in the screen's language (#467)", async () => {
  accounts = [
    {
      ...claudeNeedingReconnect(),
      needsReconnect: true,
      reconnectReason: "credentials_empty",
    },
  ];
  const restoreUsage = serveUsage([]);
  try {
    const view = open();
    await view.findByText("claude@example.com");
    // The reason is in the Manage sheet, where the bars and the actions now live (#557).
    const sheet = await openManage(view, "claude@example.com");
    expect(
      within(sheet).getByText(
        "This account's sign-in is empty. Use Reconnect to sign in to Claude again.",
      ),
    ).toBeTruthy();
    expect(sheet.textContent).not.toContain("credentials_empty");
  } finally {
    restoreUsage();
  }
});

test("an account that signs in again is read again, and Refresh usage asks for a new reading (#467)", async () => {
  accounts = [
    { ...claudeNeedingReconnect(), reconnectReason: "credentials_empty" },
  ];
  const restoreUsage = serveUsage([]);
  const asked: string[] = [];
  const before = globalThis.fetch;
  let signedIn = false;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" && isQuota(String(input))) {
        asked.push(String(input));
        return Response.json({
          quota: signedIn
            ? {
                ...quotaRow(1, [
                  { key: "session", usedPercent: 25, resetAt: null },
                ]),
                accountId: CLAUDE_ID,
                provider: "claude-code",
              }
            : {
                provider: "claude-code",
                windows: [],
                fetchedAt: null,
                unavailableReason: "credentials_empty",
              },
        });
      }
      return before(input, init);
    },
    { preconnect: before.preconnect },
  ) as typeof globalThis.fetch;
  try {
    const view = open();
    await view.findByText("Needs reconnecting");
    await waitFor(() => expect(asked.length).toBe(1));
    signedIn = true;
    accounts = [
      { ...claudeNeedingReconnect(), status: "ok", reconnectReason: null },
    ];
    // Only the list is read again, as after a sign-in: the reading has to follow on its own.
    await queryClient.invalidateQueries({ queryKey: accountKeys.list("me") });
    // The row does not keep the reading of the login that is gone.
    await view.findByText(/75% left/);
    const already = asked.length;
    await pressRefreshUsage(view, "claude@example.com");
    await waitFor(() => expect(asked.length).toBeGreaterThan(already));
    expect(asked.at(-1)).toContain("/quota?fresh=1");
    await view.findByText("Usage updated.");
  } finally {
    globalThis.fetch = before;
    restoreUsage();
  }
});

test("a late reading is said for Claude only, whose server waits for a new one (#467)", async () => {
  const other = {
    ...claudeNeedingReconnect(),
    id: "x1",
    provider: "commandcode",
    vendor: "commandcode",
    label: "other@example.com",
    accountIdentifier: "other@example.com",
    status: "ok",
  };
  accounts = [{ ...claudeNeedingReconnect(), status: "ok" }, other];
  const restoreUsage = serveUsage([]);
  const before = globalThis.fetch;
  try {
    const view = open();
    await view.findByText("claude@example.com");
    answerQuota(() =>
      Response.json({
        quota: {
          ...quotaRow(1, [{ key: "session", usedPercent: 25, resetAt: null }]),
          stale: true,
        },
      }),
    );
    await pressRefreshUsage(view, "claude@example.com");
    await view.findByText(
      "Claude took too long to answer. Try Refresh usage again.",
    );
    await closeManage(view);
    await pressRefreshUsage(view, "other@example.com");
    await view.findByText("Usage updated.");
  } finally {
    globalThis.fetch = before;
    restoreUsage();
  }
});

/**
 * THE WAY OUT WHEN THE PROVIDERS LIST IS DOWN (#467).
 *
 * `provider` comes from `GET /api/me/model-accounts/providers`. With that route failing it was
 * null, and the row — which said "Use Reconnect" — drew no button, because the button was built
 * from the provider. A Claude account gets a stand-in from the catalogue, so the action it is told
 * to take exists; every other vendor keeps no button and stops being told to press one.
 */
test("with the providers route down, a Claude row still offers Reconnect (#467)", async () => {
  providerFails = true;
  accounts = [
    { ...claudeNeedingReconnect(), reconnectReason: "credentials_empty" },
  ];
  const view = open();
  await view.findByText("claude@example.com");
  // The row says it needs reconnecting and the button that fixes it is there, even with the
  // providers route down: the catalogue names Claude, so the action exists (#467).
  expect(view.getAllByText("Needs reconnecting")).toHaveLength(1);
  expect(view.queryByText(/· Needs reconnecting$/)).toBeNull();
  const reconnect = await view.findByRole("button", { name: "Reconnect" });
  fireEvent.click(reconnect);
  // And it opens the sign-in sheet, for THAT account, on the provider the button was drawn from.
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Reconnect account");
  expect(dialog.textContent).toContain("Claude");
});

test("with the providers route down, another vendor is not told to press a button it lacks (#467)", async () => {
  providerFails = true;
  accounts = [
    row(1, {
      provider: "openrouter",
      vendor: "openrouter",
      status: "reconnect",
    }),
  ];
  const view = open();
  await view.findByText("Needs reconnecting");
  // No button, because nothing the server confirmed says how to reconnect it.
  expect(view.queryByRole("button", { name: "Reconnect" })).toBeNull();
  // And the sheet no longer points at a control that is not on the screen.
  const sheet = await openManage(view, "Account 1");
  expect(
    within(sheet).queryByText("Reconnect this account to read its usage."),
  ).toBeNull();
  expect(
    within(sheet).getByText(
      "The provider list didn't load, so this account can't be reconnected yet.",
    ),
  ).toBeTruthy();
});

test("with the providers route down, the card names the provider and shows its mark (#467)", async () => {
  providerFails = true;
  accounts = [claudeNeedingReconnect()];
  const view = open();
  await view.findByText("claude@example.com");
  // Not "anthropic" in lowercase: the name a person reads, with the catalogue's mark beside it.
  expect(view.getByText(/^Claude · Plan/)).toBeTruthy();
  expect(view.container.textContent).not.toContain("anthropic ·");
});

test("with the providers list, a Claude row behaves exactly as before (#467)", async () => {
  accounts = [
    { ...claudeNeedingReconnect(), reconnectReason: "credentials_empty" },
  ];
  const view = open();
  await view.findByText("claude@example.com");
  // The real provider from the server is used, not the stand-in.
  fireEvent.click(await view.findByRole("button", { name: "Reconnect" }));
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Reconnect account");
});
