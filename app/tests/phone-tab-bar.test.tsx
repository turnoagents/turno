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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { PhoneTabBar } from "@/components/layout/phone-tab-bar";
import i18n from "@/i18n";
import { authKeys } from "@/lib/auth/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { DEVICE_ATTRIBUTE, INSTALL_ATTRIBUTE } from "@/lib/device";
import { proactiveKeys } from "@/lib/proactive";
import { type BotTask, taskKeys } from "@/lib/tasks/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * The bottom bar on the installed iPhone (#484).
 *
 * Three promises are measured: it belongs only to the installed iPhone, it leaves an open
 * conversation alone (with the page's own reserve shrinking), and its four tabs are Conversations,
 * Tasks, Agents and Routines in that order — with a count of what waits on the person on Tasks.
 */

/** The width `useIsMobile` reads, without waiting for its effect. */
function atWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  window.matchMedia = ((query: string) => ({
    matches: query.includes("767") ? width < 768 : false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 390,
    height: 844,
  }),
);
beforeEach(() => {
  document.documentElement.setAttribute(DEVICE_ATTRIBUTE, "ios");
  document.documentElement.setAttribute(INSTALL_ATTRIBUTE, "installed");
  atWidth(390);
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(DEVICE_ATTRIBUTE);
  document.documentElement.removeAttribute(INSTALL_ATTRIBUTE);
  document.documentElement.removeAttribute("data-phone-tabs");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A phone in a tab unless the test says otherwise, at a width the shell calls mobile. */
function sitting({
  device = "ios",
  install = "installed",
  width = 390,
}: {
  device?: "ios" | "android" | "other";
  install?: "installed" | "browser";
  width?: number;
} = {}) {
  document.documentElement.setAttribute(DEVICE_ATTRIBUTE, device);
  document.documentElement.setAttribute(INSTALL_ATTRIBUTE, install);
  atWidth(width);
  return draw("/");
}

/** A task in the roster, so the badge has something real to count. */
function task(id: string, status: BotTask["status"]): BotTask {
  return {
    agentId: "assistant",
    channelId: `channel-${id}`,
    createdAt: "2026-11-24T09:00:00.000Z",
    failedAt: null,
    failure: null,
    id,
    next: null,
    origin: "check_in",
    resolvedAt: null,
    sourceApp: null,
    sourceLink: null,
    status,
    suggestionId: null,
    threadId: null,
    title: `Task ${id}`,
    updatedAt: "2026-11-24T09:00:00.000Z",
    why: null,
  };
}

function Client() {
  return <Outlet />;
}

const rootRoute = createRootRoute({
  component: () => (
    <>
      <PhoneTabBar />
      <Outlet />
    </>
  ),
});
const CONVERSATION_PATHS = [
  "/",
  "/bots",
  "/routines",
  "/settings",
  "/tasks/board",
  "/tasks/other",
  "/channel/new",
  "/channel/$channelId",
  "/group/new",
  "/group/$channelId",
] as const;
const children = CONVERSATION_PATHS.map((path) =>
  createRoute({ component: Client, getParentRoute: () => rootRoute, path }),
);
const routeTree = rootRoute.addChildren(children);

/** Draws the bar at `path` with the person's pending tasks already loaded. */
function draw(
  path: string,
  { pending = 0, extra = [] }: { pending?: number; extra?: BotTask[] } = {},
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
    generativeUi: true,
    localEvaluation: true,
    selfHostBanner: false,
    workspaceMode: "solo",
  });
  client.setQueryData(authKeys.currentUser(), {
    email: "ada@example.com",
    id: "ada",
    name: "Ada",
    onboarding: null,
    role: "admin",
  });
  const waiting = Array.from({ length: pending }, (_, index) =>
    task(String(index), "ready_for_review"),
  );
  client.setQueryData(taskKeys.list, [...waiting, ...extra]);
  client.setQueryData(proactiveKeys.suggestions, []);
  client.setQueryData(channelKeys.list(), {
    pageParams: [""],
    pages: [{ channels: [], nextCursor: null }],
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client, router, view };
}

test("an iPhone inside the installed web app draws four tabs in the new order", async () => {
  const view = sitting();
  const bar = await view.view.findByRole("navigation", {
    name: "Main sections",
  });
  const labels = [...bar.querySelectorAll("a")].map((a) => a.textContent);
  expect(labels).toEqual(["Chats", "Tasks", "Agents", "Routines"]);
  expect(within(bar).queryByText("Settings")).toBeNull();
});

test("the same page in a browser tab draws nothing: the browser's own bar is there", () => {
  const view = sitting({ install: "browser" });
  expect(view.view.container.textContent).toBe("");
});

test("a computer draws nothing, however narrow its window", () => {
  const view = sitting({ device: "other", width: 390 });
  expect(view.view.container.textContent).toBe("");
});

test("Android draws nothing for now: the Apple bar is not Android's manner", () => {
  const view = sitting({ device: "android" });
  expect(view.view.container.textContent).toBe("");
});

test("a wide window draws nothing, because the sidebar is already the navigation", () => {
  const view = sitting({ width: 1200 });
  expect(view.view.container.textContent).toBe("");
});

test("an open conversation hides the bar, and going back brings it without the reserve", async () => {
  const { router, view } = draw("/channel/conversation-1");
  // The attribute is written only after the shell knows this is an installed iPhone, so waiting for
  // it also proves the absence below is the conversation's doing and not the width's.
  await waitFor(() =>
    expect(document.documentElement.getAttribute("data-phone-tabs")).toBe(
      "off",
    ),
  );
  expect(view.container.textContent).toBe("");

  await router.navigate({ to: "/" });
  await view.findByRole("navigation", { name: "Main sections" });
  await waitFor(() =>
    expect(document.documentElement.hasAttribute("data-phone-tabs")).toBe(
      false,
    ),
  );
});

test("a group conversation hides the bar too", async () => {
  const { view } = draw("/group/group-1");
  await waitFor(() =>
    expect(document.documentElement.getAttribute("data-phone-tabs")).toBe(
      "off",
    ),
  );
  expect(view.container.textContent).toBe("");
});

test("the new-conversation pages keep the bar: they are the start of one, not one open", async () => {
  for (const path of ["/channel/new", "/group/new"]) {
    const { view } = draw(path);
    const bar = await view.findByRole("navigation", { name: "Main sections" });
    expect(bar).toBeTruthy();
    cleanup();
  }
});

test("the Tasks tab lights on every tasks address, not only the board", async () => {
  for (const path of ["/tasks/board", "/tasks/other"]) {
    const { view } = draw(path);
    const bar = await view.findByRole("navigation", { name: "Main sections" });
    const tasks = within(bar).getByRole("link", { name: "Tasks" });
    expect(tasks.getAttribute("aria-current")).toBe("page");
    expect(tasks.className).toContain("is-current");
    cleanup();
  }
});

test("without pending work there is no badge", async () => {
  const { view } = draw("/", { extra: [task("working", "working")] });
  const bar = await view.findByRole("navigation", { name: "Main sections" });
  const tasks = within(bar).getByRole("link", { name: "Tasks" });
  expect(tasks.textContent).toBe("Tasks");
});

test("the Tasks badge counts what waits on the person", async () => {
  const { view } = draw("/", {
    pending: 3,
    extra: [task("working", "working"), task("done", "resolved")],
  });
  const bar = await view.findByRole("navigation", { name: "Main sections" });
  const tasks = within(bar).getByRole("link", {
    name: "Tasks, 3 waiting for you",
  });
  // The visible number and the accessible name, which says what the number means.
  expect(tasks.textContent).toBe("3Tasks");
  expect(tasks.getAttribute("aria-label")).toBe("Tasks, 3 waiting for you");
});

test("more than nine folds to 9+, and the accessible name still says the number", async () => {
  const { view } = draw("/", { pending: 12 });
  const bar = await view.findByRole("navigation", { name: "Main sections" });
  const tasks = within(bar).getByRole("link", {
    name: "Tasks, 12 waiting for you",
  });
  expect(tasks.textContent).toBe("9+Tasks");
});

test("one capsule moves to the tab being touched, before the route changes", async () => {
  const { view } = draw("/");
  const bar = await view.findByRole("navigation", {
    name: "Main sections",
  });
  const conversations = within(bar).getByRole("link", {
    name: "Chats",
  });
  const tasks = within(bar).getByRole("link", { name: "Tasks" });
  expect(conversations.querySelector(".phone-tab-pill")).toBeTruthy();
  expect(bar.querySelectorAll(".phone-tab-pill")).toHaveLength(1);

  fireEvent.pointerDown(tasks);
  await waitFor(() => {
    expect(tasks.querySelector(".phone-tab-pill")).toBeTruthy();
    expect(bar.querySelectorAll(".phone-tab-pill")).toHaveLength(1);
  });

  // Lifting the finger keeps the capsule on the tab it asked for; the route is still coming.
  fireEvent.pointerUp(tasks);
  await waitFor(() =>
    expect(tasks.querySelector(".phone-tab-pill")).toBeTruthy(),
  );

  // No navigation (a refused page, a lost tap): the short fallback returns it.
  await waitFor(
    () => expect(conversations.querySelector(".phone-tab-pill")).toBeTruthy(),
    { timeout: 1_600 },
  );
});

test("a successful route change keeps the capsule on the tab, in one piece", async () => {
  const { router, view } = draw("/");
  const bar = await view.findByRole("navigation", {
    name: "Main sections",
  });
  const tasks = within(bar).getByRole("link", { name: "Tasks" });
  fireEvent.pointerDown(tasks);
  fireEvent.pointerUp(tasks);
  fireEvent.click(tasks);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/tasks/board"),
  );
  await waitFor(() => {
    expect(tasks.className).toContain("is-current");
    expect(tasks.querySelector(".phone-tab-pill")).toBeTruthy();
    expect(bar.querySelectorAll(".phone-tab-pill")).toHaveLength(1);
  });
});

test("the four tabs speak Portuguese without cutting a label", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    const { view } = draw("/", { pending: 3 });
    const bar = await view.findByRole("navigation", {
      name: "Seções principais",
    });
    const labels = [...bar.querySelectorAll("a > span:last-child")].map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(["Conversas", "Tarefas", "Agentes", "Rotinas"]);
    const tasks = within(bar).getByRole("link", {
      name: "Tarefas, 3 esperando você",
    });
    expect(tasks.getAttribute("aria-label")).toBe("Tarefas, 3 esperando você");
  } finally {
    await i18n.changeLanguage("en");
  }
});
