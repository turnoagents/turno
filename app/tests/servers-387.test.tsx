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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ServersMenu } from "@/components/frame/servers-menu";
import { AddServerTab } from "@/components/servers/add-server-tab";
import { ServersPage } from "@/components/servers/servers-page";
import i18n from "@/i18n";
import { agentKeys } from "@/lib/agents/queries";
import { serverKeys, serversQueryOptions } from "@/lib/desktop/servers";
import { accountServerKeys } from "@/lib/servers/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * #387, the two pieces the person sees: the Servers menu in the workspace bar, and the Prices screen
 * its Add server opens. The desktop bridge is stood in for, as the shell's own `servers` command is
 * what answers; a browser gets no menu at all, which is asserted too.
 *
 * The prices are the reference's of 21/11: US$ 29 and US$ 49 monthly, 20% off for three months, and
 * the team plan's fifth person free, tenth from the sixth on.
 */

let REAL_TAURI: unknown;

/** What the desktop would answer: two servers, the first one current, both signed in. */
const SERVERS = [
  { address: null, current: false, signedIn: true },
  { address: "https://app.turnoagents.com", current: true, signedIn: true },
  { address: "https://time.acme.com", current: false, signedIn: false },
];

function installBridge(overrides: Record<string, unknown> = {}) {
  const calls: { command: string; args?: unknown }[] = [];
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (command: string, args?: unknown) => {
      const name = String(command).replace("plugin:openbot-desktop|", "");
      calls.push({ command: name, args });
      if (name in overrides) return overrides[name];
      if (name === "servers") return SERVERS;
      return null;
    },
  };
  return calls;
}

function client() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
}

