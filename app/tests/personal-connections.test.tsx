import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import {
  type CatalogueItem,
  type PluginServer,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { Route as ConnectionRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function entry(
  key: string,
  title: string,
  auth: CatalogueItem["auth"],
  oneStep: boolean,
): CatalogueItem {
  return {
    key,
    title,
    vendor: title,
    summary: `${title} for your agents.`,
    docsUrl: "",
    auth,
    perInstance: false,
    oneStep,
  };
}

/** Notion registers its own OAuth client; Google Drive needs one typed in. */
const CATALOGUE = [
  entry("notion", "Notion", "user-oauth", true),
  entry("google-drive", "Google Drive", "user-oauth", false),
  entry("exa", "Exa Search", "none", true),
  entry(
    "exa-authenticated",
    "Exa Search (API key)",
    "deployment-bearer",
    false,
  ),
  entry("routines", "Routines", "builtin", true),
];

/** A server row as the plugin list returns it. Notion registers its own client; Drive needs one. */
function server(key: string): PluginServer {
  return {
    id: key,
    title: CATALOGUE.find((item) => item.key === key)?.title ?? key,
    vendor: key,
    url: `https://${key}.example/mcp`,
    summary: "",
    docsUrl: "",
    provenance: "first-party",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: "me",
    dynamicClient: key === "notion",
    authScheme: null,
    tools: [],
    withdrawn: [],
    accountMode: null,
    sharedVendorConnected: false,
    ownerGrants: "any",
    ownerGrantsChosen: null,
  } as unknown as PluginServer;
}

let servers: PluginServer[] = [];
let connected: string[] = [];
let composio = false;
const writes: string[] = [];

function page(): PluginsPage {
  return {
    catalogue: CATALOGUE,
    servers,
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: composio,
    authorizesPerAction: false,
  } as unknown as PluginsPage;
}

const originalFetch = global.fetch;
beforeEach(() => {
  servers = [server("notion")];
  connected = [];
  composio = false;
  writes.length = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      if (init?.method && init.method !== "GET") {
        writes.push(`${init.method} ${path}`);
        if (path === "/api/plugins/servers") {
          const { key } = JSON.parse(String(init.body)) as { key: string };
          servers = [...servers, server(key)];
        }
        if (path.endsWith("/connect"))
          return Response.json({ connected: true });
        return Response.json({ ok: true });
      }
      if (path === "/api/plugins") return Response.json(page());
      if (path === "/api/plugins/connections")
        return Response.json({
          connections: connected.map((serverId) => ({
            serverId,
            status: "connected",
          })),
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw(edition: "team" | "personal", at = "/connections") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  });
  client.setQueryData(pluginKeys.page(), page());
  client.setQueryData(pluginKeys.connections(), { connections: [] });
  client.setQueryData(identityKeys.links(), []);
  client.setQueryData(identityKeys.providers(), {
    slack: false,
    github: false,
  });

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
  const list = (
    ConnectionsRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/",
    path: "/connections/",
    getParentRoute: () => app,
  });
  const one = (
    ConnectionRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/$key",
    path: "/connections/$key",
    getParentRoute: () => app,
  });
  const history = createMemoryHistory({ initialEntries: [at] });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([app.addChildren([list as never, one as never])]),
    ]),
    history,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, history, user: userEvent.setup({ document }) };
}

const tile = (view: ReturnType<typeof draw>["view"], key: string) =>
  view.getByTestId(`account-${key}`);

