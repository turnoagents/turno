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
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import type { ReactNode } from "react";
import { BotTurnoFace } from "@/components/agents/bot-turno-face";
import { AppFrame } from "@/components/frame/app-frame";
import { forgetTabsRestoreForTests } from "@/components/frame/tabs-bar";
import { spaceLabels } from "@/components/frame/workspace-sidebar";
import { RoutinesPage } from "@/components/routines/routines-page";
import i18n from "@/i18n";
import { appConfig } from "@/lib/generated/application-config";
import { formatHotkey, getHotkey } from "@/lib/hotkeys/hotkeys";
import { isNavigationLink, navigationFor } from "@/lib/navigation";
import { agoLabel } from "@/lib/relative-time";
import { type Surface, workspaceSurfaces } from "@/lib/surfaces";
import { queryClient } from "@/query-client";
import { oldScreenDestination } from "@/routes/_authed/_app/s/$screen";
import type { AgentProfileStore } from "../../server/src/agents/profile-store";
import type { AgentProfile } from "../../server/src/agents/profile-types";
import { createAgentRoutes } from "../../server/src/agents/routes";
import { settleReactWork } from "./settle-react-work";
import { upstreamNameOnScreen } from "./support/upstream-name";

/**
 * The app's frame, drawn around a page the way `_authed/_app` draws it, against OpenBot's own
 * agent routes and the payloads OpenBot's endpoints send.
 *
 * What it holds the frame to: every OpenBot surface the default sidebar reaches is reachable from
 * it, Settings above all (it is where a skin is switched back); its Dots are OpenBot's Bots as the
 * agents route lists them; a Dot opens a chat with its Bot; and its computer toggle drives the
 * conversation's own computer pane rather than opening a second one.
 */

class OfflineWebSocket extends EventTarget implements WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  readyState = 0;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onopen: WebSocket["onopen"] = null;
  readonly url: string;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
  }
  close() {}
  send() {}
}

type Actor = { id: string; email: string; role: "admin" | "user" };

const person: Actor = { id: "dana", email: "dana@example.test", role: "user" };
const admin: Actor = { id: "ola", email: "ola@example.test", role: "admin" };

function profile(
  id: string,
  name: string,
  overrides: Partial<AgentProfile> = {},
): AgentProfile {
  return {
    id,
    name,
    title: "Coworker",
    roleDescription: `${name} helps.`,
    // Unlike the id on purpose, so a test can tell which of the two an avatar was drawn from.
    avatarSeed: `seed-${id}`,
    ownerUserId: person.id,
    visibility: "private",
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    ...overrides,
  };
}

function channel(
  id: string,
  agentIds: string[],
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    name: id,
    agentIds,
    threadId: id,
    active: true,
    lastMessageAt: "2026-10-20T10:00:00.000Z",
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...overrides,
  };
}

/** What each request asked for, so a test can say a write reached the server. */
const requests: Array<{ method: string; path: string }> = [];
let actor: Actor = person;
let bots: AgentProfile[] = [];
let channels: ReturnType<typeof channel>[] = [];
let agentsFail = false;
// Statuses the next reads of the agent list answer with, one each, before it answers for real (#419).
let agentsStatuses: number[] = [];
let edition: "team" | "personal" = "team";
/** Whether /api/models says a run can start; the banner reads the same answer (#560). */
let modelsUsable = true;
let projectsEnabled = true;
let peopleList: Array<Record<string, unknown>> = [];
let attentionBots: Array<Record<string, unknown>> = [];
let routineList: Array<Record<string, unknown>> = [];
const paused = new Set<string>();
type SavedAgentList = {
  sections: Array<{
    id: string;
    name: string;
    collapsed: boolean;
    agentIds: string[];
  }>;
  order: string[];
};
let agentList: SavedAgentList | null = null;
let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;

function agentRoutes() {
  const store = {
    list: async () => (agentsFail ? Promise.reject(new Error("down")) : bots),
    get: async (_actor: unknown, id: string) =>
      bots.find((bot) => bot.id === id) ?? null,
  } as unknown as AgentProfileStore;
  return createAgentRoutes(store, async (context, next) => {
    context.set("actor", actor);
    await next();
  });
}

/** OpenBot's endpoints, answering in the envelopes the browser reads them in. */
async function serve(path: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  requests.push({ method, path });
  const url = new URL(path, "http://openbot.test");
  if (url.pathname === "/api/agents" && method === "GET") {
    const status = agentsStatuses.shift();
    if (status !== undefined) {
      // A gateway in front of a server that is restarting sends no JSON of its own.
      return new Response(null, { status });
    }
  }
  if (
    url.pathname === "/api/agents" ||
    url.pathname.startsWith("/api/agents/")
  ) {
    return agentRoutes().request(
      new Request(
        `http://openbot.test${url.pathname.slice("/api/agents".length)}${url.search}`,
        init,
      ),
    );
  }
  if (url.pathname === "/api/me") {
    return Response.json({
      user: {
        ...actor,
        name: "Dana Reyes",
        onboarding: null,
        adminName: actor.role === "admin" ? null : "Ola Admin",
      },
    });
  }
  if (url.pathname === "/api/models") {
    return Response.json({
      provider: "openai",
      source: "install",
      exposure: "allowed",
      default: "gpt-test",
      models: [],
      choosable: false,
      usable: modelsUsable,
    });
  }
  if (url.pathname === "/api/me/agent-list") {
    const workspace =
      url.searchParams.get("workspace") === "solo" ? "solo" : "company";
    if (method === "PUT") {
      agentList = JSON.parse(String(init?.body ?? "{}")) as SavedAgentList;
      return Response.json({
        preferences: { workspace, ...agentList, isDefault: false },
      });
    }
    if (agentList) {
      return Response.json({
        preferences: { workspace, ...agentList, isDefault: false },
      });
    }
    // The skin's default order: pinned (or assigned) first, then the rest as the server listed.
    const order = [...bots]
      .sort(
        (left, right) =>
          Number(Boolean(right.pinned || right.assignedToMe)) -
          Number(Boolean(left.pinned || left.assignedToMe)),
      )
      .map((bot) => bot.id);
    return Response.json({
      preferences: { workspace, sections: [], order, isDefault: true },
    });
  }
  if (url.pathname === "/api/capabilities") {
    // A team deployment unless a test says otherwise, where people sign in, so Sign out is offered.
    return Response.json({
      localEvaluation: false,
      edition,
      projects: projectsEnabled,
      // The sidebar's People section reads the list only where the people routes are mounted.
      peopleProvisioning: true,
    });
  }
  const mainOf = url.pathname.match(/^\/api\/channels\/([^/]+)\/main$/);
  if (mainOf && method === "GET") {
    const agentId = decodeURIComponent(mainOf[1]);
    let made = channels.find(
      (item) => (item as { mainAgentId?: string }).mainAgentId === agentId,
    );
    if (!made) {
      // The server makes it the first time and returns the same one afterwards.
      made = channel(`main-${agentId}`, [agentId], { mainAgentId: agentId });
      channels = [...channels, made];
    }
    return Response.json({ channel: made });
  }
  const titleOf = url.pathname.match(/^\/api\/channels\/([^/]+)\/title$/);
  if (titleOf && method === "PUT") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { title: string };
    channels = channels.map((item) =>
      item.id === titleOf[1]
        ? ({ ...item, summary: body.title } as unknown as typeof item)
        : item,
    );
    return Response.json({ summary: body.title });
  }
  if (url.pathname === "/api/channels" && method === "POST") {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      agentIds: string[];
    };
    const made = channel(`subject-${channels.length}`, body.agentIds);
    channels = [...channels, made];
    return Response.json({ channel: made }, { status: 201 });
  }
  if (url.pathname === "/api/channels/read-all" && method === "PUT") {
    const marked = channels.length;
    const readAt = "2026-10-21T00:00:00.000Z";
    channels = channels.map((item) => ({
      ...item,
      lastReadAt: readAt as unknown as null,
    }));
    attentionBots = attentionBots.map((bot) => ({ ...bot, unread: 0 }));
    return Response.json({ marked });
  }
  if (url.pathname === "/api/channels") {
    return Response.json({ channels, nextCursor: null });
  }
  const one = url.pathname.match(/^\/api\/channels\/([^/]+)$/);
  if (one) {
    const found = channels.find((item) => item.id === one[1]);
    return found
      ? Response.json({ channel: found })
      : Response.json({ error: "Not found" }, { status: 404 });
  }
  if (url.pathname === "/api/routines") {
    return Response.json({
      routines: routineList,
      sweep: { lastSweptAt: null, working: true },
    });
  }
  if (url.pathname === "/api/admin/people") {
    return Response.json({ people: peopleList, nextCursor: null });
  }
  if (url.pathname === "/api/memory") {
    return Response.json({ memories: [] });
  }
  if (url.pathname === "/api/bots/attention") {
    return Response.json({ bots: attentionBots, lastPingId: null });
  }
  const lifecycle = url.pathname.match(
    /^\/api\/bots\/([^/]+)\/(lifecycle|pause|resume)$/,
  );
  if (lifecycle) {
    const id = decodeURIComponent(lifecycle[1]);
    if (lifecycle[2] === "pause") paused.add(id);
    if (lifecycle[2] === "resume") paused.delete(id);
    return Response.json({
      lifecycle: {
        agentId: id,
        paused: paused.has(id),
        pausedAt: null,
        notify: "all",
      },
    });
  }
  return Response.json({ error: "Not part of this test" }, { status: 404 });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3112" });
  // Folders open and close with a height animation (#843); done at once here.
  MotionGlobalConfig.skipAnimations = true;
  originalFetch = globalThis.fetch;
  originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = OfflineWebSocket;
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) =>
      serve(String(input), init),
    { preconnect: originalFetch.preconnect },
  );
});

beforeEach(() => {
  requests.length = 0;
  actor = person;
  agentsFail = false;
  agentsStatuses = [];
  edition = "team";
  modelsUsable = true;
  projectsEnabled = true;
  peopleList = [];
  attentionBots = [];
  routineList = [];
  paused.clear();
  agentList = null;
  bots = [
    profile("ada", "Ada"),
    profile("brook", "Brook", { pinned: true }),
    profile("cass", "Cass", { ownerUserId: "someone", visibility: "public" }),
  ];
  channels = [
    channel("trip", ["brook"], {
      summary: "Planning the Lisbon trip",
      mainAgentId: "brook",
    }),
    channel("standup", ["ada", "brook"], { summary: "Monday standup" }),
  ];
});

afterEach(() => {
  cleanup();
  // The app's one client, as the mutations invalidate it; each test starts from an empty cache.
  queryClient.clear();
});

