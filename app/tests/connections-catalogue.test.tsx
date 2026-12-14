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
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "@/i18n";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import {
  type CatalogueItem,
  connectionsQueryOptions,
  type PluginConnections,
  type PluginServer,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";

/**
 * R8's Connections list: the free catalogue stays visible even when no account is connected, with
 * one honest state per app, and the paid brokers are named without a button that fails.
 */

beforeAll(async () => {
  // The assertions are written in English; the product's default locale is pt-BR.
  await i18n.changeLanguage("en");
  GlobalRegistrator.register();
});
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

const entry = (
  key: string,
  title: string,
  auth: CatalogueItem["auth"],
): CatalogueItem => ({
  key,
  title,
  vendor: title,
  summary: `${title} for your agents.`,
  docsUrl: "",
  auth,
  perInstance: false,
  oneStep: true,
});

const CATALOGUE = [
  entry("linear", "Linear", "user-oauth"),
  { ...entry("gmail-mcp", "Gmail", "user-oauth"), oneStep: false },
  entry("parallel", "Parallel Search", "none"),
  entry("exa", "Exa Search", "none"),
  entry("firecrawl", "Firecrawl", "none"),
  entry("google-drive", "Google Drive", "user-oauth"),
  entry("notion", "Notion", "user-oauth"),
  entry("github-mcp", "GitHub", "user-oauth"),
  {
    ...entry("attio-mcp", "Attio", "user-oauth"),
    category: "Sales and CRM",
    untested: true,
    /*
     * `selfEnable`: the server says this person may have the app added by pressing Connect (#382).
     * Attio is a standing stand-in for the case the E2E found on Notion and Linear — the vendor
     * registers its own client, so the list must offer Connect and the request is the wrong press.
     */
    selfEnable: true,
  },
  entry("routines", "Routines", "builtin"),
  entry("exa-authenticated", "Exa Search (API key)", "deployment-bearer"),
  entry(
    "parallel-authenticated",
    "Parallel Search (API key)",
    "deployment-bearer",
  ),
  entry("firecrawl-authenticated", "Firecrawl (API key)", "deployment-bearer"),
];

test("an app waiting for an OAuth client says Configure", async () => {
  const view = draw("admin");
  const linear = await view.findByTestId("catalog-linear");
  expect(within(linear).getByRole("button", { name: "Connect" })).toBeTruthy();
  const gmail = view.getByTestId("catalog-gmail-mcp");
  /*
   * The one word for an app whose client nobody pasted in, and the press that finishes it: the
   * runner adds the app and opens the page that owns the client dialog. The navigation itself is
   * the e2e's (`connections.test.ts`, both editions), because this harness has no runner.
   */
  expect(within(gmail).getByRole("button", { name: "Configure" })).toBeTruthy();
});

test("every new connector still reaches the catalogue with an action", async () => {
  const view = draw("admin");
  const gmail = await view.findByTestId("catalog-gmail-mcp");
  const linear = view.getByTestId("catalog-linear");
  /*
   * The marks themselves are inlined by Vite's `import.meta.glob` at build time, which Bun's test
   * runner leaves empty, so a rendering assertion here would prove nothing. What the test can pin
   * is that no connector was dropped from the list by the neutral-tile special case that used to
   * hide nine of them: each still draws its row and an action.
   */
  expect(within(gmail).getByRole("button", { name: "Configure" })).toBeTruthy();
  expect(within(linear).getByRole("button", { name: "Connect" })).toBeTruthy();
});

test("the GitHub app configured replaces the GitHub MCP card", async () => {
  const view = draw("admin", false, [], [], true);
  await view.findByTestId("account-github");
  expect(view.queryByTestId("catalog-github-mcp")).toBeNull();
});

test("without the GitHub app, the GitHub MCP card is the one to configure", async () => {
  const view = draw("admin");
  await view.findByTestId("catalog-github-mcp");
});

const server = (id: string): PluginServer =>
  ({
    id,
    title: id,
    vendor: id,
    url: `https://${id}.example/mcp`,
    summary: "",
    docsUrl: "",
    provenance: "first-party",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: "me",
    dynamicClient: false,
    authScheme: null,
    tools: [],
    withdrawn: [],
    accountMode: null,
    sharedVendorConnected: false,
    ownerGrants: "any",
    ownerGrantsChosen: null,
  }) as unknown as PluginServer;

const PAGE: PluginsPage = {
  catalogue: CATALOGUE,
  servers: [server("notion"), server("routines")],
  skills: [],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: false,
  authorizesPerAction: false,
};

function draw(
  role: "admin" | "user",
  revoked = false,
  requests: unknown[] = [],
  added: string[] = [],
  github = false,
  /** What the address bar shows, so a test can open the page as a trail returns to it (#374). */
  initial = "/connections",
  /** Extra cache the test needs (a connected app, the agents). */
  seed?: (client: QueryClient) => void,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  client.setQueryData(pluginKeys.page(), {
    ...PAGE,
    servers: [...PAGE.servers, ...added.map((id) => server(id))],
  });
  client.setQueryData(["plugins", "app-access", "mine"], requests);
  client.setQueryData(pluginKeys.connections(), {
    connections: revoked
      ? [
          {
            serverId: "notion",
            scope: "",
            connectedAt: "2026-01-01T00:00:00Z",
            revoked: true,
          },
        ]
      : [],
    redirectUri: null,
  });
  client.setQueryData(identityKeys.links(), []);
  client.setQueryData(identityKeys.providers(), {
    slack: false,
    github,
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    email: "me@example.com",
    name: "Me",
    role,
    onboarding: { step: 0, completedAt: null },
  });
  seed?.(client);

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
  const index = (
    ConnectionsRoute as unknown as { update: (options: unknown) => unknown }
  ).update({
    id: "/connections/",
    path: "/connections/",
    getParentRoute: () => app,
  });
  const stub = (path: string) =>
    createRoute({ getParentRoute: () => app, path, component: () => null });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [initial] }),
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([
          index as never,
          stub("/connections/$key"),
          stub("/routines"),
          stub("/admin/plugins"),
          stub("/admin/plugins/$key"),
        ]),
      ]),
    ]),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a member is told to ask the administrator for an app that needs a client", async () => {
  const view = draw("user");
  const gmail = await view.findByTestId("catalog-gmail-mcp");
  /*
   * The list used to say "Connect" and only the page said who could finish it. Same rule, same
   * word, in both places: a member cannot paste the deployment's OAuth client.
   */
  expect(
    within(gmail).getByRole("button", { name: "Ask the administrator" }),
  ).toBeTruthy();
  expect(within(gmail).queryByRole("button", { name: "Connect" })).toBeNull();
});

