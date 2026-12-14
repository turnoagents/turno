import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import i18n from "@/i18n";
import {
  capabilitiesForApp,
  useConnectWithAgents,
} from "@/lib/connections/use-connect-with-agents";
import { settleReactWork } from "./settle-react-work";

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register());
afterEach(async () => {
  cleanup();
  global.fetch = originalFetch;
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function wrapperFor(client?: QueryClient) {
  const queryClient =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

test("capabilitiesForApp resolves server tools, catalogue lists, and fallback notice", async () => {
  const fromServer = capabilitiesForApp({
    server: {
      tools: [
        {
          ref: "notion/search",
          serverId: "notion",
          name: "search",
          description: "Search pages",
          inputSchema: {},
          effect: "read",
          destructive: false,
          grantedTo: [],
        },
        {
          ref: "notion/create-page",
          serverId: "notion",
          name: "create-page",
          description: "Create a page",
          inputSchema: {},
          effect: "write",
          destructive: false,
          grantedTo: [],
        },
      ],
    },
    catalogue: {
      readTools: ["old-read"],
      writeTools: ["old-write"],
    },
  });
  expect(fromServer.source).toBe("server");
  expect(fromServer.hasCapabilities).toBe(true);
  expect(fromServer.reads.map((item) => item.name)).toEqual(["search"]);
  expect(fromServer.writes.map((item) => item.name)).toEqual(["create-page"]);
  expect(fromServer.fallbackNotice).toBeNull();

  const destructiveRead = capabilitiesForApp({
    server: {
      tools: [
        {
          ref: "notion/purge",
          serverId: "notion",
          name: "purge",
          description: "Purge records",
          inputSchema: {},
          effect: "read",
          destructive: true,
          grantedTo: [],
        },
      ],
    },
  });
  expect(destructiveRead.reads).toEqual([]);
  expect(destructiveRead.writes.map((item) => item.name)).toEqual(["purge"]);
  expect(destructiveRead.readOnly).toBe(false);

  const fromCatalogue = capabilitiesForApp({
    catalogue: {
      readTools: ["search", "fetch"],
      writeTools: ["create-page"],
    },
  });
  expect(fromCatalogue.source).toBe("catalogue");
  expect(fromCatalogue.hasCapabilities).toBe(true);
  expect(fromCatalogue.reads.map((item) => item.name)).toEqual([
    "search",
    "fetch",
  ]);
  expect(fromCatalogue.writes.map((item) => item.name)).toEqual([
    "create-page",
  ]);
  expect(fromCatalogue.fallbackNotice).toBeNull();

  await i18n.changeLanguage("pt-BR");
  const fallback = capabilitiesForApp({});
  expect(fallback.source).toBe("none");
  expect(fallback.hasCapabilities).toBe(false);
  expect(fallback.reads).toEqual([]);
  expect(fallback.writes).toEqual([]);
  expect(fallback.fallbackNotice).toContain("tela de entrada");
});

test("useConnectWithAgents transitions choosing -> waiting -> reopen -> done via polling", async () => {
  const opened: string[] = [];
  const connectBodies: unknown[] = [];
  let connectedNow = false;

  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/plugins/servers/notion/connect")) {
      connectBodies.push(init?.body ? JSON.parse(String(init.body)) : null);
      return Response.json({
        authorizationUrl: "https://example.test/authorize?state=abc",
      });
    }
    if (url === "/api/plugins/connections") {
      return Response.json({
        redirectUri: "https://example.test/api/plugins/oauth/callback",
        connections: connectedNow
          ? [
              {
                serverId: "notion",
                connectedAt: "2026-12-11T10:00:00Z",
                scope: "read",
                holder: "person",
              },
            ]
          : [
              {
                serverId: "notion",
                connectedAt: "2026-12-11T09:00:00Z",
                scope: "read",
                holder: "deployment",
              },
            ],
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const { result } = renderHook(
    () =>
      useConnectWithAgents({
        serverKey: "notion",
        catalogue: {
          key: "notion",
          readTools: ["search"],
          writeTools: ["create-page"],
        },
        pollIntervalMs: 20,
        openWindow: (url) => opened.push(url),
      }),
    { wrapper: wrapperFor() },
  );

  expect(result.current.state).toBe("choosing");
  expect(result.current.canChooseAgents).toBe(true);
  expect(result.current.capabilities.source).toBe("catalogue");

  await act(async () => {
    await result.current.start(["bot-1", "bot-1", "  "]);
  });

  expect(result.current.state).toBe("waiting");
  expect(connectBodies).toEqual([{ agentIds: ["bot-1"] }]);
  expect(opened).toEqual(["https://example.test/authorize?state=abc"]);

  act(() => {
    result.current.reopen();
  });
  expect(opened).toEqual([
    "https://example.test/authorize?state=abc",
    "https://example.test/authorize?state=abc",
  ]);

  await new Promise((r) => setTimeout(r, 45));
  expect(result.current.state).toBe("waiting");

  connectedNow = true;
  await waitFor(() => expect(result.current.state).toBe("done"));
});

test("useConnectWithAgents cancel returns to choosing and error captures failures", async () => {
  const opened: string[] = [];
  let failNext = false;

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/plugins/servers/notion/connect")) {
      if (failNext) {
        return Response.json(
          { error: "Cannot grant that agent." },
          { status: 403 },
        );
      }
      return Response.json({
        authorizationUrl: "https://example.test/authorize?state=xyz",
      });
    }
    if (url === "/api/plugins/connections") {
      return Response.json({ redirectUri: null, connections: [] });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const { result } = renderHook(
    () =>
      useConnectWithAgents({
        serverKey: "notion",
        pollIntervalMs: 50,
        openWindow: (url) => opened.push(url),
      }),
    { wrapper: wrapperFor() },
  );

  await act(async () => {
    await result.current.start("all");
  });
  expect(result.current.state).toBe("waiting");

  act(() => {
    result.current.cancel();
  });
  expect(result.current.state).toBe("choosing");
  expect(result.current.authorizationUrl).toBeNull();
  expect(result.current.error).toBeNull();

  failNext = true;
  await act(async () => {
    await result.current.start(["bot-forbidden"]);
  });
  expect(result.current.state).toBe("error");
  expect(result.current.error).toBe("Cannot grant that agent.");
});

test("useConnectWithAgents refuses shared apps without calling the server", async () => {
  await i18n.changeLanguage("pt-BR");
  let calls = 0;
  global.fetch = (async () => {
    calls += 1;
    return Response.json({});
  }) as unknown as typeof fetch;

  const { result } = renderHook(
    () =>
      useConnectWithAgents({
        serverKey: "notion",
        server: {
          id: "notion",
          tools: [],
          accountMode: "shared",
        },
      }),
    { wrapper: wrapperFor() },
  );

  expect(result.current.canChooseAgents).toBe(false);

  await act(async () => {
    await result.current.start(["bot-1"]);
  });

  expect(calls).toBe(0);
  expect(result.current.state).toBe("error");
  expect(result.current.error).toContain("Apps compartilhados");
});