afterAll(async () => {
  MotionGlobalConfig.skipAnimations = false;
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

/**
 * The frame around a stand-in page, at `path`, in a router whose every address is a page. The
 * frame is the registered skin's own, exactly what `_authed/_app` renders.
 */
function draw(path: string, pageContent?: ReactNode) {
  const root = createRootRoute({
    component: () => (
      <AppFrame>
        <Outlet />
      </AppFrame>
    ),
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "$",
    component: () => <>{pageContent ?? <p>OpenBot page</p>}</>,
  });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <p>OpenBot home</p>,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([index, page]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  return { view, router, user };
}

/** Every address the frame links to, as the browser would follow it. */
function hrefs(container: HTMLElement) {
  return new Set(
    [...container.querySelectorAll("a[href]")].map(
      (anchor) => anchor.getAttribute("href") ?? "",
    ),
  );
}

/**
 * The glyph a button draws, as the SVG's own markup. Two different icons (a panel closing, a panel
 * opening) must never compare equal, and the date of a markup change is not this test's business.
 */
function glyphOf(element: Element | null | undefined) {
  return element?.querySelector("svg")?.innerHTML ?? "";
}

describe("The app frame", () => {
  test("the AI settings page does not repeat the banner", async () => {
    actor = admin;
    modelsUsable = false;
    const view = draw("/settings/ai");
    await view.view.findByText("OpenBot page");
    expect(
      view.view.container.querySelector("[data-slot=ai-account-notice]"),
    ).toBeNull();
  });

  test("without an AI account, every page carries the notice; with one, none does", async () => {
    actor = admin;
    modelsUsable = false;
    const view = draw("/");
    expect(
      await view.view.findByText(
        "Your agents don't work without an AI account. Connect one to get started.",
      ),
    ).toBeTruthy();
    expect(
      view.view
        .getByRole("button", { name: "Add account" })
        .getAttribute("href"),
    ).toBe("/settings/ai?add=company#empresa");
    cleanup();
    modelsUsable = true;
    const working = draw("/");
    await waitFor(() =>
      expect(working.view.queryByText(/without an AI account/)).toBeNull(),
    );
  });

  test("BOTS lists the agents OpenBot's agent list returns, the pinned ones first (#679)", async () => {
    const { view } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await waitFor(() =>
      expect(within(list).getAllByTestId("app-bot")).toHaveLength(3),
    );
    // Pinned first; with nobody answered in these fixtures, the rest keep the roster's order.
    const rows = within(list).getAllByTestId("app-bot");
    expect(
      rows.map(
        (row) => row.querySelector('[data-testid="ws-bot-name"]')?.textContent,
      ),
    ).toEqual(["Brook", "Ada", "Cass"]);
    expect(requests.some((request) => request.path === "/api/agents")).toBe(
      true,
    );
  });

  /*
   * #679: the Bot answered last leads the list, and only the pinned ones are above it. The order
   * is the clock the row itself prints — the newest message in that Bot's own conversation — so a
   * list sorted by it reads as sorted.
   */
  test("the Bot answered last rises, always below the pinned one (#679)", async () => {
    channels = [
      channel("ada-main", ["ada"], {
        lastMessageAt: "2026-11-20T10:00:00.000Z",
      }),
      channel("cass-main", ["cass"], {
        lastMessageAt: "2026-11-25T10:00:00.000Z",
      }),
      // Pinned, and answered longest ago of the three.
      channel("brook-main", ["brook"], {
        lastMessageAt: "2026-10-01T10:00:00.000Z",
      }),
    ];
    const { view } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await waitFor(() =>
      expect(within(list).getAllByTestId("app-bot")).toHaveLength(3),
    );
    expect(
      within(list)
        .getAllByTestId("app-bot")
        .map(
          (row) =>
            row.querySelector('[data-testid="ws-bot-name"]')?.textContent,
        ),
    ).toEqual(["Brook", "Cass", "Ada"]);
    // And the hour each row prints is the order it is in.
    expect(
      within(list)
        .getAllByTestId("ws-bot-time")
        .map((time) => time.textContent),
    ).toEqual([
      agoLabel("2026-10-01T10:00:00.000Z"),
      agoLabel("2026-11-25T10:00:00.000Z"),
      agoLabel("2026-11-20T10:00:00.000Z"),
    ]);
  });

  /*
   * #679: a turn running says so where the row's time goes — the rule the conversation rows
   * already follow — with the same bouncing dots and in words for a screen reader. It does not
   * widen the row (the time still holds the slot) and it does not move the row: a run is a moment,
   * not a reply.
   */
  test("a working Bot is marked on its avatar, apart from the row's menu, and keeps its time (#679)", async () => {
    channels = [
      channel("ada-main", ["ada"], {
        busy: true,
        lastMessageAt: "2026-11-20T10:00:00.000Z",
      }),
      channel("cass-main", ["cass"], {
        lastMessageAt: "2026-11-25T10:00:00.000Z",
      }),
    ];
    attentionBots = [
      {
        agentId: "brook",
        name: "Brook",
        questions: 1,
        approvals: 0,
        handoffs: 0,
        unread: 0,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
        waitingIn: "standup",
      },
    ];
    const { view } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await waitFor(() =>
      expect(within(list).getAllByTestId("app-bot")).toHaveLength(3),
    );
    const rows = within(list).getAllByTestId("app-bot");
    // Brook is pinned and Ada is running: the run does not lift Ada over Cass, who answered later.
    expect(
      rows.map(
        (row) => row.querySelector('[data-testid="ws-bot-name"]')?.textContent,
      ),
    ).toEqual(["Brook", "Cass", "Ada"]);
    const ada = rows[2] as HTMLElement;
    expect(within(ada).getByTestId("ws-bot-working")).toBeTruthy();
    expect(within(ada).getByText("Working…")).toBeTruthy();
    // The ring is the only mark of work: no presence dot on a working row (CEO, 04/12).
    expect(within(ada).queryByTestId("ws-bot-dot")).toBeNull();
    const ring = within(ada).getByTestId("ws-bot-working").className;
    expect(ring).toContain("motion-safe:animate-spin");
    expect(ring).toContain("motion-reduce:border-(--ws-brand)");
    // The time stays where it was, readable: nothing is drawn over it.
    const time = within(ada).getByTestId("ws-bot-time");
    expect(time.textContent).not.toContain("Working…");
    expect(time.className).not.toContain("invisible");
    // A row that is not working has no ring and no presence dot (CEO, 04/12).
    expect(
      within(rows[1] as HTMLElement).queryByTestId("ws-bot-working"),
    ).toBeNull();
    expect(
      within(rows[1] as HTMLElement).queryByTestId("ws-bot-dot"),
    ).toBeNull();
    // A Bot waiting on the person still says so with its point.
    const waitingDot = within(rows[0] as HTMLElement).getByTestId("ws-bot-dot");
    expect(waitingDot.getAttribute("data-state")).toBe("waiting");
    expect(waitingDot.className).toContain("bg-(--ws-away)");
  });

  test("the working row speaks Portuguese (#679)", async () => {
    await i18n.changeLanguage("pt-BR");
    try {
      channels = [
        channel("ada-main", ["ada"], {
          busy: true,
          lastMessageAt: "2026-11-20T10:00:00.000Z",
        }),
      ];
      const { view } = draw("/");
      const list = await view.findByTestId("ws-agent-list");
      await waitFor(() =>
        expect(within(list).getAllByTestId("app-bot")).toHaveLength(3),
      );
      expect(within(list).getByText("Trabalhando…")).toBeTruthy();
      expect(within(list).queryByText("Working…")).toBeNull();
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  test("named sections and a folded section come from the saved arrangement", async () => {
    agentList = {
      sections: [
        {
          id: "product",
          name: "Produto",
          collapsed: false,
          agentIds: ["ada"],
        },
        {
          id: "sales",
          name: "Comercial",
          collapsed: true,
          agentIds: ["cass"],
        },
      ],
      order: ["brook"],
    };
    const { view } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await within(list).findByText("Brook");
    const sections = within(list).getAllByTestId("app-agent-section");
    expect(sections).toHaveLength(2);
    expect(within(sections[0] as HTMLElement).getByText("Ada")).toBeTruthy();
    // Comercial is folded: its Bot is not drawn until it opens.
    expect(within(sections[1] as HTMLElement).queryByText("Cass")).toBeNull();
    expect(within(list).getByTestId("app-agent-loose").textContent).toContain(
      "Brook",
    );
    expect(within(list).getByText("No section")).toBeTruthy();
  });

  test("folding a section saves that state for the person", async () => {
    agentList = {
      sections: [
        {
          id: "product",
          name: "Produto",
          collapsed: false,
          agentIds: ["ada"],
        },
      ],
      order: ["brook", "cass"],
    };
    const { view, user } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    const section = (await within(list).findByTestId(
      "app-agent-section",
    )) as HTMLElement;
    await within(section).findByText("Ada");
    await user.click(within(section).getByTestId("app-agent-section-toggle"));
    await waitFor(() => expect(agentList?.sections[0]?.collapsed).toBe(true));
    // The rows leave with the fold animation (#843), not on the same tick.
    await waitFor(() => expect(within(section).queryByText("Ada")).toBeNull());
  });

  test("dragging an agent into another section saves the section's order", async () => {
    agentList = {
      sections: [
        {
          id: "product",
          name: "Produto",
          collapsed: false,
          agentIds: ["ada"],
        },
        {
          id: "sales",
          name: "Comercial",
          collapsed: false,
          agentIds: ["cass"],
        },
      ],
      order: ["brook"],
    };
    const { view } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    const dragged = (await within(list).findByText("Brook")).closest(
      "[data-agent-id]",
    );
    if (!dragged) throw new Error("no dragged row");
    const sales = within(list).getAllByTestId("app-agent-section")[1];
    if (!sales) throw new Error("no section");
    fireEvent.dragStart(dragged, {
      dataTransfer: { setData() {}, effectAllowed: "" },
    });
    fireEvent.dragOver(sales);
    fireEvent.drop(sales);
    await waitFor(() =>
      expect(agentList?.sections[1]?.agentIds).toEqual(["cass", "brook"]),
    );
    expect(agentList?.order).toEqual([]);
  });

  describe("the No section folder", () => {
    const sectioned = () => {
      agentList = {
        sections: [
          {
            id: "product",
            name: "Produto",
            collapsed: false,
            agentIds: ["ada"],
          },
        ],
        order: ["brook", "cass"],
      };
    };
    beforeEach(() =>
      window.localStorage.removeItem("turno.sidebar.looseCollapsed"),
    );
    afterEach(() =>
      window.localStorage.removeItem("turno.sidebar.looseCollapsed"),
    );

    test("starts open, with an arrow, its count and no section menu", async () => {
      sectioned();
      const { view } = draw("/");
      const list = await view.findByRole("navigation", { name: "Your agents" });
      const loose = (await within(list).findByTestId(
        "app-agent-loose",
      )) as HTMLElement;
      await within(loose).findByText("Brook");
      const toggle = within(loose).getByRole("button", { name: /No section/ });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(toggle.textContent).toContain("2");
      expect(within(loose).queryByTestId("app-agent-section-menu")).toBeNull();
      // The gap keeps the count in the same column as the named sections.
      expect(
        within(loose).getByTestId("app-agent-section-menu-gap").className,
      ).toContain("size-[22px]");
    });

    test("folds and opens, and remembers it after a reload", async () => {
      sectioned();
      const first = draw("/");
      let list = await first.view.findByRole("navigation", {
        name: "Your agents",
      });
      let loose = (await within(list).findByTestId(
        "app-agent-loose",
      )) as HTMLElement;
      await within(loose).findByText("Brook");
      await first.user.click(
        within(loose).getByRole("button", { name: /No section/ }),
      );
      await waitFor(() =>
        expect(within(loose).queryByText("Brook")).toBeNull(),
      );
      expect(
        within(loose)
          .getByRole("button", { name: /No section/ })
          .getAttribute("aria-expanded"),
      ).toBe("false");
      expect(window.localStorage.getItem("turno.sidebar.looseCollapsed")).toBe(
        "1",
      );
      cleanup();

      // A reload: the frame is drawn again from nothing, and the folder is still folded.
      const second = draw("/");
      list = await second.view.findByRole("navigation", {
        name: "Your agents",
      });
      loose = (await within(list).findByTestId(
        "app-agent-loose",
      )) as HTMLElement;
      await within(list).findByText("Ada");
      expect(within(loose).queryByText("Brook")).toBeNull();
      await second.user.click(
        within(loose).getByRole("button", { name: /No section/ }),
      );
      expect(await within(loose).findByText("Brook")).toBeTruthy();
      expect(window.localStorage.getItem("turno.sidebar.looseCollapsed")).toBe(
        "0",
      );
    });

    test("a folded folder still takes a dropped agent", async () => {
      sectioned();
      window.localStorage.setItem("turno.sidebar.looseCollapsed", "1");
      const { view } = draw("/");
      const list = await view.findByRole("navigation", { name: "Your agents" });
      const dragged = (await within(list).findByText("Ada")).closest(
        "[data-agent-id]",
      );
      if (!dragged) throw new Error("no dragged row");
      const loose = within(list).getByTestId("app-agent-loose");
      expect(within(loose).queryByText("Brook")).toBeNull();
      fireEvent.dragStart(dragged, {
        dataTransfer: { setData() {}, effectAllowed: "" },
      });
      fireEvent.dragOver(loose);
      fireEvent.drop(loose);
      await waitFor(() => expect(agentList?.sections[0]?.agentIds).toEqual([]));
      expect(agentList?.order).toContain("ada");
    });
  });

  test("creating a section saves its name and leaves the agents where they are", async () => {
    agentList = {
      sections: [],
      order: ["brook", "ada", "cass"],
    };
    const { view, user } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await within(list).findByText("Ada");
    await user.click(view.getByTestId("app-agent-new-section"));
    const dialog = await view.findByTestId("app-agent-section-dialog");
    await user.type(within(dialog).getByLabelText("Section name"), "Operações");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(agentList?.sections.map((section) => section.name)).toEqual([
        "Operações",
      ]),
    );
    expect(agentList?.order).toEqual(["brook", "ada", "cass"]);
    expect(await view.findByText("Operações")).toBeTruthy();
  });

  test("renaming a section keeps its agents and saves the new name", async () => {
    agentList = {
      sections: [
        {
          id: "product",
          name: "Produto",
          collapsed: false,
          agentIds: ["ada"],
        },
      ],
      order: ["brook", "cass"],
    };
    const { view, user } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    const section = (await within(list).findByTestId(
      "app-agent-section",
    )) as HTMLElement;
    await user.click(
      within(section).getByRole("button", { name: "Options for Produto" }),
    );
    await user.click(
      await view.findByRole("menuitem", { name: "Rename section" }),
    );
    const dialog = await view.findByTestId("app-agent-section-dialog");
    const name = within(dialog).getByLabelText("Section name");
    await user.clear(name);
    await user.type(name, "Vendas");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(agentList?.sections[0]?.name).toBe("Vendas"));
    expect(agentList?.sections[0]?.agentIds).toEqual(["ada"]);
    expect(await view.findByText("Vendas")).toBeTruthy();
  });

  test("deleting a section returns its agents to Sem seção", async () => {
    agentList = {
      sections: [
        {
          id: "product",
          name: "Produto",
          collapsed: false,
          agentIds: ["ada"],
        },
      ],
      order: ["brook", "cass"],
    };
    const { view, user } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    const section = (await within(list).findByTestId(
      "app-agent-section",
    )) as HTMLElement;
    await user.click(
      within(section).getByRole("button", { name: "Options for Produto" }),
    );
    await user.click(
      await view.findByRole("menuitem", { name: "Delete section" }),
    );
    await waitFor(() => expect(agentList?.sections).toEqual([]));
    expect(agentList?.order).toEqual(["brook", "cass", "ada"]);
  });

  test("an agent's row is its name and when it was last active; its title is the row's tooltip, and a pinned one says so (#300)", async () => {
    bots = [
      profile("ada", "Ada", { title: "Frontend & UI/UX" }),
      profile("brook", "Brook", { pinned: true, title: "CTO" }),
      profile("cass", "Cass", { title: "" }),
    ];
    const { view } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await waitFor(() =>
      expect(within(list).getAllByTestId("app-bot")).toHaveLength(3),
    );
    const [brook, ada, cass] = within(list).getAllByTestId("app-bot");
    expect(
      within(brook as HTMLElement).getByTestId("ws-bot-name").textContent,
    ).toBe("Brook");
    // The reference draws one line: the name, the role beside it and a time; the whole line is the tooltip.
    expect(brook?.getAttribute("title")).toBe("Brook — CTO");
    expect(
      within(brook as HTMLElement).getByTestId("ws-bot-role").textContent,
    ).toBe("· CTO");
    expect(ada?.getAttribute("title")).toBe("Ada — Frontend & UI/UX");
    expect(cass?.getAttribute("title")).toBe("Cass");
    for (const row of [brook, ada, cass])
      expect(
        within(row as HTMLElement).queryByTestId("app-bot-title"),
      ).toBeNull();
    // Brook has the conversation in the roster, so the row says when it was last used.
    expect(
      within(brook as HTMLElement).getByTestId("ws-bot-time").textContent,
    ).toMatch(/^(Now|\d+[mhdw])$/);
    // An idle row carries no presence dot (CEO, 04/12); working keeps the ring.
    expect(within(ada as HTMLElement).queryByTestId("ws-bot-dot")).toBeNull();
    // Pinned is said in words to a screen reader, not only drawn.
    expect(within(brook as HTMLElement).getByText("Pinned")).toBeTruthy();
    expect(within(ada as HTMLElement).queryByText("Pinned")).toBeNull();
  });

  test("an agent can be pinned and unpinned from its menu, and the item says what the click does", async () => {
    const { view, user } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await waitFor(() =>
      expect(within(list).getAllByTestId("app-bot")).toHaveLength(3),
    );
    // Ada is not pinned: the menu offers to pin her. Brook is: it offers to let go.
    await user.click(
      within(list).getByRole("button", { name: "Options for Ada" }),
    );
    await user.click(await view.findByRole("menuitem", { name: "Pin Ada" }));
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.method === "POST" && request.path === "/api/agents/ada/pin",
        ),
      ).toBe(true),
    );
    await user.click(
      within(list).getByRole("button", { name: "Options for Brook" }),
    );
    await user.click(
      await view.findByRole("menuitem", { name: "Unpin Brook" }),
    );
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.method === "POST" &&
            request.path === "/api/agents/brook/unpin",
        ),
      ).toBe(true),
    );
  });

  test("a row has one button, never crowds the name, and carries the full text as its title (CEO, 15/11)", async () => {
    // 30 characters, the length the CEO's own row was cut at.
    const long = "Assistente de planejamento fin";
    bots = [
      profile("ada", long, { title: "Frontend & UI/UX" }),
      profile("brook", "Brook", { pinned: true, title: "CTO" }),
      profile("cass", "Cass", { title: "" }),
    ];
    const { view } = draw("/");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await waitFor(() =>
      expect(within(list).getAllByTestId("app-bot")).toHaveLength(3),
    );
    // The only button in a row is "More": no pin, no chevron beside it.
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Options for Brook", `Options for ${long}`, "Options for Cass"]);
    // The whole name and title are the row's tooltip, whatever the column cuts.
    const ada = within(list).getAllByTestId("app-bot")[1] as HTMLElement;
    expect(ada.getAttribute("title")).toBe(`${long} — Frontend & UI/UX`);
    expect(
      within(list).getAllByTestId("app-bot")[2]?.getAttribute("title"),
    ).toBe("Cass");
    /*
     * #324 gave the whole row to the name and cut the role; #376 D01 r2 reversed the case that
     * started this: the name has priority over the role, and it may give way only down to its
     * first twelve characters. It keeps the row's own width (`shrink-0`) while it fits, and only
     * the role is cut in that case, with the full role on hover.
     */
    const name = within(ada).getByText(long);
    // The name is never `shrink` (which would let it lose characters to nothing in particular);
    // it either keeps its own width or takes the rest of the row, and is always the first to read.
    expect(name.className).not.toContain("shrink ");
    expect(name.textContent).toBe(long);
    const role = within(ada).getByText("· Frontend & UI/UX");
    expect(role.className).toContain("truncate");
    expect(role.getAttribute("title")).toBe("Frontend & UI/UX");
    expect(within(ada).getByText(long).textContent).toBe(long);
    expect(
      within(
        within(list).getAllByTestId("app-bot")[2] as HTMLElement,
      ).queryByText(/^·/),
    ).toBeNull();
    // The pinned group is named once above, so the pinned row draws no marker of its own.
    expect(within(list).getByTestId("app-pinned-label").textContent).toBe(
      "Pinned agents",
    );
    expect(
      within(list)
        .getAllByTestId("app-bot")[0]
        ?.querySelector("svg.lucide-pin"),
    ).toBeNull();
  });

  test('the sidebar has no "All agents" row: CHAT folds the list, and the account menu holds the page (#300, #324)', async () => {
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByText("Brook");
    expect(
      within(sidebar).queryByRole("link", { name: "All agents" }),
    ).toBeNull();
    // CHAT holds the one list; the page itself is in the account menu, one click away.
    expect(within(sidebar).queryByRole("link", { name: "Agents" })).toBeNull();
    expect(within(sidebar).getByTestId("ws-chat").textContent).toContain(
      "Chat",
    );
    await user.click(within(sidebar).getByRole("button", { name: "Account" }));
    expect(
      (await view.findByRole("menuitem", { name: "All agents" })).getAttribute(
        "href",
      ),
    ).toBe("/bots");
  });

  test("an agent's row opens its MAIN conversation, asks the server for it when the roster has none, and its menu opens the agent's settings", async () => {
    const { view, router, user } = draw("/");
    const dots = await view.findByRole("navigation", { name: "Your agents" });
    await within(dots).findByText("Ada");
    // Brook's main is in the roster, so its row is a plain link to it.
    await waitFor(() =>
      expect(
        within(dots).getByText("Brook").closest("a")?.getAttribute("href"),
      ).toBe("/channel/trip"),
    );
    // Ada has only a group: there is no main to link to yet, and the row says so honestly.
    expect(
      within(dots).getByText("Ada").closest("a")?.getAttribute("href"),
    ).toBe("/channel/new?agent=ada");

    // Choosing her asks the server for her main (which makes it) and lands there, not on a blank new chat.
    await user.click(within(dots).getByText("Ada"));
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.method === "GET" &&
            request.path === "/api/channels/ada/main",
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/channel/main-ada"),
    );

    // The row's "More" is a menu now, and the Bot's settings are an item in it.
    await user.click(view.getByRole("button", { name: "Options for Cass" }));
    await user.click(
      await view.findByRole("menuitem", { name: "Open Cass's settings" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/bots/cass"),
    );
  });

  test("the agent's main conversation is first in its list and marked ↻, which a pin is not", async () => {
    channels = [
      channel("old", ["brook"], {
        summary: "An older subject",
        lastMessageAt: "2026-11-14T10:00:00.000Z",
      }),
      channel("trip", ["brook"], {
        summary: "Planning the Lisbon trip",
        mainAgentId: "brook",
        lastMessageAt: "2026-10-01T10:00:00.000Z",
      }),
    ];
    const { view, user } = draw("/");
    const dots = await view.findByRole("navigation", { name: "Your agents" });
    await user.click(
      await within(dots).findByRole("button", { name: "Options for Brook" }),
    );
    await user.click(
      await view.findByRole("menuitem", { name: "Show conversations" }),
    );
    await view.findByText("Planning the Lisbon trip");
    const rows = view.getAllByTestId("app-thread");
    // The main leads even though the other is newer.
    expect(rows[0]?.textContent).toContain("Planning the Lisbon trip");
    expect(rows[1]?.textContent).toContain("An older subject");
    const marks = view.getAllByTestId("app-thread-main");
    expect(marks).toHaveLength(1);
    expect(rows[0]?.contains(marks[0] as Element)).toBe(true);
    expect(marks[0]?.getAttribute("aria-label")).toBe("Main conversation");
  });

  test("New subject is explicit: it asks for a name, then opens a conversation of its own", async () => {
    const { view, router, user } = draw("/");
    await view.findByRole("navigation", { name: "Your agents" });
    await user.click(
      await view.findByRole("button", { name: "Options for Ada" }),
    );
    await user.click(
      await view.findByRole("menuitem", { name: "New subject" }),
    );
    const dialog = await view.findByTestId("app-new-subject");
    // A name first: with none, nothing can be made.
    const create = within(dialog).getByRole("button", {
      name: "Create subject",
    });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    await user.type(
      within(dialog).getByLabelText("Subject name"),
      "Launch plan",
    );
    expect((create as HTMLButtonElement).disabled).toBe(false);
    await user.click(create);
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.method === "POST" && request.path === "/api/channels",
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.method === "PUT" && /\/title$/.test(request.path),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(/^\/channel\/subject-/),
    );
    await waitFor(() =>
      expect(view.queryByTestId("app-new-subject")).toBeNull(),
    );
  });

  test("a new conversation with a chosen agent is the coworker home", async () => {
    const { view } = draw("/channel/new?agent=ada");
    expect(await view.findByRole("heading", { name: "Ada" })).toBeTruthy();
    expect(view.getByText("Ada helps.")).toBeTruthy();
    expect(
      view.getByRole("link", { name: /Edit agent/ }).getAttribute("href"),
    ).toBe("/bots/ada");
    cleanup();
    // Without a chosen Bot there is no one to introduce.
    const open = draw("/channel/new");
    await open.view.findByText("OpenBot page");
    expect(open.view.queryByRole("link", { name: /Edit agent/ })).toBeNull();
  });

  test("the + in the rail opens New chat, New agent and New project", async () => {
    const { view, user } = draw("/");
    await user.click(await view.findByRole("button", { name: "Create" }));
    const chat = await view.findByRole("menuitem", { name: "New chat" });
    expect(chat.getAttribute("href")).toBe("/channel/new");
    expect(
      view.getByRole("menuitem", { name: "New agent" }).getAttribute("href"),
    ).toBe("/bots?new=true");
    const project = view.getByTestId("app-create-project");
    expect(project.textContent).toContain("New project");
    expect(project.textContent).not.toContain("Soon");
    expect(project.getAttribute("aria-disabled")).toBeNull();
    expect(project.getAttribute("href")).toBe("/projects?new=true");
  });

  test("without the Projects capability the + and the list keep coming soon", async () => {
    projectsEnabled = false;
    const { view, user } = draw("/");
    await user.click(await view.findByRole("button", { name: "Create" }));
    const project = view.getByTestId("app-create-project");
    expect(project.textContent).toContain("Soon");
    expect(project.getAttribute("aria-disabled")).toBe("true");
    expect(project.getAttribute("href")).toBeNull();
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    // No chevron: the row opens the panel and the list sits under it.
    expect(within(sidebar).queryByTestId("ws-projects-toggle")).toBeNull();
    expect(within(sidebar).getByTestId("app-projects-soon")).toBeTruthy();
    expect(
      within(sidebar).queryByText("Create your first project."),
    ).toBeNull();
    expect(
      requests.some((request) => request.path.startsWith("/api/projects")),
    ).toBe(false);
  });

  test("the sidebar is the places, the agents and the people, with no recent chats; the project list is behind its row's chevron (#300)", async () => {
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByText("Cass");
    expect(within(sidebar).queryByText("RECENT CHATS")).toBeNull();
    expect(within(sidebar).queryByTestId("app-thread")).toBeNull();
    expect(within(sidebar).queryByText("Planning the Lisbon trip")).toBeNull();
    // The places, drawn from the CEO's list: the ones with a page link to it, the rest say "Coming soon".
    const places = within(sidebar).getByRole("navigation", {
      name: "Workspace",
    });
    expect(
      within(places)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/",
      "/tasks/board",
      "/routines",
      "/calendar",
      "/library",
      "/knowledge",
      "/connections",
      "/projects",
      "/business",
    ]);
    // In the CEO's order, Home first and Calendar after Routines.
    expect(
      within(places)
        .getAllByRole("link")
        .concat(within(places).queryAllByRole("button"))
        .filter((row) => row.textContent)
        .sort((a, b) =>
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
            ? -1
            : 1,
        )
        .map((row) => row.textContent?.trim()),
    ).toEqual(
      expect.arrayContaining([
        "Home",
        "Tasks",
        "Routines",
        "Calendar",
        "Library",
        "Knowledge",
        "Connections",
        "Projects",
      ]),
    );
    // Business is always in the list (CEO, 09/12, #774): with no area it opens the closed page that
    // leads to the implementation offer, so it is drawn even when the workspace configures none.
    expect(within(sidebar).getByText("Business")).toBeTruthy();
    // #692 etapa 2: Projects starts folded; its chevron opens the recent list under the row.
    expect(within(sidebar).queryByTestId("ws-projects-nav")).toBeNull();
    const projectsToggle = within(sidebar).getByTestId("ws-projects-toggle");
    expect(projectsToggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(projectsToggle);
    expect(within(sidebar).getByTestId("ws-projects-nav")).toBeTruthy();
    expect(within(sidebar).getByText("See all (0)")).toBeTruthy();
  });

  test("an agent's menu unfolds its conversations and folds them again", async () => {
    const { view, user } = draw("/");
    await user.click(
      await view.findByRole("button", { name: "Options for Brook" }),
    );
    await user.click(
      await view.findByRole("menuitem", { name: "Show conversations" }),
    );
    expect(await view.findByText("Planning the Lisbon trip")).toBeTruthy();
    await user.click(
      await view.findByRole("button", { name: "Options for Brook" }),
    );
    await user.click(
      await view.findByRole("menuitem", { name: "Hide conversations" }),
    );
    await waitFor(() =>
      expect(view.queryByText("Planning the Lisbon trip")).toBeNull(),
    );
  });

  test("every OpenBot surface is reachable from the frame", async () => {
    const { view, user } = draw("/");
    await view.findByText("Cass");
    // The list holds agents, not conversations: each agent unfolds its own.
    await user.click(view.getByRole("button", { name: "Options for Brook" }));
    await user.click(
      await view.findByRole("menuitem", { name: "Show conversations" }),
    );
    await view.findByText("Planning the Lisbon trip");
    await user.click(view.getByRole("button", { name: "Create" }));
    await view.findByRole("menuitem", { name: "New chat" });
    let links = hrefs(view.baseElement as HTMLElement);
    for (const href of [
      "/", // the workspace
      "/channel/new", // new chat, from the + menu
      "/channel/trip", // a conversation with one agent
      "/bots?new=true", // creating an agent; the Agents page itself is in the account menu (below)
      "/tasks/board",
      "/routines",
      "/calendar",
      "/library", // Library
      "/knowledge", // Knowledge
      "/connections", // Connections
      "/projects",
      "/settings", // the footer: the skin picker, approvals and reachability
    ]) {
      expect(links).toContain(href);
    }
    // Each agent's own pages are an item in its row's menu, so that menu is opened to find one.
    await user.click(view.getByRole("button", { name: "Options for Ada" }));
    await view.findByRole("menuitem", { name: "Open Ada's settings" });
    links = hrefs(view.baseElement as HTMLElement);
    expect(links).toContain("/bots/ada");
    // Admin is offered only to the people the server lets in.
    expect(links).not.toContain("/admin");
    // What the reference has no row for is in the account menu at the foot: Skills, All agents, sign out.
    await user.click(await view.findByRole("button", { name: "Account" }));
    expect(
      (await view.findByRole("menuitem", { name: "Skills" })).getAttribute(
        "href",
      ),
    ).toBe("/skills");
    expect(
      await view.findByRole("menuitem", { name: /Sign out/ }),
    ).toBeTruthy();
  });

  test("on a phone the sidebar is a drawer, and it is the desktop sidebar: the same places, spaces, agents, people and account (#300)", async () => {
    const viewport = (
      window as unknown as {
        happyDOM: {
          setViewport: (size: { width: number; height: number }) => void;
        };
      }
    ).happyDOM;
    viewport.setViewport({ width: 390, height: 844 });
    try {
      const { view, user } = draw("/");
      const menu = await view.findByRole("button", { name: "Open navigation" });
      // The drawer is shut until asked for, so the page has the screen.
      expect(view.queryByTestId("ws-sidebar")).toBeNull();
      await user.click(menu);
      const drawer = await view.findByRole("dialog");
      await within(drawer).findByText("Brook");
      // The top: the workspace, the bell and the search.
      expect(within(drawer).getByTestId("ws-workspace")).toBeTruthy();
      expect(within(drawer).getByTestId("ws-notifications")).toBeTruthy();
      expect(within(drawer).getByTestId("app-search-trigger")).toBeTruthy();
      // The places of the desktop list, in its order, from the one list.
      const places = within(drawer).getByRole("navigation", {
        name: "Workspace",
      });
      expect(
        within(places)
          .getAllByRole("link")
          .map((link) => link.getAttribute("href")),
      ).toEqual([
        "/",
        "/tasks/board",
        "/routines",
        "/calendar",
        "/library",
        "/knowledge",
        "/connections",
        "/projects",
        "/business",
      ]);
      // CHAT, its one list (agents by default), the people and the account at the foot.
      expect(within(drawer).getByTestId("ws-chat")).toBeTruthy();
      expect(within(drawer).getByTestId("ws-agents")).toBeTruthy();
      expect(within(drawer).getByTestId("ws-footer")).toBeTruthy();
      await user.click(within(drawer).getByTestId("ws-account"));
      expect(
        await view
          .findByRole("button", { name: "Sign out" })
          .catch(() => view.findByRole("menuitem", { name: "Sign out" })),
      ).toBeTruthy();
      expect(within(drawer).queryByText("New chat")).toBeNull();
    } finally {
      viewport.setViewport({ width: 1024, height: 768 });
    }
  });

  test("the phone drawer lights Home only on its own page", async () => {
    const viewport = (
      window as unknown as {
        happyDOM: {
          setViewport: (size: { width: number; height: number }) => void;
        };
      }
    ).happyDOM;
    viewport.setViewport({ width: 390, height: 844 });
    try {
      for (const [path, lit] of [
        ["/", true],
        ["/bots", false],
      ] as const) {
        const { view, user } = draw(path);
        await user.click(
          await view.findByRole("button", { name: "Open navigation" }),
        );
        const drawer = await view.findByRole("dialog");
        await within(drawer).findByText("Brook");
        const home = within(drawer).getByRole("link", { name: "Home" });
        expect(home.getAttribute("aria-current")).toBe(lit ? "page" : null);
        view.unmount();
      }
    } finally {
      viewport.setViewport({ width: 1024, height: 768 });
    }
  });

  test("the top bar's sidebar toggle flips its icon when the column closes and opens", async () => {
    const { view, user } = draw("/");
    const hide = await view.findByRole("button", { name: "Hide navigation" });
    const open = glyphOf(hide);
    expect(open).not.toBe("");
    await user.click(hide);
    const show = await view.findByRole("button", { name: "Show navigation" });
    const closed = glyphOf(show);
    // A panel closing and a panel opening are two drawings, not one label changed.
    expect(closed).not.toBe("");
    expect(closed).not.toBe(open);
    await user.click(show);
    expect(
      glyphOf(await view.findByRole("button", { name: "Hide navigation" })),
    ).toBe(open);
  });

  test("one sidebar replaces the rail: the workspace, its places, CHAT and AGENTS in one column, with the + beside AGENTS (#300)", async () => {
    const { view } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    // No icon strip any more.
    expect(
      view.queryByRole("navigation", { name: "Workspace navigation" }),
    ).toBeNull();
    expect(view.queryByTestId("app-rail-logo")).toBeNull();
    /*
     * The workspace at the top: its home link, the Servers menu where a switcher that went nowhere
     * used to sit (#387, web included), and the collapse button.
     */
    expect(
      within(sidebar)
        .getByRole("link", { name: `${appConfig.brand.productName} home` })
        .getAttribute("href"),
    ).toBe("/");
    expect(within(sidebar).getByTestId("ws-servers")).toBeTruthy();
    expect(
      within(sidebar).getByRole("button", { name: "Hide navigation" }),
    ).toBeTruthy();
    // CHAT is the list's header now: its two segments choose the agents or the spaces below.
    expect(within(sidebar).getByTestId("ws-chat").textContent).toContain(
      "Chat",
    );
    const segments = within(sidebar).getByRole("group", { name: "Chat" });
    expect(
      within(segments)
        .getAllByRole("button")
        .map((tab) => tab.textContent),
    ).toEqual(["Agents", "Spaces"]);
    // The + is in the CHAT header, and the foot has the person, the theme and Settings.
    expect(
      within(sidebar).getByRole("button", { name: "Create" }),
    ).toBeTruthy();
    expect(
      within(sidebar)
        .getByRole("link", { name: "Settings" })
        .getAttribute("href"),
    ).toBe("/settings");
    // The top bar draws the button that brings the sidebar back only while it is away.
    expect(view.queryByRole("button", { name: "Show navigation" })).toBeNull();
  });

  test("hiding the navigation eases its width instead of cutting it, and a closed sidebar is inert (#361)", async () => {
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    // The edge moves over 200ms, and not at all for a person who asked for less motion.
    expect(sidebar.className).toContain("transition-[width]");
    expect(sidebar.className).toContain("duration-200");
    expect(sidebar.className).toContain("motion-reduce:transition-none");
    expect(sidebar.hasAttribute("hidden")).toBe(false);
    expect(sidebar.hasAttribute("inert")).toBe(false);
    expect(sidebar.className).toContain("w-[248px]");
    await user.click(
      within(sidebar).getByRole("button", { name: "Hide navigation" }),
    );
    // Still in the page so the width can ease to 0; out of the tab order and the reading order.
    const closed = view.container.querySelector("#app-sidebar-nav");
    expect(closed?.hasAttribute("hidden")).toBe(false);
    expect(closed?.hasAttribute("inert")).toBe(true);
    expect(closed?.className).toContain("w-0");
    // The way back is in the tab strip, and closing adds no row of its own (#361 r2): the page
    // would have moved down by the height of that bar.
    const show = await view.findByRole("button", { name: "Show navigation" });
    expect(show.closest('[data-testid="tabs-bar"]')).not.toBeNull();
    expect(view.container.querySelector('[data-slot="phone-bar"]')).toBeNull();
    await user.click(show);
    expect(view.container.querySelector('[data-slot="phone-bar"]')).toBeNull();
    const open = view.container.querySelector("#app-sidebar-nav");
    expect(open?.hasAttribute("inert")).toBe(false);
    expect(open?.className).toContain("w-[248px]");
  });

  test("the place you are on is lit in the sidebar, and says so to a screen reader (#300)", async () => {
    const { view } = draw("/projects");
    const places = await view.findByRole("navigation", { name: "Workspace" });
    const current = within(places)
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page");
    // One place only, and it is Projects.
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("href")).toBe("/projects");
    expect(current[0]?.className).toContain("bg-(--bg-selected)");
  });

  test("the conversation's bar reads: the model, then the panel, then More (CEO, 15/11)", async () => {
    const { view } = draw("/channel/trip");
    const panel = await view.findByRole("button", { name: "Show panel" });
    const more = await view.findByRole("button", { name: /More options for/ });
    const model = view.container.querySelector(
      '[data-slot="conversation-header-end"]',
    );
    expect(model).toBeTruthy();
    const comesBefore = (first: Element, second: Element) =>
      Boolean(
        first.compareDocumentPosition(second) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
    expect(comesBefore(model as Element, panel)).toBe(true);
    expect(comesBefore(panel, more)).toBe(true);
  });

  test("the panel button is the icon alone, with a tip that says what it does", async () => {
    const { view, user } = draw("/channel/trip");
    const panel = await view.findByRole("button", { name: "Show panel" });
    // No word beside the glyph: the name is for the screen reader and the tip.
    expect(panel.textContent?.trim()).toBe("");
    expect(view.queryByText("Panel")).toBeNull();
    // A tip is wired to it, and it is drawn for sight alone (the name above is what is announced).
    expect(panel.getAttribute("data-slot")).toBe("tooltip-trigger");
    await user.hover(panel);
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=tooltip-content]")?.textContent,
      ).toBe("Show panel"),
    );
  });

  describe("the search window (CEO, 15/11)", () => {
    const open = async (
      view: ReturnType<typeof draw>["view"],
      user: ReturnType<typeof draw>["user"],
    ) => {
      await user.click(await view.findByTestId("app-search-trigger"));
      return view.findByRole("dialog");
    };

    test("the bar at the top of the second column opens it, with the field focused and the agents listed", async () => {
      const { view, user } = draw("/");
      const dialog = await open(view, user);
      const field = within(dialog).getByRole("combobox");
      await waitFor(() => expect(document.activeElement).toBe(field));
      // Nothing typed: every Bot is there to pick, pinned first, as the sidebar lists them.
      await waitFor(() =>
        expect(
          within(dialog)
            .getAllByTestId("app-search-result")
            .map((row) => row.querySelector("span.font-medium")?.textContent),
        ).toEqual(expect.arrayContaining(["Brook", "Ada", "Cass"])),
      );
    });

    test("the shortcut opens it from anywhere, and Esc closes it", async () => {
      const { view, user } = draw("/");
      await view.findByTestId("app-search-trigger");
      expect(view.queryByRole("dialog")).toBeNull();
      // The combo is Cmd+K on a Mac and Ctrl+K elsewhere; press whichever this keyboard has.
      const onMac = formatHotkey(getHotkey("search").combo)[0] === "⌘";
      fireEvent.keyDown(window, { key: "k", metaKey: onMac, ctrlKey: !onMac });
      const dialog = await view.findByRole("dialog");
      expect(within(dialog).getByRole("combobox")).toBeTruthy();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    });

    test("typing narrows the list, accents and case aside, and says so when nothing matches", async () => {
      const { view, user } = draw("/");
      const dialog = await open(view, user);
      await user.type(within(dialog).getByRole("combobox"), "LISBON");
      await waitFor(() =>
        expect(within(dialog).getAllByTestId("app-search-result")).toHaveLength(
          1,
        ),
      );
      expect(
        within(dialog).getByTestId("app-search-result").textContent,
      ).toContain("Planning the Lisbon trip");
      await user.clear(within(dialog).getByRole("combobox"));
      await user.type(within(dialog).getByRole("combobox"), "zzzz");
      expect((await within(dialog).findByRole("status")).textContent).toBe(
        "No results for “zzzz”",
      );
    });

    test("the arrows move the highlight, and Enter opens it and closes the window", async () => {
      const { view, router, user } = draw("/");
      const dialog = await open(view, user);
      const field = within(dialog).getByRole("combobox");
      await user.type(field, "brook");
      // Brook the Bot first (it opens where its last conversation left off), then the group they are in.
      await waitFor(() =>
        expect(
          within(dialog).getAllByTestId("app-search-result").length,
        ).toBeGreaterThan(1),
      );
      const options = () => within(dialog).getAllByTestId("app-search-result");
      expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
      expect(field.getAttribute("aria-activedescendant")).toBe(
        options()[0]?.id,
      );
      await user.keyboard("{ArrowDown}");
      expect(options()[1]?.getAttribute("aria-selected")).toBe("true");
      expect(field.getAttribute("aria-activedescendant")).toBe(
        options()[1]?.id,
      );
      await user.keyboard("{ArrowUp}");
      await user.keyboard("{Enter}");
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/channel/trip"),
      );
      await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    });

    test("Tab walks the tabs, and a tab keeps to its own kind", async () => {
      const { view, user } = draw("/");
      const dialog = await open(view, user);
      const tabs = () => within(dialog).getAllByRole("tab");
      expect(tabs().map((tab) => tab.textContent)).toEqual([
        "All",
        "Agents",
        "Conversations",
        "Messages",
        "Files",
        "Routines",
        "Memories",
        "Projects",
      ]);
      expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
      await user.keyboard("{Tab}");
      expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
      // On the Bots tab no conversation is listed.
      await waitFor(() =>
        expect(
          within(dialog)
            .getAllByTestId("app-search-result")
            .every((row) => !row.textContent?.includes("Lisbon")),
        ).toBe(true),
      );
      await user.keyboard("{Shift>}{Tab}{/Shift}");
      expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
      // Focus never left the field: the one control the keyboard needs.
      expect(document.activeElement).toBe(within(dialog).getByRole("combobox"));
    });

    test("without projects on the deployment there is no Projects tab", async () => {
      projectsEnabled = false;
      const { view, user } = draw("/");
      const dialog = await open(view, user);
      expect(
        within(dialog)
          .getAllByRole("tab")
          .map((tab) => tab.textContent),
      ).toEqual([
        "All",
        "Agents",
        "Conversations",
        "Messages",
        "Files",
        "Routines",
        "Memories",
      ]);
    });
  });

  test("the frame's chrome is marked, so reduced motion can still it", async () => {
    const { view } = draw("/");
    await view.findByRole("navigation", { name: "Your agents" });
    const chrome = [view.getByRole("complementary", { name: "Sidebar" })];
    // #333: Home has no bar, so there is no breadcrumb to mark there; a sub-page still does.
    const breadcrumb = view.queryByRole("navigation", { name: "Breadcrumb" });
    if (breadcrumb) chrome.push(breadcrumb.closest("header") as HTMLElement);
    for (const element of chrome)
      expect(element?.hasAttribute("data-app-chrome")).toBe(true);
  });

  test.each([
    ["a member", person],
    ["an admin", admin],
  ])(
    "the sidebar draws OpenBot's own destinations for %s (#300)",
    async (_who, signedIn) => {
      actor = signedIn;
      const { view, user } = draw("/");
      const sidebar = await view.findByRole("complementary", {
        name: "Sidebar",
      });
      await waitFor(() =>
        expect(
          within(sidebar).queryByRole("link", { name: "Settings" }),
        ).toBeTruthy(),
      );
      // Admin has no entry of its own: the company's pages are in Settings, for an admin.
      expect(within(sidebar).queryByRole("link", { name: "Admin" })).toBeNull();
      // Every destination of the shared list has a place: a row of the places (Tasks, Routines, Files,
      // Plugins), the foot (Settings), or the account menu (Agents, Skills).
      const expected = navigationFor(signedIn.role).filter(isNavigationLink);
      const places = new Set(hrefs(sidebar));
      // #333: Plugins opens Connections for everybody; the company's apps page is reached from
      // there, not from the sidebar row.
      for (const item of expected.filter(
        (entry) => entry.id !== "bots" && entry.id !== "skills",
      ))
        expect(places).toContain(item.to);
      await user.click(
        within(sidebar).getByRole("button", { name: "Account" }),
      );
      const menu = await view.findByRole("menu");
      for (const item of expected.filter(
        (entry) => entry.id === "bots" || entry.id === "skills",
      ))
        expect(
          within(menu)
            .getAllByRole("menuitem")
            .find((row) => row.getAttribute("href") === item.to),
        ).toBeTruthy();
      // The old skin screens are gone from the frame.
      expect(places).not.toContain("/s/routines");
      expect(places).not.toContain("/s/memories");
    },
  );

  test("an administrator reaches the company's pages through Settings, not a separate Admin", async () => {
    actor = admin;
    const { view } = draw("/");
    await waitFor(() => expect(hrefs(view.container)).toContain("/settings"));
    expect(hrefs(view.container)).not.toContain("/admin");
  });

  test.each([
    "/",
    "/channel/trip",
    "/group/standup",
    "/bots/ada/setup",
    "/s/routines",
    "/connections",
  ])(
    "Settings is reachable on %s, even when nothing else loads",
    async (path) => {
      agentsFail = true;
      channels = [];
      const { view } = draw(path);
      await view.findByText(/OpenBot (page|home)/);
      const settings = view
        .getAllByRole("link")
        .filter((link) => link.getAttribute("href") === "/settings");
      // At the foot of the sidebar only: it is there on every page.
      expect(settings.length).toBe(1);
      expect(
        within(view.getByRole("complementary", { name: "Sidebar" }))
          .getByRole("link", { name: "Settings" })
          .getAttribute("href"),
      ).toBe("/settings");
    },
  );

  test("a server that answers 503 twice and then recovers shows the agents with no reload (#419)", async () => {
    // Real waits are 1 s, 2 s, 4 s...; the shape is what is under test, not the clock.
    queryClient.setQueryDefaults(["agents"], { retryDelay: 5 });
    agentsStatuses = [503, 503];
    const { view } = draw("/");
    // While it retries the list is a loading state, never the error.
    expect(view.queryByText(/Couldn't load your agents/)).toBeNull();
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await within(list).findByText("Ada");
    expect(view.queryByText(/Couldn't load your agents/)).toBeNull();
    expect(
      requests.filter((r) => r.method === "GET" && r.path === "/api/agents"),
    ).toHaveLength(3);
  });

  test("when the error stays, the sidebar offers Retry and it asks again without a reload (#419)", async () => {
    queryClient.setQueryDefaults(["agents"], { retryDelay: 5 });
    // More failures than the app retries: 1 try + 5 retries.
    agentsStatuses = [503, 503, 503, 503, 503, 503];
    const { view, user } = draw("/");
    const alert = await view.findByText("Couldn't load your agents.");
    expect(alert).toBeTruthy();
    const retry = within(view.getByTestId("load-state-error")).getByRole(
      "button",
      { name: "Retry" },
    );
    // The server is back now.
    await user.click(retry);
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await within(list).findByText("Ada");
    expect(view.queryByTestId("load-state-error")).toBeNull();
  });

  test("Mark all as read shows only while something is unread, clears the dot at once and sends one request (#461)", async () => {
    attentionBots = [
      {
        agentId: "ada",
        name: "Ada",
        questions: 0,
        approvals: 0,
        handoffs: 0,
        unread: 2,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
      },
    ];
    const { view, user } = draw("/");
    const action = await view.findByTestId("ws-mark-all-read");
    expect(action.textContent).toBe("Read all");
    expect(action.getAttribute("aria-label")).toBe(
      "Mark all conversations as read",
    );
    await user.click(action);
    await waitFor(() =>
      expect(view.queryByTestId("ws-mark-all-read")).toBeNull(),
    );
    expect(
      requests.filter(
        (r) => r.method === "PUT" && r.path === "/api/channels/read-all",
      ),
    ).toHaveLength(1);
  });

  test("Mark all as read is not offered when every conversation is read (#461)", async () => {
    channels = channels.map((item) => ({
      ...item,
      lastReadAt: "2026-10-21T00:00:00.000Z" as unknown as null,
    }));
    const { view } = draw("/");
    await view.findByRole("navigation", { name: "Your agents" });
    expect(view.queryByTestId("ws-mark-all-read")).toBeNull();
  });

  test("on a conversation, the computer toggle opens the conversation's own computer pane", async () => {
    const { view, router, user } = draw("/channel/trip");
    // One button for the whole panel, which opens on Activity until the person has used another tab.
    const toggle = await view.findByRole("button", { name: "Show panel" });
    await user.click(toggle);
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        watch: true,
        panel: "activity",
      }),
    );
    // No second screen: the frame's own pane stays shut where the page has one.
    expect(view.queryByTestId("app-computer-pane")).toBeNull();
    await user.click(await view.findByRole("button", { name: "Hide panel" }));
    await waitFor(() =>
      expect(
        (router.state.location.search as { watch?: boolean }).watch,
      ).toBeUndefined(),
    );
  });

  test("one trail format: Agents › Cass › Access, links above the page, and only the parent on a phone", async () => {
    const { view } = draw("/bots/cass/access");
    const trail = await view.findByRole("navigation", { name: "Breadcrumb" });
    await waitFor(() =>
      expect(trail.querySelector("strong")?.textContent).toBe("Access"),
    );
    const links = [...trail.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/bots",
      "/bots/cass",
    ]);
    // The separator is the chevron everywhere, never a slash.
    expect(trail.textContent).not.toContain("/");
    expect(trail.querySelectorAll("svg").length).toBeGreaterThanOrEqual(3);
    // On a phone only "‹ parent" shows: the Cass link, with the chevron-left, and nothing else.
    const phone = [...trail.children].filter(
      (node) => !node.classList.contains("max-md:hidden"),
    );
    expect(phone.map((node) => node.textContent)).toEqual(["Cass"]);
  });

  test("outside a conversation the top bar offers no computer", async () => {
    const { view } = draw("/bots/cass");
    await waitFor(() =>
      expect(view.getByTestId("app-crumb").textContent).toBe("Cass"),
    );
    // The computer lives in the conversation's Panel; a Bot page has no conversation to show.
    expect(
      view.queryByRole("button", { name: /Show computer|Show panel/ }),
    ).toBeNull();
    expect(view.queryByTestId("app-computer-pane")).toBeNull();
  });

  test("the agent on screen can be paused and resumed from the top bar's More menu", async () => {
    const { view, user } = draw("/channel/new?agent=ada");
    // Pause is not a one-click button beside everyday controls: it sits in More, with its consequence.
    await user.click(
      await view.findByRole("button", { name: "More options for Ada" }),
    );
    await user.click(await view.findByRole("menuitem", { name: /Pause Ada/ }));
    // The bar says the Bot is paused, and More now offers Resume.
    expect(await view.findByText("Paused")).toBeTruthy();
    await user.click(
      await view.findByRole("button", { name: "More options for Ada" }),
    );
    expect(
      await view.findByRole("menuitem", { name: /Resume Ada/ }),
    ).toBeTruthy();
    expect(requests).toContainEqual({
      method: "POST",
      path: "/api/bots/ada/pause",
    });
    // A page about no one Bot offers no pause, since there would be nothing to say it applies to.
    cleanup();
    const elsewhere = draw("/connections");
    await elsewhere.view.findByText("OpenBot page");
    expect(
      elsewhere.view.queryByRole("button", { name: /^More options for / }),
    ).toBeNull();
  });
});