test("a key app's press, on the pair's card, is the one its own row had", async () => {
  const view = draw("admin");
  /*
   * THE PAIR'S CARD, which carries both ways into Exa. The keyed way is drawn by the same press the
   * keyed row offered before — here, the admin's setup path — and lands on the admin page that owns
   * the token field. Only its word changes, to say which way in it is.
   */
  const row = await view.findByTestId("catalog-exa");
  expect(within(row).getByRole("button", { name: "Use key" })).toBeTruthy();
});

test("the two ways into a vendor are one card with two presses, each the one its row had", async () => {
  const view = draw("admin");
  const row = await view.findByTestId("catalog-exa");
  /*
   * ONE CARD, TWO PRESSES. The free Exa and Exa-with-a-key used to be two rows; now the card draws
   * both, and neither press is a new one: "Connect" is the free row's own and "Configure" is the key
   * row's own, each calling exactly the route its row called.
   */
  expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
  expect(within(row).getByRole("button", { name: "Use key" })).toBeTruthy();
  // The name is the vendor's once, without the parenthetical that told two cards apart.
  expect(within(row).getByText("Exa Search")).toBeTruthy();
  expect(within(row).queryByText("Exa Search (API key)")).toBeNull();
  // Nothing was drawn twice: no second Exa card, in either spelling.
  expect(view.queryByTestId("catalog-exa-authenticated")).toBeNull();
  expect(view.queryByTestId("account-exa-authenticated")).toBeNull();
  // The other vendors' pairs collapse the same way, and the rest of the catalogue is untouched.
  expect(
    within(view.getByTestId("catalog-firecrawl")).getByRole("button", {
      name: "Use key",
    }),
  ).toBeTruthy();
  expect(view.queryByTestId("catalog-firecrawl-authenticated")).toBeNull();
  expect(
    within(view.getByTestId("catalog-parallel")).getByRole("button", {
      name: "Use key",
    }),
  ).toBeTruthy();
  expect(view.queryByTestId("catalog-parallel-authenticated")).toBeNull();
});

