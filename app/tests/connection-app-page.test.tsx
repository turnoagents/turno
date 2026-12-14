import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import i18n from "@/i18n";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import {
  type CatalogueItem,
  type PluginServer,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { Route as ConnectionRoute } from "@/routes/_authed/_app/connections.$key";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const sheets: CatalogueItem = {
  key: "google-sheets",
  title: "Google Sheets",
  vendor: "Google",
  developer: "Google",
  summary: "Read your spreadsheets.",
  description:
    "Reads spreadsheets in your Google account, including values and formulas, without changing them.",
  version: "1.0.0",
  websiteUrl: "https://workspace.google.com/products/sheets/",
  privacyUrl: "https://policies.google.com/privacy",
  termsUrl: "https://policies.google.com/terms",
  clientSetupUrl: "https://support.google.com/cloud/answer/6158849?hl=pt-BR",
  examplePrompts: [
    "Summarize the numbers in my budget spreadsheet.",
    "Find last month's sales tab and compare it to the previous month.",
    "List the rows in the launch tracker that are still missing an owner.",
  ],
  docsUrl:
    "https://developers.google.com/workspace/guides/configure-mcp-servers",
  auth: "user-oauth",
  perInstance: false,
  oneStep: false,
  category: "Documents and knowledge",
};

const server = {
  id: "google-sheets",
  title: "Google Sheets",
  vendor: "Google",
  url: "https://sheetsmcp.googleapis.com/mcp/v1",
  summary: "",
  docsUrl: "",
  provenance: "first-party",
  hasCredential: false,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "me",
  dynamicClient: false,
  authScheme: "oauth",
  tools: [
    {
      serverId: "google-sheets",
      name: "get_values",
      description: "Read values from a range.",
      inputSchema: {},
      ref: "google-sheets/get_values",
      effect: "read",
      destructive: false,
      grantedTo: ["agent-1"],
    },
  ],
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
} as unknown as PluginServer;

const page: PluginsPage = {
  catalogue: [sheets],
  servers: [server],
  skills: [],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: false,
  authorizesPerAction: false,
};

const githubSheet: CatalogueItem = {
  ...sheets,
  key: "github-mcp",
  title: "GitHub",
  vendor: "GitHub",
  developer: "GitHub",
  summary: "Work with your repositories.",
  clientSetupUrl: undefined,
  docsUrl:
    "https://github.com/github/github-mcp-server/blob/main/docs/host-integration.md",
};
const githubServer = {
  ...server,
  id: "github-mcp",
  title: "GitHub",
  vendor: "GitHub",
  url: "https://api.githubcopilot.com/mcp/",
};

const githubPage: PluginsPage = {
  ...page,
  catalogue: [githubSheet],
  servers: [githubServer],
};

function draw(
  role: "admin" | "user",
  edition: "team" | "personal" = "team",
  options: {
    page?: PluginsPage;
    redirectUri?: string | null;
    key?: string;
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "user-1",
    email: "person@turno.local",
    role,
    onboarding: { step: 0, completedAt: "2026-01-01T00:00:00Z" },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition,
  });
  client.setQueryData(pluginKeys.page(), options.page ?? page);
  client.setQueryData(pluginKeys.connections(), {
    connections: [],
    redirectUri: options.redirectUri ?? null,
  });
  client.setQueryData(identityKeys.links(), []);
  client.setQueryData(identityKeys.providers(), {
    slack: false,
    github: false,
  });
  client.setQueryData(agentKeys.list(false), [
    { id: "agent-1", name: "Assistente", hidden: false },
  ]);
  client.setQueryData(agentKeys.list(true), []);

  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const route = (
    ConnectionRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/$key",
    path: "/connections/$key",
    getParentRoute: () => app,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([app.addChildren([route as never])]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/connections/${options.key ?? "google-sheets"}`],
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("an administrator sees the client step, the examples and the vendor facts", async () => {
  const view = draw("admin");
  expect(
    await view.findByRole("heading", { name: "Google Sheets" }),
  ).toBeTruthy();
  const configure = view.getByRole("button", { name: "Configure" });
  fireEvent.click(configure);
  expect(await view.findByLabelText("App ID")).toBeTruthy();
  expect(view.getByLabelText("App secret")).toBeTruthy();
  expect(view.getByText("1. Create the app")).toBeTruthy();
  expect(view.getByText("2. Paste the keys")).toBeTruthy();
  expect(view.getByRole("button", { name: "Test and connect" })).toBeTruthy();
  expect(
    view
      .getByRole("link", { name: "Open Google's instructions" })
      .getAttribute("href"),
  ).toBe("https://support.google.com/cloud/answer/6158849?hl=pt-BR");
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  expect(view.queryByRole("link", { name: "Link copied" })).toBeNull();
  expect(view.getByRole("button", { name: "Copy link" })).toBeTruthy();
  expect(view.getByText("Documents and knowledge")).toBeTruthy();
  expect(view.getByText("1.0.0")).toBeTruthy();
  expect(view.getByText("Developer")).toBeTruthy();
  expect(view.getByText("Privacy policy")).toBeTruthy();
  expect(view.getByText("Terms of service")).toBeTruthy();

  const examples = view.getAllByRole("link", {
    name: /Summarize the numbers|Find last month|List the rows/,
  });
  expect(examples).toHaveLength(3);
  for (const example of examples) {
    // The words, and the app they are about: the box draws the app as a chip from this key.
    expect(example.getAttribute("href")).toContain("ask=");
    expect(example.getAttribute("href")).toContain(
      `connection=${encodeURIComponent("google-sheets")}`,
    );
  }
});

test("a server added by its address opens its own page, not App not found (#559)", async () => {
  const deepwiki = {
    ...server,
    id: "qa-sentinel-29-11-deepwiki",
    title: "QA Sentinel DeepWiki",
    vendor: "DeepWiki",
    url: "https://mcp.deepwiki.com/mcp",
    summary: "",
    provenance: "custom",
    tools: [
      {
        ...server.tools[0],
        serverId: "qa-sentinel-29-11-deepwiki",
        name: "ask_wiki_question",
        ref: "qa-sentinel-29-11-deepwiki/ask_wiki_question",
      },
    ],
  } as unknown as PluginServer;
  const view = draw("admin", "team", {
    page: { ...page, catalogue: [], servers: [deepwiki] },
    key: deepwiki.id,
  });
  expect(
    await view.findByRole("heading", { name: "QA Sentinel DeepWiki" }),
  ).toBeTruthy();
  expect(view.queryByText("App not found")).toBeNull();
  expect(view.getByText(/mcp\.deepwiki\.com/)).toBeTruthy();
});

test("a member is told to ask an administrator, not offered the client form", async () => {
  const view = draw("user");
  expect(
    await view.findByRole("heading", { name: "Google Sheets" }),
  ).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Ask the administrator" }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Configure" })).toBeNull();
});

test("GitHub's dialog pre-fills the return address and keeps two steps", async () => {
  const callback = "https://turno.exemplo.com/api/plugins/oauth/callback";
  const view = draw("admin", "team", {
    page: githubPage,
    redirectUri: callback,
    key: "github-mcp",
  });
  expect(await view.findByRole("heading", { name: "GitHub" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Configure" }));
  expect(await view.findByText("1. Create the app")).toBeTruthy();
  expect(view.getByText(callback)).toBeTruthy();
  const link = view.getByRole("link", { name: /Open GitHub's app page/ });
  const href = new URL(link.getAttribute("href") ?? "");
  expect(href.searchParams.get("oauth_application[callback_url]")).toBe(
    callback,
  );
  expect(view.getByRole("button", { name: "Test and connect" })).toBeTruthy();
});

test("a member reads 'Peça ao administrador' in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = draw("user", "team", {
    page: githubPage,
    redirectUri: "https://turno.exemplo.com/api/plugins/oauth/callback",
    key: "github-mcp",
  });
  expect(
    await view.findByRole("button", { name: "Peça ao administrador" }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Configurar" })).toBeNull();
  await i18n.changeLanguage("en");
});

test("the personal edition draws the same page and the management section", async () => {
  const view = draw("admin", "personal");
  expect(
    await view.findByRole("heading", { name: "Google Sheets" }),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Copy link" })).toBeTruthy();
  expect(view.getByRole("heading", { name: "Tools and agents" })).toBeTruthy();
  expect(view.getByText("Agents with access")).toBeTruthy();
  expect(
    view.getByText("This agent can use every tool this app offers."),
  ).toBeTruthy();
});