describe("The app's screens", () => {
  test("Routines is the routines list under the page's heading", async () => {
    const Screen = RoutinesPage;
    const view = render(
      <QueryClientProvider client={queryClient}>
        <Screen />
      </QueryClientProvider>,
    );
    expect(view.getByRole("heading", { name: "Routines" })).toBeTruthy();
    expect(await view.findByText("No routines yet")).toBeTruthy();
  });

  /*
   * The CEO's report: among the destinations, Routines was the only one drawn without its mark
   * beside the name. The skin has its own Routines screen (`/s/routines`, where the rail goes), and
   * this heading is the one place a destination names itself, so it carries the same icon the
   * navigation list gives that destination — not a second drawing of its own.
   */
  test("a destination's name is for the screen reader, and the page opens on its compact line", async () => {
    const Screen = RoutinesPage;
    const view = render(
      <QueryClientProvider client={queryClient}>
        <Screen />
      </QueryClientProvider>,
    );
    const heading = await view.findByRole("heading", { name: "Routines" });
    const header = heading.closest("[data-slot=page-header]");
    // #333: no visible title block; the tab strip names the page and this heading serves a reader.
    expect(header?.className).toContain("sr-only");
    expect(glyphOf(heading)).toBe("");
  });

  test("Memories lives in Knowledge, and the old address only forwards there", async () => {
    // The address the app carried while it had more than one look: a bookmark still lands where
    // memory is, and an address nobody knows goes home rather than to an empty page.
    expect(oldScreenDestination("memories")).toBe("/knowledge/memory");
    expect(oldScreenDestination("routines")).toBe("/routines");
    expect(oldScreenDestination("something-removed")).toBe("/");
  });
});

