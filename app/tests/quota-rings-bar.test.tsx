import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HeaderQuotaRings } from "@/components/usage/quota-rings";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const account = (id: string, provider: string, vendor: string, at: string) => ({
  id,
  provider,
  vendor,
  label: `${vendor} ${id}`,
  kind: "subscription",
  priority: 0,
  status: "ok",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: null,
  createdAt: at,
});

async function draw(
  accounts: ReturnType<typeof account>[],
  active: { id?: string | null; provider?: string | null } = {},
  failing = false,
) {
  const previous = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (url: RequestInfo | URL) => {
      const path = String(url);
      if (failing) return new Response("boom", { status: 500 });
      if (path.endsWith("/api/me/model-accounts"))
        return Response.json({ accounts });
      if (path.includes("/quota"))
        return Response.json({
          quota: {
            provider: "openai-codex",
            fetchedAt: null,
            windows: [
              { key: "session", usedPercent: 30, resetAt: null },
              { key: "week", usedPercent: 60, resetAt: null },
            ],
          },
        });
      return Response.json({});
    },
    { preconnect: previous.preconnect },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "u",
    email: "u@example.test",
    role: "member",
    onboarding: null,
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
    workspaceMode: "solo",
  });
  const root = createRootRoute({
    component: () => (
      <TooltipProvider>
        <HeaderQuotaRings
          activeAccountId={active.id ?? null}
          activeProvider={active.provider ?? null}
        />
      </TooltipProvider>
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  } as never) as never;
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, restore: () => (globalThis.fetch = previous) };
}

const three = [
  account("a", "openai-codex", "openai", "2026-01-01"),
  account("b", "claude-code", "anthropic", "2026-01-02"),
  account("c", "opencode-go", "opencode", "2026-01-03"),
];

test("one ring per connected provider; the one the model runs on is first and lit, the others quiet", async () => {
  const { view, restore } = await draw(three, { id: "b" });
  try {
    await waitFor(() =>
      expect(view.getAllByTestId("quota-ring")).toHaveLength(3),
    );
    const rings = view.getAllByTestId("quota-ring");
    expect(rings.map((ring) => ring.getAttribute("data-emphasis"))).toEqual([
      "active",
      "quiet",
      "quiet",
    ]);
    // Compact (a 32px button), and a click goes to the usage screen.
    expect(rings[0]?.className).toContain("size-8");
    expect(rings[0]?.getAttribute("href")).toBe("/settings/usage");
    // It leaves the header on a phone.
    expect(view.getByTestId("quota-rings-bar").className).toContain(
      "max-sm:hidden",
    );
  } finally {
    restore();
  }
});

test("the provider names the lit ring when its account is not among them", async () => {
  const { view, restore } = await draw(three, {
    id: "zzz",
    provider: "anthropic",
  });
  try {
    await waitFor(() =>
      expect(view.getAllByTestId("quota-ring")).toHaveLength(3),
    );
    expect(
      view.getAllByTestId("quota-ring")[0]?.getAttribute("aria-label"),
    ).toContain("anthropic");
  } finally {
    restore();
  }
});

test("one provider draws one ring, with no highlight to make", async () => {
  const { view, restore } = await draw([three[0] as (typeof three)[number]]);
  try {
    await waitFor(() =>
      expect(view.getAllByTestId("quota-ring")).toHaveLength(1),
    );
    expect(
      view.getByTestId("quota-ring").getAttribute("data-emphasis"),
    ).toBeNull();
  } finally {
    restore();
  }
});

test("no AI connected: no ring and no empty space", async () => {
  const { view, restore } = await draw([]);
  try {
    await waitFor(() => expect(globalThis.fetch).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(view.queryByTestId("quota-rings-bar")).toBeNull();
    expect(view.container.textContent).toBe("");
  } finally {
    restore();
  }
});

test("a failing reading draws nothing and does not throw", async () => {
  const { view, restore } = await draw([], {}, true);
  try {
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(view.queryByTestId("quota-rings-bar")).toBeNull();
  } finally {
    restore();
  }
});