test("searching the keyed spelling draws the pair once, not the keyed half alone", async () => {
  const view = draw("admin");
  const search = await view.findByRole("textbox", {
    name: "Search connections",
  });
  await userEvent.type(search, "API key");
  /*
   * The parenthetical is gone from the card's name, so a search for it must still find the vendor's
   * card — and find it whole, with both presses, rather than as a lone keyed row.
   */
  const row = await view.findByTestId("catalog-exa");
  expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
  expect(within(row).getByRole("button", { name: "Use key" })).toBeTruthy();
});

test("a withdrawn connection offers reconnection instead of claiming it is connected", async () => {
  const view = draw("admin", true);
  const row = await view.findByTestId("account-notion");
  expect(within(row).getByText("Reconnect")).toBeTruthy();
  expect(within(row).queryByText("Manage")).toBeNull();
});

test("the catalogue groups every free app by category", async () => {
  const view = draw("admin");
  await view.findByTestId("catalog-parallel");
  for (const key of ["parallel", "exa", "firecrawl", "google-drive"])
    expect(view.getByTestId(`catalog-${key}`)).toBeTruthy();
  /*
   * An app that is already added is drawn as its own row and not again in the catalogue: the two
   * lists are one screen, and the same app twice with the same Connect was the duplicate this
   * filter exists to stop.
   */
  expect(view.getByTestId("account-notion")).toBeTruthy();
  expect(view.queryByTestId("catalog-notion")).toBeNull();
  expect(view.getByText("Web search and data")).toBeTruthy();
  expect(view.getByText("Add a custom app")).toBeTruthy();
});

test("a connector added later in the catalogue reaches Connections with its own group", async () => {
  const view = draw("admin");
  const row = await view.findByTestId("catalog-attio-mcp");
  /*
   * The row is not in any hand-kept list on this screen. It comes from the same catalogue the
   * Plugins page reads, and its group is the server's, translated, so a new batch of connectors
   * needs no edit here.
   */
  expect(view.getByText("Sales and CRM")).toBeTruthy();
  expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
  expect(within(row).queryByText("Preview")).toBeNull();
  expect(within(row).queryByText("Off")).toBeNull();
});

test("a member is told an admin activates the apps that are not on yet", async () => {
  const view = draw("user");
  await view.findByTestId("catalog-parallel");
  const linear = view.getByTestId("catalog-linear");
  expect(
    [...linear.querySelectorAll("button")].map((b) => b.textContent?.trim()),
    "Linear's row for a member",
  ).toEqual(["Ask the administrator"]);
  expect(view.queryByRole("link", { name: "Ativar aplicativos" })).toBeNull();
});