/** Sidebar destinations are the same in both editions; memory lives under Knowledge (#547). */
describe("The app in the personal edition", () => {
  test("has no Memories row, in either edition", async () => {
    edition = "personal";
    const { view } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByRole("link", { name: "Routines" });
    // Nobody has one any more: memory is Knowledge's first tab, not a destination of the sidebar.
    await waitFor(() =>
      expect(
        within(sidebar).queryByRole("link", { name: "Memories" }),
      ).toBeNull(),
    );
    expect(hrefs(view.container)).not.toContain("/s/memories");
    expect(requests.some((request) => request.path === "/api/memory")).toBe(
      false,
    );
  });

  test("sends the old Memories address to Knowledge, where memory lives", async () => {
    edition = "personal";
    // The forwarding is the same address for both editions, and the page behind it answers in the
    // personal edition too (#547); the test above holds the sidebar to the same shape.
    expect(oldScreenDestination("memories")).toBe("/knowledge/memory");
    const { view } = draw("/routines");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByRole("link", { name: "Routines" });
    expect(
      within(sidebar).queryByRole("link", { name: "Memories" }),
    ).toBeNull();
  });
});

/**
 * The look is the app's, never its identity: whatever a person reads as the product is the
 * deployment's own name from `brand.yaml`, and every Bot wears OpenBot's own avatar.
 */
