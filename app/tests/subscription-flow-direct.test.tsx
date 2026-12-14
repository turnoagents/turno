import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { SubscriptionFlow } from "@/components/accounts/subscription-flow";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = globalThis.fetch;
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  await i18n.changeLanguage("en");
});

/**
 * CEO, 14/11: connecting a plan is only authorizing it. Choosing "Sign in with the plan" starts the
 * provider's sign-in at once: no risk note, no checkbox, no Continue.
 */
test("choosing the plan starts the provider's sign-in at once, with no risk step", async () => {
  const posted: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && url.includes("/subscriptions")) {
      posted.push(url);
      return new Response(
        JSON.stringify({
          login: {
            id: "login-1",
            status: "pending",
            url: "https://auth.openai.com/codex/device",
            code: "ABCD-EFGH",
          },
        }),
        { status: 202, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const view = render(
    <QueryClientProvider client={queryClient}>
      <SubscriptionFlow
        defaultName="Conta 1"
        onAdded={() => undefined}
        onBack={() => undefined}
        provider={
          {
            vendor: "openai",
            label: "ChatGPT / OpenAI",
            keyProvider: "openai-api",
            subscriptionProvider: "openai-codex",
            keyUrl: "https://platform.openai.com/api-keys",
            perPersonKey: true,
            acceptsSubscription: true,
            available: true,
          } as never
        }
        scope="me"
      />
    </QueryClientProvider>,
  );

  await waitFor(() => expect(posted).toHaveLength(1));
  const text = view.container.textContent ?? "";
  expect(text).not.toContain("Attention.");
  expect(text).not.toContain("provider's terms");
  expect(text).not.toContain("I understand the risk");
  expect(view.container.querySelector('[role="checkbox"]')).toBeNull();
});