describe("Connections in the personal edition", () => {
  test("is one searchable list of every app that connects in one press, with no apps-versus-accounts split", async () => {
    const { view } = draw("personal");
    await view.findByTestId("account-notion");
    for (const key of ["notion", "exa"]) expect(tile(view, key)).toBeTruthy();
    expect(
      view.getByRole("textbox", { name: "Search connections" }),
    ).toBeTruthy();
    expect(view.queryByText("Your apps")).toBeNull();
    expect(view.queryByText("Add an app")).toBeNull();
    expect(within(tile(view, "notion")).getByText("Connect")).toBeTruthy();
    expect(within(tile(view, "exa")).getByText("Add")).toBeTruthy();
  });

  test("links to saved logins and keys, which live under Settings", async () => {
    const { view } = draw("personal");
    await view.findByTestId("account-notion");
    expect(
      view.getByRole("link", { name: /Saved logins/ }).getAttribute("href"),
    ).toBe("/settings/passwords");
    // The keys are the second tab of Passwords and keys (#358).
    expect(view.getByRole("link", { name: /^Keys/ }).getAttribute("href")).toBe(
      "/settings/credentials?tab=chaves",
    );
  });

  test("apps that need something typed first wait behind one button, or a search", async () => {
    const { view, user } = draw("personal");
    await view.findByTestId("account-notion");
    expect(view.queryByTestId("account-google-drive")).toBeNull();
    // The keyed way into Exa waits too, so the visible Exa card offers only its free press.
    expect(
      within(tile(view, "exa")).queryByRole("button", { name: "Use key" }),
    ).toBeNull();
    await user.click(
      view.getByRole("button", { name: "Show 2 apps that need setup" }),
    );
    expect(tile(view, "google-drive")).toBeTruthy();
    /*
     * THE PAIR IS ONE CARD, and revealing the other way in adds a press to it rather than a second
     * card for the same vendor.
     */
    expect(
      within(tile(view, "exa")).getByRole("button", { name: "Use key" }),
    ).toBeTruthy();
    expect(view.queryByTestId("account-exa-authenticated")).toBeNull();
  });

  test("searching finds an app that needs setup", async () => {
    const { view, user } = draw("personal");
    await user.type(
      await view.findByRole("textbox", { name: "Search connections" }),
      "drive",
    );
    expect(await view.findByTestId("account-google-drive")).toBeTruthy();
  });

  test("searching whatsapp says where it is instead of that nothing matches", async () => {
    /*
     * WhatsApp is a number a person brings for their own agent, not an app to connect here, and it
     * lives in Connections › Messages. Searching for it answered "No app matches" to somebody
     * looking exactly where such a thing should be (#69, the Mac pass).
     */
    const { view, user } = draw("personal");
    await user.type(
      await view.findByRole("textbox", { name: "Search connections" }),
      "whatsapp",
    );
    expect(
      await view.findByText(
        "WhatsApp and Telegram are a number you bring, not an app to connect here.",
      ),
    ).toBeTruthy();
    expect(view.queryByText(/No app matches/)).toBeNull();
    /*
     * The way there is a link to the Messages tab. It is read from the element the label sits in:
     * this test's router has no /connections route, so the Link draws its own anchor and the
     * accessible role is not what a real router would give it.
     */
    const way = view.getByText("Open Messages");
    expect(way.closest("a")?.getAttribute("href")).toBe(
      "/connections?tab=messages",
    );
  });

  /*
   * Figma Conexões 5: Connect first asks which agents may use the account (all, by default), and
   * nothing is written until the person continues on the app.
   */
  test("Connect on an app with a client asks which agents may use it, then goes to your account", async () => {
    const { view, user } = draw("personal");
    const row = await view.findByTestId("account-notion");
    await user.click(within(row).getByRole("button", { name: "Connect" }));
    const dialog = await view.findByTestId("connect-with-agents");
    expect(writes).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: /Continue on Notion/ }),
    );
    await waitFor(() =>
      expect(
        writes.some((w) =>
          w.startsWith("POST /api/plugins/servers/notion/connect"),
        ),
      ).toBe(true),
    );
  });

  test("an app that needs a client set up opens its page, where the client is typed and it is added", async () => {
    const { view, user, history } = draw("personal");
    await user.click(
      await view.findByRole("button", { name: /apps that need setup/ }),
    );
    const row = await view.findByTestId("account-google-drive");
    await user.click(within(row).getByRole("link", { name: "Google Drive" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/connections/google-drive"),
    );
    expect(writes).toEqual([]);
  });

  test("Add on an app with no account turns it on and is done", async () => {
    const { view, user } = draw("personal");
    const row = await view.findByTestId("account-exa");
    await user.click(within(row).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(writes).toEqual(["POST /api/plugins/servers"]));
    await waitFor(() =>
      expect(within(tile(view, "exa")).getByText("On")).toBeTruthy(),
    );
  });

  test("Use key opens the app's page, where its key is typed", async () => {
    const { view, user, history } = draw("personal");
    await user.click(
      await view.findByRole("button", { name: /apps that need setup/ }),
    );
    const row = await view.findByTestId("account-exa");
    await user.click(within(row).getByRole("button", { name: "Use key" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/connections/exa-authenticated"),
    );
    /*
     * The press adds the app and then opens its page, which is what the row's own button always
     * did: a page opened cold would draw an app that is not on yet, with no token field.
     */
    expect(writes).toEqual(["POST /api/plugins/servers"]);
  });

  test("a connected app opens in the column, and its full page is one press away (Figma 200:332277)", async () => {
    connected = ["notion"];
    const { view, user, history } = draw("personal");
    await waitFor(() =>
      expect(within(tile(view, "notion")).getByText("Connected")).toBeTruthy(),
    );
    expect(
      within(tile(view, "notion")).queryByRole("button", { name: "Manage" }),
    ).toBeNull();
    // The whole row opens the app beside the list; the label beside it is the state, not a button.
    await user.click(
      within(tile(view, "notion")).getByRole("button", { name: "Notion" }),
    );
    await waitFor(() =>
      expect(view.getAllByTestId("app-column").length).toBeGreaterThan(0),
    );
    await user.click(view.getAllByLabelText("More")[0] as HTMLElement);
    await user.click(
      (await view.findAllByText("Open the full page"))[0] as HTMLElement,
    );
    await waitFor(() =>
      expect(history.location.pathname).toBe("/connections/notion"),
    );
  });
});

test("with a broker set up, the last tile browses its directory of more apps", async () => {
  composio = true;
  const { view } = draw("personal");
  const browse = await view.findByTestId("account-browse");
  expect(within(browse).getByText("Browse apps")).toBeTruthy();
  expect(browse.textContent).not.toMatch(/composio/i);
  expect(browse.getAttribute("href")).toBe("/connections/browse/composio");
});

describe("an app under Connections in the personal edition", () => {
  test("Routines is every agent's, with no switch, and leads to the Routines page", async () => {
    servers = [server("notion"), server("routines")];
    const { view } = draw("personal", "/connections/routines");
    expect(
      await view.findByText(
        "Routines are work your agents do on a schedule. Every agent can set one up for you.",
      ),
    ).toBeTruthy();
    expect(
      (await view.findByRole("link", { name: /Your routines/ })).getAttribute(
        "href",
      ),
    ).toBe("/routines");
    expect(view.queryByRole("switch")).toBeNull();
    expect(view.queryByText("Turned on")).toBeNull();
  });

  test("is one page: connection, information and the tools the agent can use", async () => {
    const { view } = draw("personal", "/connections/notion");
    expect(
      await view.findByRole("heading", { name: "Connection" }),
    ).toBeTruthy();
    expect(view.getByRole("heading", { name: "Information" })).toBeTruthy();
    expect(
      view.getByRole("heading", { name: "Tools and agents" }),
    ).toBeTruthy();
  });
});

test("the team edition's Connections lists the whole catalogue, not only what an admin turned on", async () => {
  const { view } = draw("team");
  expect(await view.findByTestId("account-notion")).toBeTruthy();
  expect(view.queryByText("Sign-ins and keys")).toBeNull();
  /*
   * An app nobody added is not somebody's account yet, so it is drawn from the catalogue with
   * Connect — not as an account row. Before this, only the apps a `FREE` array listed were here,
   * and every connector added to the server afterwards was invisible on this page.
   */
  expect(view.queryByTestId("account-google-drive")).toBeNull();
  expect(view.getByTestId("catalog-google-drive")).toBeTruthy();
  expect(view.queryByTestId("account-exa")).toBeNull();
  expect(view.getByTestId("catalog-exa")).toBeTruthy();
});

test("the team edition's app under Connections is still only your account", async () => {
  const { view } = draw("team", "/connections/notion");
  await view.findAllByText("Notion");
  expect(view.queryByText("Turned on")).toBeNull();
});

test("an app's uploaded logo is drawn at the size of the marks beside it, not at the 24 px default (#293)", async () => {
  composio = true;
  servers = [
    server("notion"),
    {
      ...server("acme-intranet"),
      title: "Acme Intranet",
      provenance: "composio",
      authScheme: "OAUTH2",
      accountMode: "personal",
      logo: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
    } as unknown as PluginServer,
  ];
  const { view } = draw("team");
  const row = await view.findByTestId("account-acme-intranet");
  const logo = row.querySelector("img");
  expect(logo).toBeTruthy();
  // `VendorMark`'s box (size-5, 20 px): the old direct `PluginLogo` left it at its own `size-6`.
  expect(logo?.getAttribute("class")).toContain("size-5");
  expect(logo?.getAttribute("class")).not.toContain("size-6");
  // The tile is white in both themes, so an initial drawn on it takes dark text, not the page's.
  expect(row.querySelector(".bg-white")?.getAttribute("class")).toContain(
    "text-zinc-900",
  );
});
