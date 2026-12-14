import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { PluginPage } from "@/components/manage/plugin-page";
import type { PluginServer } from "@/lib/plugins/queries";

/**
 * Sentinel 95, item 3 (#3258): a confirmação de Excluir de um servidor "Só eu" precisa dizer que só
 * o dono perde o acesso. A entrega já cobre o caso "Todos"; este é o outro ramo da mesma frase.
 */

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

mock.module("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: { children?: ReactNode }) => (
    <a {...props}>{children}</a>
  ),
  useNavigate: () => async () => {},
  useRouterState: () => "/connections",
}));

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

function privateServer(overrides: Partial<PluginServer> = {}): PluginServer {
  return {
    id: "custom-figma",
    title: "Custom Figma",
    logo: null,
    vendor: "mcp.figma.com",
    url: "https://mcp.figma.com/mcp",
    summary: "",
    docsUrl: "",
    provenance: "custom",
    visibility: "private",
    ownerUserId: "user-1",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    skippedTools: [],
    addedBy: "admin@example.com",
    dynamicClient: false,
    signIn: false,
    authScheme: null,
    accountMode: null,
    entraScope: null,
    sharedVendorConnected: false,
    sharedOnly: false,
    ownerGrants: "admin",
    ownerGrantsChosen: null,
    tools: [],
    withdrawn: [],
    ...overrides,
  };
}

describe("Sentinel 95: quem perde acesso ao excluir (#3258)", () => {
  test("o 'Só eu' diz 'Only you lose access' e não 'Everyone'", async () => {
    const server = privateServer();
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/me")) {
        return Response.json({
          user: { id: "user-1", email: "admin@example.com", role: "admin" },
        });
      }
      if (url.includes("/api/capabilities")) {
        return Response.json({ edition: "team" });
      }
      if (url.includes("/api/plugins/connections")) {
        return Response.json({ connections: [] });
      }
      if (url.includes("/api/plugins")) {
        return Response.json({
          catalogue: [],
          servers: [server],
          skills: [],
          composioConfigured: false,
          provider: "composio",
          redirectUri: null,
        });
      }
      if (url.includes("/api/agents")) {
        return Response.json({ agents: [] });
      }
      return Response.json({});
    }) as unknown as typeof fetch;

    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <PluginPage embedded pluginKey="custom-figma" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(view.getByTestId("added-server-delete")).toBeTruthy();
    });

    fireEvent.click(view.getByRole("button", { name: "Delete server" }));
    await waitFor(() => {
      expect(view.getByTestId("added-server-delete-who")).toBeTruthy();
    });
    const copy = view.getByTestId("added-server-delete-who").textContent ?? "";
    expect(copy).toContain("Only you lose access");
    expect(copy).not.toContain("Everyone in this deployment loses access");
  });
});
