import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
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
import { cleanup, render } from "@testing-library/react";
import { BrokerDirectory } from "@/components/plugins/broker-directory";
import i18n from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { ComposioApp, PluginServer } from "@/lib/plugins/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * #292 — Browse apps in Portuguese: every word through the catalogue, plural by count, and the
 * app's own sentence translated when the catalogue has it.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function app(slug: string, name: string, description: string): ComposioApp {
  return {
    slug,
    name,
    description,
    logo: null,
    categories: [],
    actionCount: 12,
    classifiedCount: null,
    permissionCount: null,
    scopedActionCount: null,
    connection: { kind: "consent" },
    enabled: true,
  };
}

function server(id: string, title: string, summary: string): PluginServer {
  return {
    id,
    title,
    vendor: "composio",
    url: `composio://${title.toLowerCase()}`,
    summary,
    docsUrl: "",
    provenance: "composio",
    hasCredential: true,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: "me",
    dynamicClient: false,
    authScheme: "OAUTH2",
    tools: [],
    withdrawn: [],
    accountMode: "personal",
    ownerGrants: "any",
    ownerGrantsChosen: null,
  } as unknown as PluginServer;
}

let apps: ComposioApp[] = [];
let servers: PluginServer[] = [];
beforeEach(() => {
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const path = String(input).split("?")[0] ?? "";
      if (path === "/api/plugins/composio/apps") return Response.json({ apps });
      if (path === "/api/plugins")
        return Response.json({
          catalogue: [
            {
              key: "gmail-mcp",
              title: "Gmail",
              summary: "Read your email.",
              docsUrl: "",
              auth: "user-oauth",
              perInstance: false,
            },
            {
              key: "google-calendar",
              title: "Google Calendar",
              summary: "Read your calendar.",
              docsUrl: "",
              auth: "user-oauth",
              perInstance: false,
            },
          ],
          servers,
          skills: [],
          botsMayCallBack: true,
          redirectUri: null,
          composioConfigured: true,
          provider: "composio",
        });
      if (path === "/api/plugins/connections")
        return Response.json({ connections: [], redirectUri: null });
      if (path === "/api/plugins/giveable") return Response.json({ apps: [] });
      return Response.json({ tools: [], skills: [] });
    },
    { preconnect: originalFetch.preconnect },
  );
});

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const root = createRootRoute({ component: Outlet });
  const browse = createRoute({
    path: "/browse",
    getParentRoute: () => root,
    component: () => <BrokerDirectory provider="composio" />,
  });
  const page = createRoute({
    path: "/connections/$key",
    getParentRoute: () => root,
    validateSearch: (search: Record<string, unknown>) => search,
    component: () => <p>app page</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([browse, page]),
    history: createMemoryHistory({ initialEntries: ["/browse"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("one app: the page speaks Portuguese and the count is singular", async () => {
  await i18n.changeLanguage("pt-BR");
  apps = [app("gmail", "Gmail", "Read and send email from Gmail.")];
  servers = [server("composio-gmail", "Gmail", "Read your email.")];
  const view = draw();

  expect(
    (await view.findAllByText("Explorar aplicativos")).length,
  ).toBeGreaterThan(0);
  expect(view.getByText("Aplicativos")).toBeTruthy();
  expect(
    await view.findByText(/1 aplicativo\. Busque por nome para restringir\./),
  ).toBeTruthy();
  expect(await view.findByText("Leia seus e-mails.")).toBeTruthy();
  expect(view.queryByText(/Read and send email from Gmail/)).toBeNull();
});

test("two apps: the count follows the catalogue's plural", async () => {
  await i18n.changeLanguage("pt-BR");
  apps = [
    app("gmail", "Gmail", "Read and send email from Gmail."),
    app("googlecalendar", "Google Calendar", "Read and create events."),
  ];
  servers = [
    server("composio-gmail", "Gmail", "Read your email."),
    server("composio-googlecalendar", "Google Calendar", "Read your calendar."),
  ];
  const view = draw();

  expect(
    await view.findByText(/2 aplicativos\. Busque por nome para restringir\./),
  ).toBeTruthy();
  expect(await view.findByText("Consulte sua agenda.")).toBeTruthy();
  expect(view.queryByText(/Read and create events/)).toBeNull();
});