describe("The app wears the deployment's brand", () => {
  /** What the drawing of one avatar looks like, without the ids React gives each instance. */
  const drawing = (root: Element | null) =>
    (root?.querySelector("svg")?.outerHTML ?? "").replace(/_r_[\w]+_/g, "");

  test("the frame names the product from brand.yaml and never names a look", async () => {
    const { view } = draw("/channel/new?agent=ada");
    await view.findByRole("navigation", { name: "Your agents" });
    await view.findByRole("heading", { name: "Ada" });
    const productName = appConfig.brand.productName;
    // The workspace row at the top is the product's name and its mark, and its link names the product.
    const workspace = view.getByTestId("ws-workspace");
    expect(workspace.textContent).toContain(productName);
    expect(workspace.getAttribute("aria-label")).toBe(`${productName} home`);
    expect(
      view.getAllByRole("link", { name: `${productName} home` }).length,
    ).toBe(1);
    const read = [
      view.container.textContent ?? "",
      ...[...view.container.querySelectorAll("[aria-label],[title],[alt]")].map(
        (element) =>
          [
            element.getAttribute("aria-label"),
            element.getAttribute("title"),
            element.getAttribute("alt"),
          ].join(" "),
      ),
    ].join(" ");
    // The frame is the header and the sidebars; the page between them is a stub saying "OpenBot page".
    const chrome = view.container.querySelectorAll("header, aside, nav");
    expect(chrome.length).toBeGreaterThan(0);
    for (const part of chrome) expect(upstreamNameOnScreen(part)).toEqual([]);
    expect(read).not.toMatch(/\bDots?\b/);
    // Section labels are sentence case, as Settings' menu is, not capitals.
    expect(view.queryByText("BOTS")).toBeNull();
    // The section's heading is the search bar now (CEO, 15/11), so the name lives on the section itself.
    expect(view.getByRole("region", { name: "Agents" })).toBeTruthy();
    // No plush, no monogram: nothing of another product's identity is drawn.
    expect(view.container.querySelector('img[src*="/skins/"]')).toBeNull();
  });

  test("every agent wears its Turno face, drawn from its avatarSeed", async () => {
    const { view } = draw("/channel/new?agent=ada");
    const list = await view.findByRole("navigation", { name: "Your agents" });
    await waitFor(() =>
      expect(within(list).getAllByTestId("app-bot")).toHaveLength(3),
    );
    await view.findByRole("heading", { name: "Ada" });
    const persona = view.container.querySelector("[data-app-persona]");
    for (const bot of bots) {
      const reference = render(
        <BotTurnoFace
          decorative
          name={bot.name}
          seed={bot.avatarSeed}
          size={26}
        />,
      );
      const row = within(list).getByText(bot.name).closest("a");
      // Decoration: the row beside it names the Bot, so the drawing is hidden from readers.
      expect(row?.querySelector("svg")).toBeTruthy();
      expect(row?.querySelector("[role='img']")).toBeNull();
      expect(drawing(row)).toBe(drawing(reference.container));
      // Drawn from the seed, not the id: the id would be a different Bot's face.
      const fromId = render(
        <BotTurnoFace decorative name={bot.name} seed={bot.id} size={26} />,
      );
      expect(drawing(row)).not.toBe(drawing(fromId.container));
      reference.unmount();
      fromId.unmount();
    }
    const ada = render(
      <BotTurnoFace decorative name="Ada" seed="seed-ada" size={64} />,
    );
    expect(drawing(persona)).toBe(drawing(ada.container));
  });
});

