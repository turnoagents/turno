import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QuotaRings } from "@/components/usage/quota-rings";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(() => GlobalRegistrator.unregister());

test.each(["solo", "company"] as const)(
  "%s requests only eligible account scopes",
  async (mode) => {
    const requests: string[] = [];
    const previous = globalThis.fetch;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(authKeys.currentUser(), {
      id: "a",
      email: "a@example.test",
      role: "admin",
      onboarding: null,
    });
    client.setQueryData(deploymentKeys.capabilities(), {
      edition: "team",
      workspaceMode: mode,
    });
    globalThis.fetch = Object.assign(
      async (url: RequestInfo | URL) => {
        requests.push(String(url));
        return Response.json({ accounts: [], strategies: {}, agents: [] });
      },
      { preconnect: previous.preconnect },
    );
    try {
      render(
        <QueryClientProvider client={client}>
          <QuotaRings />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(requests).toContain("/api/me/model-accounts"));
      if (mode === "company")
        await waitFor(() =>
          expect(requests).toContain("/api/admin/model-accounts"),
        );
      else expect(requests).not.toContain("/api/admin/model-accounts");
    } finally {
      cleanup();
      globalThis.fetch = previous;
      client.clear();
    }
  },
);
