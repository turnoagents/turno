import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QuotaRing, QuotaRings } from "@/components/usage/quota-rings";
import i18n from "@/i18n";
import type { ModelAccount } from "@/lib/accounts/catalogue";
import { accountKeys } from "@/lib/accounts/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { usageKeys } from "@/lib/usage/queries";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const account = (id: string, identifier: string | null): ModelAccount => ({
  id,
  provider: "openai-codex",
  vendor: "openai",
  label: "GPT",
  kind: "subscription",
  priority: 0,
  status: "ok",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: identifier,
  createdAt: "2026-11-16T12:00:00.000Z",
});

function setup(
  personal: ModelAccount[],
  company: ModelAccount[],
  variant: "rail" | "drawer" = "rail",
) {
  const requests: string[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      return Response.json({
        quota: {
          provider: "openai-codex",
          fetchedAt: null,
          windows: [{ key: "session", usedPercent: 10, resetAt: null }],
        },
      });
    },
    { preconnect: previous.preconnect },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "ceo",
    email: "ceo@turno.local",
    role: "admin",
    onboarding: null,
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
    workspaceMode: "company",
  });
  client.setQueryData(accountKeys.list("me"), {
    accounts: personal,
    strategies: {},
  });
  client.setQueryData(accountKeys.list("company"), {
    accounts: company,
    strategies: {},
  });
  client.setQueryData(usageKeys.mine(undefined), {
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
    planQuota: [],
  });
  const view = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <QuotaRings variant={variant} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const restore = () => {
    cleanup();
    globalThis.fetch = previous;
    client.clear();
  };
  return { ...view, client, requests, restore };
}

const quotaReads = (requests: string[]) =>
  requests.filter((url) => url.endsWith("/quota"));
const rings = (container: HTMLElement) =>
  container.querySelectorAll("svg[width='36']").length;

test("the same account in both scopes draws one ring and reads one quota, from the person's row", async () => {
  const view = setup(
    [account("person-gpt", "CEO@turno.local")],
    [account("company-gpt", "ceo@turno.local")],
  );
  try {
    await waitFor(() => expect(rings(view.container)).toBe(1));
    await waitFor(() => expect(quotaReads(view.requests)).toHaveLength(1));
    expect(quotaReads(view.requests)[0]).toContain(
      "/api/me/model-accounts/person-gpt/quota",
    );
  } finally {
    view.restore();
  }
});

test("different accounts of one provider stay two rings and two readings", async () => {
  const view = setup(
    [account("person-gpt", "one@example.test")],
    [account("company-gpt", "two@example.test")],
  );
  try {
    await waitFor(() => expect(rings(view.container)).toBe(2));
    await waitFor(() => expect(quotaReads(view.requests)).toHaveLength(2));
  } finally {
    view.restore();
  }
});

test("two accounts of one provider are numbered and named in the drawer", async () => {
  const view = setup(
    [account("person-gpt", "one@example.test")],
    [account("company-gpt", "two@example.test")],
    "drawer",
  );
  try {
    await waitFor(() => expect(rings(view.container)).toBe(2));
    const badges = [
      ...view.container.querySelectorAll('[data-testid="quota-ring-badge"]'),
    ].map((badge) => badge.textContent);
    expect(badges).toEqual(["1", "2"]);
    // The icons are the same, so the drawer names the accounts and their identifiers.
    expect(view.container.textContent).toContain("one@example.test");
    expect(view.container.textContent).toContain("two@example.test");
  } finally {
    view.restore();
  }
});

test("one account of a provider has no number", async () => {
  const view = setup([account("person-gpt", "one@example.test")], []);
  try {
    await waitFor(() => expect(rings(view.container)).toBe(1));
    expect(
      view.container.querySelector('[data-testid="quota-ring-badge"]'),
    ).toBeNull();
  } finally {
    view.restore();
  }
});

test("without an identifier nothing is merged", async () => {
  const view = setup(
    [account("person-key", null)],
    [account("company-key", null)],
  );
  try {
    await waitFor(() => expect(rings(view.container)).toBe(2));
  } finally {
    view.restore();
  }
});

test("the hint says the account serves the person and the company", () => {
  const markup = renderToStaticMarkup(
    <TooltipProvider>
      <QuotaRing
        account={account("person-gpt", "ceo@turno.local")}
        alsoCompany
      />
    </TooltipProvider>,
  );
  expect(markup).toContain(i18n.t("You and the company"));

  const alone = renderToStaticMarkup(
    <TooltipProvider>
      <QuotaRing account={account("person-gpt", "ceo@turno.local")} />
    </TooltipProvider>,
  );
  expect(alone).not.toContain(i18n.t("You and the company"));
});