/**
 * UI-V2 (#300): the pieces of the single sidebar that the CEO's reference draws and the old frame did
 * not: the people of the workspace, the four views of CHAT, and an agents' list of ONE height.
 */
describe("UI-V2 workspace sidebar (#300)", () => {
  const someone = (
    id: string,
    name: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    email: `${id}@example.test`,
    name,
    image: null,
    role: "user",
    providers: [],
    lastSignedInAt: new Date(Date.now() - 14 * 86_400_000).toISOString(),
    revoked: false,
    configuredAdmin: false,
    ...extra,
  });

  test("an administrator sees the workspace's people, without themselves or anybody removed; a member sees no section and asks for no list", async () => {
    actor = admin;
    peopleList = [
      someone("ola", "Ola Self", { role: "admin" }),
      someone("jamie", "Jamie Lee"),
      someone("alex", "Alex Rivera", { role: "admin" }),
      someone("gone", "Gone Person", { revoked: true }),
    ];
    const { view } = draw("/");
    const people = await view.findByTestId("ws-people");
    const rows = within(people).getAllByTestId("ws-person");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Jamie Lee"),
      expect.stringContaining("Alex Rivera"),
    ]);
    // Role and how long ago they came in, as the reference's PEOPLE draws them.
    // The usual role is not said: only an Admin is marked, so the name keeps the room.
    expect(rows[0]?.textContent).not.toContain("Member");
    expect(rows[0]?.textContent).toContain("2w");
    expect(rows[1]?.textContent).toContain("Admin");
    cleanup();
    queryClient.clear();

    actor = person;
    requests.length = 0;
    const member = draw("/");
    await member.view.findByRole("navigation", { name: "Your agents" });
    expect(member.view.queryByTestId("ws-people")).toBeNull();
    // Only an administrator may read the list, so nobody else asks for it.
    expect(
      requests.some((request) => request.path.startsWith("/api/admin/people")),
    ).toBe(false);
  });

  test("the two CHAT segments swap one list: the agents, or the spaces they share (#324)", async () => {
    channels = [
      ...channels,
      channel("fix-login", ["ada"], { summary: "Fix the login", task: true }),
    ];
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByText("Cass");
    // Agents is the default: the roster is one list, and Spaces is not stacked above it.
    expect(within(sidebar).getByTestId("ws-agent-list")).toBeTruthy();
    expect(within(sidebar).queryByTestId("ws-spaces")).toBeNull();
    const choose = async (name: string) => {
      await user.click(within(sidebar).getByRole("button", { name }));
    };
    await choose("Spaces");
    const spaces = await within(sidebar).findByTestId("ws-spaces");
    // A space is a conversation with more than one agent; the one-to-one chat is not one.
    expect(within(spaces).getByText("Monday standup")).toBeTruthy();
    expect(within(spaces).queryByText("Planning the Lisbon trip")).toBeNull();
    expect(within(sidebar).queryByTestId("ws-agent-list")).toBeNull();
    // The way back to the agents is the other segment.
    await choose("Agents");
    expect(await within(sidebar).findByText("Cass")).toBeTruthy();
    expect(within(sidebar).queryByTestId("ws-spaces")).toBeNull();
  });

  test("the agent list scrolls inside its own space; the places, People and the account stay put", async () => {
    for (const count of [3, 12, 40]) {
      bots = Array.from({ length: count }, (_, index) =>
        profile(`a${index}`, `Agent ${index}`),
      );
      const { view } = draw("/");
      const list = await view.findByTestId("ws-agent-list");
      await waitFor(() =>
        expect(within(list).getAllByTestId("app-bot")).toHaveLength(count),
      );
      // #324: the list is the scroller, not the middle that also held the spaces.
      expect(list.className).toContain("overflow-y-auto");
      const middle = view.getByTestId("ws-middle");
      expect(middle.contains(list)).toBe(true);
      // The places are above the area, in the same column; People and the account are below it.
      const column = view.getByTestId("ws-scroll");
      const places = within(column).getByRole("navigation", {
        name: "Workspace",
      });
      expect(middle.contains(places)).toBe(false);
      expect(column.contains(places)).toBe(true);
      expect(column.contains(view.getByTestId("ws-footer"))).toBe(false);
      expect(
        view.getByTestId("ws-sidebar").contains(view.getByTestId("ws-footer")),
      ).toBe(true);
      view.unmount();
      cleanup();
      // Each pass serves a different list from the same mocks: start it from an empty cache (#401).
      queryClient.clear();
    }
  });

  test("the list fades on an edge only while there is more that way, and a drag near an edge scrolls it", async () => {
    bots = Array.from({ length: 12 }, (_, index) =>
      profile(`a${index}`, `Agent ${index}`),
    );
    const { view } = draw("/");
    const list = (await view.findByTestId("ws-agent-list")) as HTMLElement;
    await waitFor(() =>
      expect(within(list).getAllByTestId("app-bot")).toHaveLength(12),
    );
    const box = list;
    // happy-dom has no layout: say how tall the content and the box are, and scroll.
    let scrollTop = 0;
    Object.defineProperty(box, "scrollHeight", {
      configurable: true,
      value: 372,
    });
    Object.defineProperty(box, "clientHeight", {
      configurable: true,
      value: 148,
    });
    Object.defineProperty(box, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(248, value));
      },
    });
    box.getBoundingClientRect = () =>
      ({
        top: 100,
        bottom: 224,
        left: 0,
        right: 215,
        width: 215,
        height: 124,
      }) as DOMRect;
    await act(async () => {
      box.dispatchEvent(new Event("scroll"));
    });
    // At the top, with more below: a fade below only.
    expect(list.hasAttribute("data-fade-bottom")).toBe(true);
    expect(list.hasAttribute("data-fade-top")).toBe(false);
    // Dragging near the bottom edge scrolls the box down, near the top edge up.
    await act(async () => {
      list.dispatchEvent(
        Object.assign(
          new Event("dragover", { bubbles: true, cancelable: true }),
          {
            clientY: 215,
          },
        ),
      );
    });
    expect(scrollTop).toBe(12);
    await act(async () => {
      box.dispatchEvent(new Event("scroll"));
    });
    expect(list.hasAttribute("data-fade-top")).toBe(true);
    await act(async () => {
      list.dispatchEvent(
        Object.assign(
          new Event("dragover", { bubbles: true, cancelable: true }),
          {
            clientY: 105,
          },
        ),
      );
    });
    expect(scrollTop).toBe(0);
    // At the very end there is nothing more below.
    scrollTop = 248;
    await act(async () => {
      box.dispatchEvent(new Event("scroll"));
    });
    expect(list.hasAttribute("data-fade-bottom")).toBe(false);
  });

  test("the agent on screen is scrolled into view in the list when the page opens", async () => {
    bots = Array.from({ length: 12 }, (_, index) =>
      profile(`a${index}`, `Agent ${index}`),
    );
    channels = [
      channel("deep", ["a9"], { summary: "Deep one", mainAgentId: "a9" }),
    ];
    const seen: Element[] = [];
    // Another test file may have put its own on HTMLElement, which would shadow Element's: both are taken.
    const originalRect = Element.prototype.getBoundingClientRect;
    const originalHtmlRect = HTMLElement.prototype.getBoundingClientRect;
    let scrolledBy = 0;
    const scrollTopOf = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollTop",
    );
    // happy-dom has no layout: the box is 124px tall at the top of the page and the agent on screen
    // sits far below it, outside.
    const layout = function (this: Element) {
      const at = (top: number, height: number) =>
        ({
          top,
          bottom: top + height,
          left: 0,
          right: 215,
          width: 215,
          height,
        }) as DOMRect;
      if (this.getAttribute("data-testid") === "ws-agent-list")
        return at(0, 124);
      if (this.getAttribute("aria-current") === "page") return at(400, 29);
      return at(0, 0);
    };
    Element.prototype.getBoundingClientRect = layout;
    HTMLElement.prototype.getBoundingClientRect = layout;
    try {
      const { view } = draw("/channel/deep");
      const box = (await view.findByTestId("ws-agent-list")) as HTMLElement;
      Object.defineProperty(box, "scrollHeight", {
        configurable: true,
        value: 600,
      });
      Object.defineProperty(box, "clientHeight", {
        configurable: true,
        value: 124,
      });
      Object.defineProperty(box, "scrollTop", {
        configurable: true,
        get: () => scrolledBy,
        set: (value: number) => {
          scrolledBy = value;
        },
      });
      await waitFor(
        () => expect(within(box).getAllByTestId("app-bot")).toHaveLength(12),
        { timeout: 5000 },
      );
      // The row sits at 400, outside the area (0 to 124): the area scrolls so the row is at its middle.
      await waitFor(() => expect(scrolledBy).toBeGreaterThan(250), {
        timeout: 5000,
      });
      expect(seen).toHaveLength(0);
    } finally {
      void scrollTopOf;
      Element.prototype.getBoundingClientRect = originalRect;
      HTMLElement.prototype.getBoundingClientRect = originalHtmlRect;
    }
  });

  test("the area opens at its top when the agent on screen is already whole in view, so no section title is cut", async () => {
    bots = Array.from({ length: 12 }, (_, index) =>
      profile(`a${index}`, `Agent ${index}`),
    );
    channels = [
      channel("deep", ["a9"], { summary: "Deep one", mainAgentId: "a9" }),
    ];
    const seen: Element[] = [];
    // Another test file may have put its own on HTMLElement, which would shadow Element's: both are taken.
    const originalRect = Element.prototype.getBoundingClientRect;
    const originalHtmlRect = HTMLElement.prototype.getBoundingClientRect;
    let scrolledBy = 0;
    const scrollTopOf = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollTop",
    );
    // happy-dom has no layout: the box is 124px tall at the top of the page and the agent on screen
    // sits far below it, outside.
    const layout = function (this: Element) {
      const at = (top: number, height: number) =>
        ({
          top,
          bottom: top + height,
          left: 0,
          right: 215,
          width: 215,
          height,
        }) as DOMRect;
      if (this.getAttribute("data-testid") === "ws-agent-list")
        return at(0, 124);
      if (this.getAttribute("aria-current") === "page") return at(50, 29);
      return at(0, 0);
    };
    Element.prototype.getBoundingClientRect = layout;
    HTMLElement.prototype.getBoundingClientRect = layout;
    try {
      const { view } = draw("/channel/deep");
      const box = (await view.findByTestId("ws-agent-list")) as HTMLElement;
      Object.defineProperty(box, "scrollHeight", {
        configurable: true,
        value: 600,
      });
      Object.defineProperty(box, "clientHeight", {
        configurable: true,
        value: 124,
      });
      Object.defineProperty(box, "scrollTop", {
        configurable: true,
        get: () => scrolledBy,
        set: (value: number) => {
          scrolledBy = value;
        },
      });
      await waitFor(
        () => expect(within(box).getAllByTestId("app-bot")).toHaveLength(12),
        { timeout: 5000 },
      );
      // The row sits at 50, whole inside the area (0 to 124, minus the title above and the fade below): it stays at the top.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(scrolledBy).toBe(0);
      expect(seen).toHaveLength(0);
    } finally {
      void scrollTopOf;
      Element.prototype.getBoundingClientRect = originalRect;
      HTMLElement.prototype.getBoundingClientRect = originalHtmlRect;
    }
  });
});