test("a member sees a pending personal request instead of sending a duplicate", async () => {
  const view = draw("user", false, [
    { appKey: "linear", agentId: null, kind: "enable" },
  ]);
  const row = await view.findByTestId("catalog-linear");
  expect(
    within(row)
      .getByRole("button", { name: "Request sent" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

test("a member connects an app once the administrator has approved it", async () => {
  // Approving an app request enables the server for everyone; the member then connects as themselves.
  const view = draw("user", false, [], ["linear"]);
  const row = await view.findByTestId("account-linear");
  expect(within(row).getByText("Connect")).toBeTruthy();
  expect(view.queryByTestId("catalog-linear")).toBeNull();
});

test("a 404 from the connections route reads as no connections, not a failed page", async () => {
  const original = global.fetch;
  global.fetch = Object.assign(
    async () => new Response(null, { status: 404 }),
    {
      preconnect: original.preconnect,
    },
  );
  try {
    const read = connectionsQueryOptions()
      .queryFn as () => Promise<PluginConnections>;
    expect(await read()).toEqual({ connections: [], redirectUri: null });
  } finally {
    global.fetch = original;
  }
});

test("in pt-BR the Connections catalogue has no English interface", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    const view = draw("admin");
    await view.findByTestId("catalog-parallel");
    expect(view.getByRole("heading", { name: "Conexões" })).toBeTruthy();
    expect(view.getByText("Busca e dados da web")).toBeTruthy();
    expect(view.queryByText("Free to activate")).toBeNull();
    expect(view.queryByText("Activate in Admin")).toBeNull();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("the list opens on the search and the shelf the address carries (#374)", async () => {
  /*
   * THE ADDRESS IS THE LIST'S STATE. It used to live in three `useState` values, so leaving the page
   * for an app and coming back through the trail returned to the whole catalogue: the search, the
   * shelf and the revealed setup apps were gone. This test opens the page as the trail now sends
   * somebody back, and finds it as they left it.
   */
  const view = draw("admin", false, [], [], false, "/connections?q=notion");
  const search = await view.findByRole("textbox", {
    name: "Search connections",
  });
  expect((search as HTMLInputElement).value).toBe("notion");
  // The one app the search names, and no other: the filter is applied from the address.
  expect(await view.findByTestId("account-notion")).toBeTruthy();
  expect(view.queryByTestId("catalog-parallel")).toBeNull();
});

test("a member sees Connect, not Ask the administrator, for an app the server lets them add (#382 N2)", async () => {
  /*
   * THE LIST AND THE APP'S PAGE DISAGREED. The page read `selfEnable` and offered Connect; the list
   * asked `onlyAdminCanTurnOn` and offered "Ask the administrator", which sends a request to somebody
   * who is not needed. Notion and Linear are exactly that: the vendor registers its own client, so the
   * press can add the app and take the person to the provider.
   */
  const view = draw("user");
  /*
   * SEARCHED FOR, as a member would: in the team edition the list draws the apps that are already
   * added, and an app nobody added is reached through the search box.
   */
  await userEvent.type(
    await view.findByRole("textbox", { name: "Search connections" }),
    "Attio",
  );
  const attio = await view.findByTestId("catalog-attio-mcp");
  /*
   * THE DEFECT, NAMED: a member's row offered "Ask the administrator" for an app the server says they
   * may add. Both the word and the absence of the request are asserted.
   */
  expect(
    [...attio.querySelectorAll("button")].map((b) => b.textContent?.trim()),
    "a member's Attio row",
  ).toContain("Connect");
  expect(
    within(attio).queryByRole("button", { name: "Ask the administrator" }),
  ).toBeNull();
});

test("an app nobody can add still asks an administrator (#382 N2)", async () => {
  // The same list, an app with no `selfEnable` (a manual client): the request is the right press.
  const view = draw("user");
  await userEvent.type(
    await view.findByRole("textbox", { name: "Search connections" }),
    "GitHub",
  );
  const github = await view.findByTestId("catalog-github-mcp");
  expect(
    within(github).getByRole("button", { name: "Ask the administrator" }),
  ).toBeTruthy();
});

test("every Connect in the list carries the same plus and the same size (#382 N6)", async () => {
  /*
   * THE DEFECT WAS A CONNECT WITHOUT THE PLUS. Two components draw that press — `CatalogueAction` for
   * the catalogue and `ConnectionAction` for an app already on — and the second was missing the icon,
   * so the admin's Notion row looked different from its neighbours. Asserted on the class both use,
   * so a change in one of them is caught here rather than by a screenshot.
   */
  const view = draw("admin", false, [], ["notion", "google-drive"]);
  for (const testid of ["catalog-notion", "account-notion"]) {
    const row = view.queryByTestId(testid);
    if (!row) continue;
    const connect = [...row.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Connect",
    );
    if (!connect) continue;
    // Every Connect carries the plus, and the shared Button's size.
    expect(
      connect.querySelector("svg"),
      `${testid}: the leading plus`,
    ).not.toBeNull();
    expect(connect.className, testid).toContain("h-8");
  }
  // And the catalogue's own Connect, for comparison: the same size class.
  const live = view.queryByTestId("catalog-attio-mcp");
  if (live) {
    const connect = [...live.querySelectorAll("button")].find((b) =>
      /Connect|Configure/.test(b.textContent?.trim() ?? ""),
    );
    if (connect) expect(connect.className).toContain("h-8");
  }
});

test("a stopped connection is said once above the shelves, with Reconnect (Figma 200:331072)", async () => {
  const view = draw("admin", true);
  const strip = await view.findByTestId("connections-attention");
  expect(strip.textContent).toContain("Notion");
  expect(within(strip).getByRole("button", { name: /Reconnect/ })).toBeTruthy();
});

test("nothing stopped draws no strip", async () => {
  const view = draw("admin");
  await view.findByTestId("catalog-parallel");
  expect(view.queryByTestId("connections-attention")).toBeNull();
});

test("View all opens the category alone, with the way back and the custom app (Figma 201:374281)", async () => {
  const view = draw(
    "admin",
    false,
    [],
    [],
    false,
    "/connections?shelf=Web%20search%20and%20data",
  );
  const category = await view.findByTestId("connections-category");
  expect(within(category).getByText("Web search and data")).toBeTruthy();
  // the other shelves step aside
  expect(view.queryByText("Show less")).toBeNull();
  expect(
    view.getByRole("textbox", { name: "Search this category" }),
  ).toBeTruthy();
  await userEvent.click(within(category).getByText("All categories"));
  expect(
    await view.findByRole("textbox", { name: "Search connections" }),
  ).toBeTruthy();
  expect(view.queryByTestId("connections-category")).toBeNull();
});

test("Add a custom app opens the form in the column, beside the list (Figma 200:334335)", async () => {
  const view = draw("admin");
  await view.findByTestId("catalog-parallel");
  await userEvent.click(
    view.getAllByRole("button", { name: "Add a custom app" })[0] as HTMLElement,
  );
  const column = await view.findByTestId("add-server-column");
  expect(within(column).getByText("How to sign in")).toBeTruthy();
  expect(
    within(column).getByRole("button", { name: "Approve and add" }),
  ).toBeTruthy();
  await userEvent.click(within(column).getByRole("button", { name: "Key" }));
  expect(
    within(column).getByRole("button", { name: "Add server" }),
  ).toBeTruthy();
  expect(within(column).getByLabelText("Key")).toBeTruthy();
});

test("a connected app opens in the column: who uses it as you, its tools and the account (Figma 200:332277)", async () => {
  const calls: { method: string; url: string; body: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(input),
      body: String(init?.body ?? ""),
    });
    return new Response("{}", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const notion = {
      ...server("notion"),
      tools: [
        {
          serverId: "notion",
          name: "search",
          description: "Finds pages",
          inputSchema: {},
          ref: "notion/search",
          effect: "read",
          destructive: false,
          grantedTo: ["a1"],
        },
        {
          serverId: "notion",
          name: "create_page",
          description: "Creates a page",
          inputSchema: {},
          ref: "notion/create_page",
          effect: "write",
          destructive: false,
          grantedTo: [],
        },
      ],
    } as unknown as PluginServer;
    const view = draw(
      "admin",
      false,
      [],
      [],
      false,
      "/connections",
      (client) => {
        client.setQueryData(pluginKeys.page(), {
          ...PAGE,
          servers: [notion, server("routines")],
        });
        client.setQueryData(pluginKeys.connections(), {
          connections: [
            {
              serverId: "notion",
              scope: "",
              connectedAt: "2026-11-12T00:00:00Z",
            },
          ],
          redirectUri: null,
        });
        client.setQueryData(agentKeys.list(false), [
          { id: "a1", name: "Atlas", title: "CTO", avatarSeed: "a1" },
          { id: "a2", name: "Vega", title: "Sales", avatarSeed: "a2" },
        ]);
      },
    );
    const row = await view.findByTestId("account-notion");
    await userEvent.click(within(row).getByRole("button", { name: "Notion" }));
    const column = (
      await view.findAllByTestId("app-column", undefined, {
        timeout: 2000,
      })
    )[0] as HTMLElement;
    expect(within(column).getByText(/Connected since/)).toBeTruthy();
    expect(within(column).getByText("Who can use it as you")).toBeTruthy();
    const atlas = within(column).getByRole("switch", {
      name: "Atlas can use Notion",
    });
    const vega = within(column).getByRole("switch", {
      name: "Vega can use Notion",
    });
    expect(atlas.getAttribute("aria-checked")).toBe("true");
    expect(vega.getAttribute("aria-checked")).toBe("false");
    expect(
      within(column).getByRole("button", { name: "Disconnect Notion" }),
    ).toBeTruthy();

    // On grants the reads only; the write stays for the full page.
    await userEvent.click(vega);
    const grants = calls.filter((call) =>
      call.url.includes("/api/plugins/grants"),
    );
    expect(grants).toHaveLength(1);
    expect(grants[0]?.method).toBe("POST");
    expect(grants[0]?.body).toContain("notion/search");
    expect(grants[0]?.body).toContain("a2");

    await userEvent.click(within(column).getByRole("tab", { name: /Tools/ }));
    expect(within(column).getByText("create_page")).toBeTruthy();
    expect(within(column).getByText("Changes")).toBeTruthy();
  } finally {
    globalThis.fetch = realFetch;
  }
});

/*
 * A server added by its address was never handed to the list, so it could be added and then not
 * found again. It opens in the column, where "Just me" and Delete ask before they change anything.
 */
test("a server added by its address is listed, and its column asks before it changes", async () => {
  const crm = {
    ...server("team-crm"),
    title: "Team CRM",
    provenance: "custom",
    visibility: "public",
  } as PluginServer;
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    if (method !== "GET") calls.push(`${method} ${url}`);
    return Response.json({});
  }) as typeof fetch;
  try {
    const view = draw("admin", false, [], [], false, "/connections", (client) =>
      client.setQueryData(pluginKeys.page(), { ...PAGE, servers: [crm] }),
    );
    const user = userEvent.setup({ document });
    const row = await view.findByTestId("account-team-crm");
    await user.click(within(row).getAllByRole("button")[0] as HTMLElement);
    const audience = await view.findByTestId("added-server-audience");
    await user.click(within(audience).getByRole("button", { name: "Just me" }));
    await view.findByText("Make Team CRM just for you?");
    expect(calls).toEqual([]);
    await user.click(view.getByRole("button", { name: "Cancel" }));
    await user.click(view.getByRole("button", { name: "Delete server" }));
    await view.findByText("Delete Team CRM for everyone?");
    expect(calls).toEqual([]);
    await user.click(view.getByRole("button", { name: "Delete for everyone" }));
    expect(
      calls.some((call) => /^DELETE .*\/servers\/team-crm$/.test(call)),
    ).toBe(true);
  } finally {
    globalThis.fetch = original;
  }
});
