import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { Tour } from "@/components/first-run/tour/tour";
import i18n from "@/i18n";
import { useConnectWithAgents } from "@/lib/connections/use-connect-with-agents";
import { settleReactWork } from "./settle-react-work";

const originalFetch = global.fetch;
let originalWindowOpen: typeof window.open;

beforeAll(() => {
  GlobalRegistrator.register();
  originalWindowOpen = window.open;
});
afterEach(async () => {
  cleanup();
  global.fetch = originalFetch;
  window.open = originalWindowOpen;
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

test("8a. onboarding Apps step connects Gmail in one click and displays Connected as email", async () => {
  let connected = false;
  const openedUrls: string[] = [];
  window.open = ((url?: string | URL) => {
    openedUrls.push(String(url));
    return { closed: false } as unknown as Window;
  }) as typeof window.open;

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/plugins") {
      return Response.json({
        servers: [
          {
            id: "gmail-mcp",
            title: "Gmail",
            url: "https://gmail.example",
            accountMode: "personal",
            hasCredential: true,
            dynamicClient: false,
            tools: [],
          },
        ],
        catalogue: [
          {
            key: "gmail-mcp",
            title: "Gmail",
            oneStep: true,
            readOnly: true,
            readTools: ["search_messages"],
            writeTools: [],
          },
        ],
        skills: [],
      });
    }
    if (url === "/api/plugins/connections") {
      return Response.json({
        redirectUri: "https://openbot.example/api/plugins/oauth/callback",
        connections: connected
          ? [
              {
                serverId: "gmail-mcp",
                connectedAt: "2026-12-12T10:00:00Z",
                scope: "https://www.googleapis.com/auth/gmail.readonly",
                holder: "person",
                accountEmail: "person@example.test",
              },
            ]
          : [],
      });
    }
    if (url === "/api/identity/providers") {
      return Response.json({ githubDevice: true });
    }
    if (url === "/api/identity/accounts") {
      return Response.json({ accounts: [] });
    }
    if (url === "/api/agents") {
      return Response.json({ agents: [] });
    }
    if (url.startsWith("/api/plugins/servers/gmail-mcp/connect")) {
      return Response.json({
        authorizationUrl: "https://example.test/authorize?state=one-click",
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const client = makeClient();
  render(
    <QueryClientProvider client={client}>
      <Tour onDone={() => {}} onStep={() => {}} step="apps" />
    </QueryClientProvider>,
  );

  const body = within(document.body);
  await waitFor(() => {
    expect(
      body.getAllByRole("button", { name: /Connect Gmail/i }).length,
    ).toBeGreaterThan(0);
  });

  fireEvent.click(body.getAllByRole("button", { name: /Connect Gmail/i })[0]);

  const dialogConnect = await waitFor(() =>
    body.getByRole("button", { name: /Continue on Gmail/i }),
  );
  fireEvent.click(dialogConnect);

  await waitFor(() => {
    expect(openedUrls.length).toBe(1);
    expect(openedUrls[0]).toContain("example.test/authorize");
  });

  connected = true;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });

  await waitFor(() => {
    expect(body.getByText(/Connected as person@example\.test/i)).toBeTruthy();
  });
});

test("8b. closing the popup reverts to initial state within 2s without a red error", async () => {
  const fakePopup = { closed: false };
  let closedCallbackCount = 0;

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/plugins/servers/gmail-mcp/connect")) {
      return Response.json({
        authorizationUrl: "https://example.test/authorize?state=cancel-test",
      });
    }
    if (url === "/api/plugins/connections") {
      return Response.json({
        redirectUri: "https://openbot.example/api/plugins/oauth/callback",
        connections: [],
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const client = makeClient();
  const { result } = renderHook(
    () =>
      useConnectWithAgents({
        serverKey: "gmail-mcp",
        pollIntervalMs: 5_000,
        windowClosePollMs: 50,
        openWindow: () => fakePopup,
        onWindowClosed: () => {
          closedCallbackCount += 1;
        },
      }),
    { wrapper: wrapperFor(client) },
  );

  await act(async () => {
    await result.current.start([]);
  });
  expect(result.current.state).toBe("waiting");
  expect(result.current.error).toBeNull();

  const startedAt = Date.now();
  fakePopup.closed = true;

  await waitFor(
    () => {
      expect(result.current.state).toBe("choosing");
    },
    { timeout: 2_000 },
  );

  expect(Date.now() - startedAt).toBeLessThanOrEqual(2_000);
  expect(result.current.error).toBeNull();
  expect(closedCallbackCount).toBe(1);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