describe("UI-V2 workspace sidebar, the CEO's adjustments (#300)", () => {
  test("the top holds the workspace, then notifications and search; CHAT and AGENTS no longer repeat them", async () => {
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByText("Cass");
    const bell = within(sidebar).getByTestId("ws-notifications");
    expect(bell.getAttribute("aria-label")).toBe("Notifications");
    // One search button, in the top row, and it opens the search window.
    const search = within(sidebar).getAllByTestId("app-search-trigger");
    expect(search).toHaveLength(1);
    expect(
      within(
        sidebar.querySelector("[data-testid=ws-workspace]")
          ?.parentElement as HTMLElement,
      ).getAllByTestId("app-search-trigger"),
    ).toHaveLength(1);
    await user.click(search[0] as HTMLElement);
    expect(await view.findByRole("dialog")).toBeTruthy();
  });

  test("Spaces lists the group conversations with when they last moved, and the CHAT choice is remembered (#324)", async () => {
    window.localStorage.removeItem("ws-chat-view");
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await user.click(within(sidebar).getByRole("button", { name: "Spaces" }));
    const list = await within(sidebar).findByTestId("ws-spaces");
    const row = within(list).getByTestId("ws-space");
    expect(row.getAttribute("href")).toBe("/group/standup");
    expect(row.textContent).toContain("Monday standup");
    expect(
      within(sidebar).getByTestId("ws-new-space").getAttribute("href"),
    ).toBe("/channel/new");
    expect(window.localStorage.getItem("ws-chat-view")).toBe("spaces");
    // The choice is the one the next visit opens on.
    view.unmount();
    cleanup();
    const again = draw("/");
    const next = await again.view.findByRole("complementary", {
      name: "Sidebar",
    });
    expect(await within(next).findByTestId("ws-spaces")).toBeTruthy();
    window.localStorage.removeItem("ws-chat-view");
  });

  test("Business is drawn only when the workspace configures some", async () => {
    const list = workspaceSurfaces as Surface[];
    list.push({ id: "dash", label: "Dashboard", to: "/knowledge" });
    try {
      const { view } = draw("/");
      const sidebar = await view.findByRole("complementary", {
        name: "Sidebar",
      });
      const row = await within(sidebar).findByTestId("ws-business");
      expect(
        within(row)
          .getByRole("link", { name: "Business" })
          .getAttribute("href"),
      ).toBe("/business");
      // No chevron and no subitems: the Business page holds the areas.
      expect(within(row).queryByRole("button")).toBeNull();
      expect(within(row).queryByText("Dashboard")).toBeNull();
    } finally {
      list.length = 0;
    }
  });
});