const queryClient = client();

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  REAL_TAURI = (window as { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
    REAL_TAURI;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The menu inside the router its links need, which is all it asks of the page around it. */
function renderMenu() {
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <QueryClientProvider client={queryClient}>
        <ServersMenu />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

test("the menu lists this computer and every server, with the current one marked", async () => {
  installBridge();
  const view = renderMenu();
  const trigger = await view.findByTestId("ws-servers");
  await userEvent.click(trigger);
  const menu = await view.findByTestId("ws-servers-menu");

  expect(within(menu).getByText("This computer")).toBeTruthy();
  // The address without its scheme, which is what a row shows.
  expect(within(menu).getByText("app.turnoagents.com")).toBeTruthy();
  expect(within(menu).getByText("time.acme.com")).toBeTruthy();
  expect(within(menu).getByTestId("ws-add-server")).toBeTruthy();
  expect(within(menu).getByText("Server settings")).toBeTruthy();
});

test("choosing a server switches there from the menu, without the setup screen", async () => {
  const calls = installBridge();
  const view = renderMenu();
  await userEvent.click(await view.findByTestId("ws-servers"));
  const menu = await view.findByTestId("ws-servers-menu");
  await userEvent.click(within(menu).getByText("time.acme.com"));

  await waitFor(() => {
    const chosen = calls.find((call) => call.command === "choose_server");
    expect(chosen?.args).toEqual({ address: "https://time.acme.com" });
  });
  // The setup's own way of changing where Turno runs is not in this path at all.
  expect(calls.some((call) => call.command === "change_connection")).toBe(
    false,
  );
});

test("choosing this computer asks for it with no address", async () => {
  const calls = installBridge();
  const view = renderMenu();
  await userEvent.click(await view.findByTestId("ws-servers"));
  const menu = await view.findByTestId("ws-servers-menu");
  await userEvent.click(within(menu).getByTestId("ws-server-this-mac"));

  await waitFor(() => {
    const chosen = calls.find((call) => call.command === "choose_server");
    expect(chosen?.args).toEqual({ address: null });
  });
});

/*
 * The web half: with no desktop bridge the menu is the account's. The page's own host comes first
 * and is marked; the account's servers follow, a dot saying which is online. There is no "Este Mac"
 * there, because nothing runs on the visitor's computer.
 */
test("in a browser the menu marks this server first and lists the account's", async () => {
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = undefined;
  queryClient.setQueryData(accountServerKeys.all, [
    {
      id: "srv_1",
      name: "VPS da Ana",
      address: "https://time.acme.com",
      kind: "other",
      version: "1.0.3",
      lastSeenAt: "2026-11-21T18:02:11.000Z",
      createdAt: "2026-11-21T18:02:11.000Z",
      online: true,
    },
    {
      id: "srv_2",
      name: "Outro",
      address: "https://quiet.example.com",
      kind: "other",
      version: null,
      lastSeenAt: null,
      createdAt: "2026-11-21T18:02:11.000Z",
      online: false,
    },
  ]);
  const view = renderMenu();
  await userEvent.click(await view.findByTestId("ws-servers"));
  const menu = await view.findByTestId("ws-servers-menu");

  // The page's own server, marked, named without its scheme.
  const here = within(menu).getByTestId("ws-server-here-name");
  expect(here.textContent).toBe("localhost");
  /*
   * It says where you ARE, not that something is unavailable: no action on press, and still the
   * text's own colour rather than a disabled row's half opacity (#387).
   */
  const row = within(menu).getByTestId("ws-server-here");
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(row.className).toContain("text-foreground");
  // Not the menu's `disabled` prop: that is what dropped the row to half opacity. The base class
  // keeps its `data-disabled` variant, which only applies when the attribute is set.
  expect(row.hasAttribute("data-disabled")).toBe(false);
  // The account's two, and never "Este Mac".
  expect(within(menu).getAllByTestId("ws-server-row").length).toBe(2);
  expect(within(menu).getByText("time.acme.com")).toBeTruthy();
  expect(within(menu).queryByText("This computer")).toBeNull();
  // The two actions stay.
  expect(within(menu).getByTestId("ws-add-server")).toBeTruthy();
});

test("in a browser an empty list is just this server and the two actions", async () => {
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = undefined;
  // A deployment without the account's servers route: the query answers nothing, and the menu says
  // nothing about it.
  queryClient.setQueryData(accountServerKeys.all, []);
  const view = renderMenu();
  await userEvent.click(await view.findByTestId("ws-servers"));
  const menu = await view.findByTestId("ws-servers-menu");
  expect(within(menu).getByTestId("ws-server-here")).toBeTruthy();
  expect(within(menu).queryAllByTestId("ws-server-row").length).toBe(0);
  expect(within(menu).getByTestId("ws-add-server")).toBeTruthy();
  expect(within(menu).getByText("Server settings")).toBeTruthy();
});

/** The Prices screen, with the two queries it reads answered from the cache. */
function renderPrices() {
  queryClient.setQueryData(serverKeys.all, SERVERS);
  // The screen draws the person's own agents; nobody in this test has any, so it falls back to the
  // reference's four, which is the case an install that has not made an agent yet is in.
  queryClient.setQueryData(agentKeys.list(false), []);
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <QueryClientProvider client={queryClient}>
        <ServersPage />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

test("the prices screen offers this computer free, and the cloud with the beta's 20%", async () => {
  await i18n.changeLanguage("en");
  installBridge();
  const view = renderPrices();
  expect(await view.findByText("Where will your agents work?")).toBeTruthy();
  // This computer is free; the two clouds show the monthly price struck through.
  expect(view.getByText("Free")).toBeTruthy();
  expect(view.getAllByText("US$ 29").length).toBeGreaterThan(0);
  // The separator is the page's: a point in English, a comma in Portuguese.
  expect(view.getAllByText("US$ 23.20").length).toBeGreaterThan(0);
  expect(view.getByText("Beta discount (20%)")).toBeTruthy();
  expect(view.getByText("For 3 months. Then US$ 29 per month.")).toBeTruthy();
});

test("choosing this computer makes the summary free and the button keep it", async () => {
  await i18n.changeLanguage("en");
  installBridge();
  const view = renderPrices();
  const rows = await view.findAllByRole("radio");
  await userEvent.click(rows[0] as HTMLElement);

  expect(await view.findByText("Keep using my computer")).toBeTruthy();
  expect(view.getByText("No card. Change your mind anytime.")).toBeTruthy();
  // No terms on a free place: the button works at once.
  expect(view.queryByText("I accept the")).toBeNull();
});

test("the team plan adds US$ 10 for each person from the sixth on", async () => {
  await i18n.changeLanguage("en");
  installBridge();
  const view = renderPrices();
  const rows = await view.findAllByRole("radio");
  // The third row is the team plan; choosing it shows the people count.
  await userEvent.click(rows[2] as HTMLElement);
  await view.findByText("5 people");

  const more = view.getByRole("button", { name: "One more person" });
  await userEvent.click(more);
  await userEvent.click(more);
  // Seven people, laid out as the reference does it: the plan's own price, the extra people as
  // their own line, and the discount over both. 49 + 2 × 10 = 69, and 20% off is 55.20.
  expect(await view.findByText("7 people")).toBeTruthy();
  expect(view.getByText("Cloud Team, up to 5 people")).toBeTruthy();
  expect(view.getByText("US$ 49")).toBeTruthy();
  expect(view.getByText("2 extra people")).toBeTruthy();
  expect(view.getByText("US$ 20")).toBeTruthy();
  // The struck price in the row is the whole of it, which is what the discount is applied to.
  expect(view.getAllByText("US$ 69").length).toBe(1);
  expect(view.getAllByText("US$ 55.20").length).toBeGreaterThan(0);
});

test("the servers read is cached for the whole app opening (#604)", () => {
  // The menu is drawn on every page. A short stale time made each page ask the shell again, and
  // on a signed build that read is the Keychain. The query now lives as long as the webview.
  const options = serversQueryOptions();
  expect(options.staleTime).toBe(Number.POSITIVE_INFINITY);
  expect(options.gcTime).toBe(Number.POSITIVE_INFINITY);
  expect(options.refetchOnMount).toBe(false);
  expect(options.refetchOnWindowFocus).toBe(false);
});

/*
 * CEO, 13/12: "ao clicar em adicionar servidor, está abrindo essa tela e não uma aba de fato para
 * adicionar um servidor". The menu's Add server opens the add itself; the prices stay one click on.
 */
test("Add server in the menu opens the add tab, not the prices", async () => {
  await i18n.changeLanguage("en");
  installBridge();
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <QueryClientProvider client={queryClient}>
        <ServersMenu />
      </QueryClientProvider>
    ),
  });
  const add = createRoute({
    getParentRoute: () => root,
    path: "/servers/add",
    component: () => <p>add tab</p>,
  });
  const prices = createRoute({
    getParentRoute: () => root,
    path: "/servers",
    component: () => <p>prices</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([index, add, prices]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(<RouterProvider router={router} />);
  await userEvent.click(await view.findByTestId("ws-servers"));
  const menu = await view.findByTestId("ws-servers-menu");
  await userEvent.click(within(menu).getByTestId("ws-add-server"));
  expect(await view.findByText("add tab")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/servers/add");
});

function renderAddTab() {
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <QueryClientProvider client={queryClient}>
        <AddServerTab />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

test("the add tab adds the typed address, with no prices on it", async () => {
  await i18n.changeLanguage("en");
  const calls = installBridge();
  const view = renderAddTab();
  const field = await view.findByLabelText("Server address");
  await userEvent.type(field, "time.acme.com");
  await userEvent.click(view.getByRole("button", { name: "Add" }));
  await waitFor(() => {
    const added = calls.find((call) => call.command === "add_server");
    expect(added?.args).toEqual({ address: "time.acme.com" });
  });
  expect(view.queryByText("Where will your agents work?")).toBeNull();
  expect(view.queryByText("Beta discount (20%)")).toBeNull();
  // The two ways to make a new one are still here.
  expect(view.getByText("New server on another computer")).toBeTruthy();
  expect(view.getByText("Turno Cloud")).toBeTruthy();
});

test("in Portuguese the add tab reads Adicionar servidor", async () => {
  await i18n.changeLanguage("pt-BR");
  installBridge();
  const view = renderAddTab();
  expect(
    (await view.findAllByText("Adicionar servidor")).length,
  ).toBeGreaterThan(0);
  expect(view.getByText("Ainda não tem servidor?")).toBeTruthy();
  expect(view.getByText("Nuvem Turno")).toBeTruthy();
  await i18n.changeLanguage("en");
});
