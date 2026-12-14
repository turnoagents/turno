import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { SubscriptionFlow } from "@/components/accounts/subscription-flow";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #269 — the device code says it was copied, then goes back to the offer.
 *
 * The waiting phase is reached from the real start response; the clipboard is the browser's only
 * seam here. The failure case must name the code so the person knows what to select by hand.
 */

let originalClipboard: PropertyDescriptor | undefined;
beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  await i18n.changeLanguage("en");
});
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  if (originalClipboard) {
    Object.defineProperty(navigator, "clipboard", originalClipboard);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
let copied: string[] = [];

function serving() {
  copied = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && url.includes("/subscriptions")) {
      return Response.json(
        {
          login: {
            id: "login-1",
            status: "pending",
            url: "https://auth.openai.com/codex/device",
            code: "N5Q4-5ISKG",
          },
        },
        { status: 202 },
      );
    }
    return Response.json(
      {
        login: {
          id: "login-1",
          status: "pending",
          url: "https://auth.openai.com/codex/device",
          code: "N5Q4-5ISKG",
        },
      },
      { status: 200 },
    );
  }) as typeof fetch;
}

function draw() {
  return render(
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
}

test("clicking Copy code says Copied and then comes back", async () => {
  serving();
  const view = draw();
  await view.findByText("N5Q4-5ISKG");
  fireEvent.click(view.getByRole("button", { name: "Copy code" }));

  await waitFor(() =>
    expect(view.getByRole("button", { name: "Copied" })).toBeTruthy(),
  );
  expect(copied).toEqual(["N5Q4-5ISKG"]);

  await waitFor(
    () => expect(view.getByRole("button", { name: "Copy code" })).toBeTruthy(),
    { timeout: 3_000 },
  );
});

test("a refused clipboard names the code instead of claiming success", async () => {
  serving();
  navigator.clipboard.writeText = async () => {
    throw new Error("denied");
  };
  const view = draw();
  await view.findByText("N5Q4-5ISKG");
  fireEvent.click(view.getByRole("button", { name: "Copy code" }));

  expect(
    await view.findByRole("button", {
      name: "Couldn't copy. Select the code instead.",
    }),
  ).toBeTruthy();
});