describe("UI-V2 workspace sidebar, the second review (#300)", () => {
  test("the bell opens the Home's Waiting for you panel, and nothing waiting says so", async () => {
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByText("Cass");
    expect(within(sidebar).queryByTestId("ws-bell-dot")).toBeNull();
    await user.click(within(sidebar).getByTestId("ws-notifications"));
    const panel = await view.findByTestId("home-side-waiting");
    expect(panel.textContent).toContain("Waiting for you");
    expect(await view.findByText("Nothing here.")).toBeTruthy();
    expect(view.queryByTestId("ws-notifications-popover")).toBeNull();
  });

  test("something waiting on the person is the bell's 7px dot, with no count (Figma 198:61738)", async () => {
    attentionBots = [
      {
        agentId: "ada",
        name: "Ada",
        questions: 1,
        approvals: 2,
        handoffs: 0,
        unread: 0,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
        waitingIn: "standup",
      },
    ];
    const { view } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    const dot = await within(sidebar).findByTestId("ws-bell-dot");
    expect(dot.className).toContain("size-[7px]");
    expect(within(sidebar).queryByTestId("ws-bell-count")).toBeNull();
  });

  test("two Spaces that read alike are told apart, and no two rows are identical", () => {
    const named = (id: string, name: string, extra: object = {}) =>
      ({ id, name, summary: null, agentIds: ["a", "b"], ...extra }) as never;
    const labels = spaceLabels([
      named("1", "Atlas, Turno", { lastMessage: "Plano de lançamento do Q4" }),
      named("2", "Atlas, Turno", { lastMessage: "Revisar o contrato" }),
      named("3", "Atlas, Turno"),
      named("4", "Atlas, Turno"),
      named("5", "Orion, Aurora"),
      named("6", "Vendas", { summary: "Vendas" }),
    ]);
    const all = [...labels.values()];
    expect(new Set(all).size).toBe(all.length);
    expect(labels.get("1")).toContain("Plano de lançam");
    expect(labels.get("2")).toContain("Revisar o contrato");
    // Nothing tells the last two apart but their order: a number does.
    expect(labels.get("3")).toBe("Atlas, Turno");
    expect(labels.get("4")).toBe("Atlas, Turno (2)");
    // A name that is alone stays as it is.
    expect(labels.get("5")).toBe("Orion, Aurora");
    expect(labels.get("6")).toBe("Vendas");
  });

  test("the sidebar's compact time speaks the language of the screen", async () => {
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const en = [120_000, 3 * 3_600_000, 2 * 86_400_000, 14 * 86_400_000].map(
      (ms) => agoLabel(ago(ms)),
    );
    expect(en).toEqual(["2m", "3h", "2d", "2w"]);
    await i18n.changeLanguage("pt-BR");
    try {
      expect(
        [120_000, 3 * 3_600_000, 2 * 86_400_000, 14 * 86_400_000].map((ms) =>
          agoLabel(ago(ms)),
        ),
      ).toEqual(["2 min", "3 h", "2 d", "2 sem"]);
      expect(agoLabel(ago(5_000))).toBe("Agora");
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  test("something only unread is no dot on the bell (the panel lists what waits), and the count has a real plural in both languages", async () => {
    attentionBots = [
      {
        agentId: "ada",
        name: "Ada",
        questions: 0,
        approvals: 0,
        handoffs: 0,
        unread: 2,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
      },
    ];
    const { view } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByTestId("ws-notifications");
    expect(within(sidebar).queryByTestId("ws-bell-dot")).toBeNull();
    expect(i18n.t("{{count}} unread", { count: 1 })).toBe("1 unread");
    expect(i18n.t("{{count}} unread", { count: 2 })).toBe("2 unread");
    await i18n.changeLanguage("pt-BR");
    try {
      expect(i18n.t("{{count}} unread", { count: 1 })).toBe("1 não lida");
      expect(i18n.t("{{count}} unread", { count: 2 })).toBe("2 não lidas");
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});

describe("tabs on top, as in a browser (#307)", () => {
  const savedKey = () => `turno.tabs.${actor.id}`;
  const saved = () =>
    JSON.parse(window.localStorage.getItem(savedKey()) ?? "null") as {
      tabs: { id: string; href: string; title: string }[];
      activeId: string;
    } | null;
  const tabButtons = (view: ReturnType<typeof draw>["view"]) =>
    view.queryAllByTestId("tab");
  // The CHAT segments are also tabs; the browser's live in the Tabs tablist.
  const browserTabs = (view: ReturnType<typeof draw>["view"]) =>
    within(view.getByRole("tablist", { name: "Tabs" })).getAllByRole("tab");
  // Cmd on a Mac, Ctrl elsewhere: the key the app itself looks at.
  const withCtrl = /Mac|iPhone|iPad/.test(navigator.platform)
    ? { metaKey: true }
    : { ctrlKey: true };

  beforeEach(() => {
    forgetTabsRestoreForTests();
    window.localStorage.clear();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1440,
    });
  });
  afterEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1024,
    });
  });

  test("the app opens with one tab, kept for this person", async () => {
    const { view } = draw("/");
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    await waitFor(() => expect(saved()?.tabs).toHaveLength(1));
    expect(saved()?.tabs[0]?.href).toBe("/");
    expect(view.getByRole("tablist", { name: "Tabs" })).toBeTruthy();
  });

  test("a plain click changes what the current tab shows; it opens no tab", async () => {
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    await user.click(within(sidebar).getByRole("link", { name: "Routines" }));
    await waitFor(() => expect(saved()?.tabs[0]?.href).toBe("/routines"));
    expect(tabButtons(view)).toHaveLength(1);
  });

  test("Ctrl or Cmd+click and a middle click on a sidebar link open another tab", async () => {
    const { view } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    fireEvent.click(
      within(sidebar).getByRole("link", { name: "Routines" }),
      withCtrl,
    );
    await waitFor(() => expect(tabButtons(view)).toHaveLength(2));
    await waitFor(() =>
      expect(saved()?.tabs.map((tab) => tab.href)).toEqual(["/", "/routines"]),
    );
    expect(saved()?.activeId).toBe(saved()?.tabs[1]?.id);
    fireEvent(
      within(sidebar).getByRole("link", { name: "Tasks" }),
      new MouseEvent("auxclick", {
        button: 1,
        bubbles: true,
        cancelable: true,
      }),
    );
    await waitFor(() => expect(tabButtons(view)).toHaveLength(3));
    // The first tab was not touched by any of this.
    expect(saved()?.tabs[0]?.href).toBe("/");
  });

  test("Close, the digits and Shift+brackets move between tabs from the keyboard", async () => {
    const { view } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    fireEvent.click(
      within(sidebar).getByRole("link", { name: "Routines" }),
      withCtrl,
    );
    await waitFor(() => expect(tabButtons(view)).toHaveLength(2));
    fireEvent.keyDown(window, {
      key: "1",
      code: "Digit1",
      ...withCtrl,
    });
    await waitFor(() => expect(saved()?.activeId).toBe(saved()?.tabs[0]?.id));
    fireEvent.keyDown(window, {
      key: "}",
      code: "BracketRight",
      shiftKey: true,
      ...withCtrl,
    });
    await waitFor(() => expect(saved()?.activeId).toBe(saved()?.tabs[1]?.id));
    fireEvent.keyDown(window, {
      key: "w",
      code: "KeyW",
      ...withCtrl,
    });
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    expect(saved()?.tabs[0]?.href).toBe("/");
  });

  test("the close button closes its tab, and 'Open a new tab' opens Home beside the page", async () => {
    const { view, user } = draw("/routines");
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    await user.click(view.getByTestId("tab-new"));
    await waitFor(() => expect(tabButtons(view)).toHaveLength(2));
    await waitFor(() =>
      expect(saved()?.tabs.map((tab) => tab.href)).toEqual(["/routines", "/"]),
    );
    await user.click(
      within(tabButtons(view)[1] as HTMLElement).getByTestId("tab-close"),
    );
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    expect(saved()?.tabs[0]?.href).toBe("/routines");
  });

  test("the agent row's menu has 'Open in new tab'", async () => {
    bots = [profile("a1", "Cass")];
    const { view, user } = draw("/");
    const sidebar = await view.findByRole("complementary", { name: "Sidebar" });
    await within(sidebar).findByText("Cass");
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    await user.click(
      await within(sidebar).findByRole("button", { name: "Options for Cass" }),
    );
    await user.click(await view.findByTestId("app-bot-new-tab"));
    await waitFor(() => expect(tabButtons(view)).toHaveLength(2));
    expect(saved()?.tabs[1]?.href).toMatch(/^\/channel\//);
  });

  test("the tabs come back when the app is opened again, with Home on screen", async () => {
    window.localStorage.setItem(
      savedKey(),
      JSON.stringify({
        tabs: [
          { id: "a", href: "/", title: "Home", lastUsedAt: 1 },
          { id: "b", href: "/routines", title: "Routines", lastUsedAt: 3 },
          { id: "c", href: "/tasks/board", title: "Tasks", lastUsedAt: 2 },
        ],
        activeId: "b",
      }),
    );
    const { view, router } = draw("/");
    await waitFor(() => expect(tabButtons(view)).toHaveLength(3));
    const active = () =>
      browserTabs(view).findIndex(
        (tab) => tab.getAttribute("aria-selected") === "true",
      );
    await waitFor(() => expect(active()).toBe(0));
    expect(router.state.location.pathname).toBe("/");
    expect(browserTabs(view)[1]?.textContent).toContain("Routines");
  });

  test("an app closed on a conversation opens on Home, with the same one tab", async () => {
    window.localStorage.setItem(
      savedKey(),
      JSON.stringify({
        tabs: [
          {
            id: "a",
            href: "/channel/new?agent=assistente",
            title: "Turno",
            lastUsedAt: 1,
          },
        ],
        activeId: "a",
      }),
    );
    const { view, router } = draw("/");
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    await waitFor(() =>
      expect(browserTabs(view)[0]?.textContent).not.toContain("Turno"),
    );
    expect(router.state.location.pathname).toBe("/");
  });

  test("a long title is cut with an ellipsis, and a single tab is drawn too", async () => {
    const { view } = draw("/");
    await waitFor(() => expect(tabButtons(view)).toHaveLength(1));
    const tab = browserTabs(view)[0] as HTMLElement;
    // The title is one line that gives way (`truncate`), and the full name is in the tip.
    expect(tab.querySelector(".truncate")).toBeTruthy();
    expect(view.getByTestId("tab").className).toContain("min-w-[96px]");
    // One tab only, and the strip is there with its "+" (the CEO's choice).
    expect(view.getAllByTestId("tab")).toHaveLength(1);
    expect(view.getByTestId("tab-new")).toBeTruthy();
  });

  test("a page the sidebar lists is named as the sidebar names it; a conversation keeps the agent's name", async () => {
    const files = draw("/knowledge");
    await waitFor(() => expect(tabButtons(files.view)).toHaveLength(1));
    // The sidebar says "Knowledge".
    await waitFor(() =>
      expect(browserTabs(files.view)[0]?.textContent).toContain("Knowledge"),
    );
    expect(browserTabs(files.view)[0]?.textContent).not.toContain("Library");
    files.view.unmount();
    cleanup();
    window.localStorage.clear();
    // Knowledge opens on `/knowledge/documents`: the same page, the same name.
    const documents = draw("/knowledge/documents");
    await waitFor(() =>
      expect(browserTabs(documents.view)[0]?.textContent).toContain(
        "Knowledge",
      ),
    );
    documents.view.unmount();
    cleanup();
    window.localStorage.clear();
    const home = draw("/");
    await waitFor(() =>
      expect(browserTabs(home.view)[0]?.textContent).toContain("Home"),
    );
    home.view.unmount();
    cleanup();
    window.localStorage.clear();
    const library = draw("/library");
    await waitFor(() =>
      expect(browserTabs(library.view)[0]?.textContent).toContain("Library"),
    );
    expect(browserTabs(library.view)[0]?.textContent).not.toContain("Files");
  });

  test("another page, another tab included, puts the sidebar's scroll back at the top when no agent is on it", async () => {
    bots = Array.from({ length: 12 }, (_, index) =>
      profile(`a${index}`, `Agent ${index}`),
    );
    const { view, router } = draw("/");
    const middle = (await view.findByTestId("ws-middle")) as HTMLElement;
    await waitFor(() =>
      expect(within(middle).getAllByTestId("app-bot")).toHaveLength(12),
    );
    // happy-dom has no layout: the area is taller than it shows, and the person has scrolled it.
    let scrolled = 0;
    Object.defineProperty(middle, "scrollHeight", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(middle, "clientHeight", {
      configurable: true,
      value: 124,
    });
    Object.defineProperty(middle, "scrollTop", {
      configurable: true,
      get: () => scrolled,
      set: (value: number) => {
        scrolled = value;
      },
    });
    scrolled = 50;
    await act(async () => {
      await router.navigate({ to: "/routines" });
    });
    await waitFor(() => expect(scrolled).toBe(0));
  });

  test("a narrow window has no tabs", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 700,
    });
    const { view } = draw("/");
    await view.findByRole("banner");
    expect(view.queryByTestId("tabs-bar")).toBeNull();
    expect(window.localStorage.getItem(savedKey())).toBeNull();
  });
});
