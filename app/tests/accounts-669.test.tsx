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
import { cleanup, render } from "@testing-library/react";
import { AccountsPanel } from "@/components/accounts/accounts-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";
import { modelKeys } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * #669: the AI accounts screen reads usage from the reader of the provider, plan or key, and a
 * login the provider refused is drawn as Reconnect.
 *
 * Both were wrong for the same reason: the screen was written before the key readers existed and
 * before the usage reader could name a dead login. OpenCode Go and CommandCode keep their usage in
 * `quota_snapshot` and the screen never asked for it, then wrote "No usage data" over it; a Claude
 * plan whose renewal the provider answered with `invalid_grant` kept saying "Account working"
 * because only the account list was consulted, and the list cannot see the refusal.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const account = (n: number, extra: Record<string, unknown>) => ({
  id: ID(n),
  provider: "opencode-go",
  vendor: "opencode-go",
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
/** The answer of each account's `/quota` read, by account id. */
let quotas: Record<string, unknown>;

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  void i18n.changeLanguage("en");
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
    workspaceMode: "company",
  });
  // An AI answers, so the empty screen is not what a test is looking at (#560).
  queryClient.setQueryData(modelKeys.catalogue, {
    usable: true,
    models: [],
    choosable: false,
  } as never);
  accounts = [];
  quotas = {};
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      if (path.endsWith("/providers")) return Response.json({ providers: [] });
      if (method === "GET" && path.endsWith("/model-accounts"))
        return Response.json({ accounts, strategies: {} });
      if (method === "POST" && (path.split("?")[0] ?? "").endsWith("/quota"))
        return Response.json(
          quotas[path.split("/").at(-2) ?? ""] ?? { quota: null },
        );
      if (path.includes("/api/usage/me"))
        return Response.json({
          month: "2026-12",
          months: ["2026-12"],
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
          planQuota: [],
        });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof globalThis.fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const open = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AccountsPanel scope="me" />
      </TooltipProvider>
    </QueryClientProvider>,
  );

test("an OpenCode Go key shows the usage its reader reports (#669)", async () => {
  accounts = [account(1, {})];
  quotas[ID(1)] = {
    refreshed: true,
    needsReconnect: false,
    quota: {
      accountId: ID(1),
      provider: "opencode-go",
      plan: "Go",
      fetchedAt: "2026-12-02T12:00:00.000Z",
      unavailableReason: null,
      windows: [
        { key: "session", usedPercent: 37, resetAt: null },
        // The month is the window that constrains the account, and it is the one the row says.
        { key: "month", usedPercent: 62, resetAt: "2026-12-20T12:00:00.000Z" },
      ],
    },
  };

  const view = open();
  await view.findByText("Account 1");

  await view.findByText(/38% left/);
  expect(view.queryByText(/No usage data for this account/)).toBeNull();
  expect(view.queryByText(/Reading usage/)).toBeNull();
});

test("a Claude plan whose login the provider refused shows Reconnect, not Account working (#669)", async () => {
  accounts = [
    account(1, {
      provider: "claude-code",
      vendor: "anthropic",
      kind: "subscription",
      label: "ceo@example.com",
      accountIdentifier: "ceo@example.com",
      status: "ok",
    }),
  ];
  quotas[ID(1)] = {
    refreshed: true,
    needsReconnect: true,
    quota: {
      accountId: ID(1),
      provider: "claude-code",
      plan: null,
      fetchedAt: "2026-12-02T12:00:00.000Z",
      unavailableReason: "login_expired",
      windows: [],
    },
  };

  const view = open();
  await view.findByText("ceo@example.com");

  expect(await view.findByRole("button", { name: "Reconnect" })).toBeTruthy();
  expect(view.queryByText("Account working")).toBeNull();
  // Said once, in the badge; the summary does not repeat it (CEO 05/12).
  expect(view.getAllByText("Needs reconnecting")).toHaveLength(1);
  expect(view.queryByText(/· Needs reconnecting$/)).toBeNull();
});

test("a key whose provider has no reader still says there is no usage to show (#669)", async () => {
  accounts = [
    account(1, {
      provider: "openrouter",
      vendor: "openrouter",
      kind: "api_key",
    }),
  ];

  const view = open();
  await view.findByText("Account 1");

  await view.findByText(/No usage data for this account/);
  expect(view.queryByText(/% left/)).toBeNull();
});
