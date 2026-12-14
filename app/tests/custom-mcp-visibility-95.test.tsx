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
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { AddServerColumn } from "@/components/connections/add-server-page";
import { PluginPage } from "@/components/manage/plugin-page";
import type { PluginServer } from "@/lib/plugins/queries";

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

function makeCustomServer(overrides: Partial<PluginServer> = {}): PluginServer {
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

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe("custom MCP server UI (#3258)", () => {
  test("AddServerColumn defaults to Just me for admins and offers Everyone", async () => {
    const posted: unknown[] = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/me")) {
          return Response.json({
            user: { id: "user-1", email: "admin@example.com", role: "admin" },
          });
        }
        if (url.includes("/api/capabilities")) {
          return Response.json({ edition: "team" });
        }
        if (
          url.includes("/api/plugins/servers/by-url") &&
          init?.method === "POST"
        ) {
          posted.push(JSON.parse(String(init.body)));
          return Response.json({
            server: makeCustomServer(),
            signIn: false,
          });
        }
        return Response.json({});
      },
    ) as unknown as typeof fetch;

    const view = renderWithClient(<AddServerColumn onClose={() => {}} />);

    await waitFor(() => {
      expect(view.getByText("Who can use")).toBeTruthy();
    });
    expect(view.getByText("Just me")).toBeTruthy();
    expect(view.getByText("Everyone")).toBeTruthy();

    const user = userEvent.setup({ document });
    await user.type(view.getByLabelText("Name"), "My Server");
    await user.type(
      view.getByLabelText("Server address"),
      "https://mcp.example.com/mcp",
    );
    fireEvent.submit(view.getByTestId("add-server-column"));

    await waitFor(() => {
      expect(posted.length).toBe(1);
    });
    expect((posted[0] as { visibility?: string }).visibility).toBe("private");
  });

  test("AddServerColumn hides Everyone for non-admin members and shows just-you hint", async () => {
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/me")) {
        return Response.json({
          user: { id: "user-2", email: "member@example.com", role: "user" },
        });
      }
      if (url.includes("/api/capabilities")) {
        return Response.json({ edition: "team" });
      }
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = renderWithClient(<AddServerColumn onClose={() => {}} />);

    await waitFor(() => {
      expect(view.getByTestId("add-server-just-you")).toBeTruthy();
    });
    expect(view.queryByText("Everyone")).toBeNull();
  });

  test("PluginPage for a custom server has no switch, shows Audience + Delete button and confirms who loses access", async () => {
    const server = makeCustomServer({ visibility: "public" });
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

    const view = renderWithClient(
      <PluginPage embedded pluginKey="custom-figma" />,
    );

    await waitFor(() => {
      expect(view.getByTestId("added-server-audience")).toBeTruthy();
      expect(view.getByTestId("added-server-delete")).toBeTruthy();
    });

    // No enable/disable switch for custom servers
    expect(
      view.queryByRole("switch", { name: /Enable Custom Figma/i }),
    ).toBeNull();

    // Clicking Delete opens confirmation dialog naming who loses access
    fireEvent.click(view.getByRole("button", { name: "Delete server" }));
    await waitFor(() => {
      expect(view.getByTestId("added-server-delete-who")).toBeTruthy();
    });
    expect(view.getByTestId("added-server-delete-who").textContent).toContain(
      "Everyone in this deployment loses access",
    );
  });
});
