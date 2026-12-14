import "./home-fallback-routing.fixture";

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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { takeFailedStart } from "@/lib/channels/pending-start";
import { pluginKeys } from "@/lib/plugins/queries";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";

beforeAll(() => {
  GlobalRegistrator.register();
  // prompt-area positions its skill menu at a caret with a non-empty box.
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
});

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  cleanup();
  // A failed start waits in the tab for the next home page; each test is its own tab.
  takeFailedStart();
});

afterAll(() => GlobalRegistrator.unregister());

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    avatarSeed: "seed",
    builtIn: false,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    mine: true,
    name: "Agent",
    roleDescription: "Role",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    ...overrides,
  };
}

function queryClientWithAgents(agents: AgentProfile[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), agents);
  return queryClient;
}

function renderHome(queryClient: QueryClient, entry = "/") {
  // Home and the placeholder it opens on send, so a start that fails behind the placeholder comes
  // back to a freshly mounted home page, as it does in the app.
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      validateSearch: HomeRoute.options.validateSearch,
      component: HomeRoute.options.component,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/start/$startId",
      component: () => <p>Starting</p>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  return Object.assign(
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    { router },
  );
}

async function submitHomeMessage(
  view: ReturnType<typeof renderHome>,
  text: string,
) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), text);
  await user.click(await view.findByRole("button", { name: "Send message" }));
}

test("home keeps an image and words after upload failure and retries on send", async () => {
  const own = agent({ id: "own", visibility: "public" });
  let channels = 0;
  let uploads = 0;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/route") return Response.json({});
      if (url === "/api/channels" && init?.method === "POST") {
        channels++;
        return Response.json({
          channel: {
            id: `c${channels}`,
            threadId: `t${channels}`,
            participantIds: ["own"],
            title: null,
            pinned: false,
            unread: false,
            busy: false,
            lastMessage: null,
            lastMessageAt: null,
          },
        });
      }
      if (url.endsWith("/attachments")) {
        uploads++;
        return uploads === 1
          ? Response.json({ error: "Upload failed" }, { status: 500 })
          : Response.json({
              id: "image",
              name: "screen.png",
              mimeType: "image/png",
            });
      }
      if (init?.method === "DELETE") return Response.json({});
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(queryClientWithAgents([own]));
  const editor = await view.findByRole("textbox", { name: "Message" });
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(editor, "Keep words");
  const input = view.container.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  fireEvent.change(input, {
    target: { files: [new File(["png"], "remove.png", { type: "image/png" })] },
  });
  fireEvent.click(view.getByLabelText("Remove remove.png"));
  expect(view.queryByLabelText("Remove remove.png")).toBeNull();
  expect(channels).toBe(0);
  fireEvent.change(input, {
    target: { files: [new File(["png"], "screen.png", { type: "image/png" })] },
  });
  expect(channels).toBe(0);
  fireEvent.click(view.getByLabelText("Send message"));
  await view.findByRole("button", { name: /Retry upload|Tentar de novo/ });
  expect(editor.textContent).toContain("Keep words");
  expect(view.getByLabelText("Remove screen.png")).toBeTruthy();
  fireEvent.click(
    view.getByRole("button", { name: /Retry upload|Tentar de novo/ }),
  );
  await waitFor(() => expect(uploads).toBe(2));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/c2"),
  );
  const first = takeFirstMessage("c2");
  expect(first?.text).toBe("Keep words");
  expect(first?.attachments).toHaveLength(1);
});

function installHomeRoutingFetch(options: {
  routeResponse: Response;
  starts: string[][];
}) {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/route") return options.routeResponse.clone();
      if (url === "/api/channels") {
        const body = JSON.parse(String(init?.body)) as { agentIds: string[] };
        options.starts.push(body.agentIds);
        return Response.json({
          channel: {
            busy: false,
            id: `channel-${options.starts.length}`,
            lastMessage: null,
            lastMessageAt: null,
            participantIds: body.agentIds,
            pinned: false,
            threadId: `thread-${options.starts.length}`,
            title: null,
            unread: false,
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
}

// Teach a Bot's Try it, once a Bot learned a task from a recording: a new conversation with the task in the box.
test("/ starts the box with the words a link hands over, and sends them only when the person does", async () => {
  const own = agent({
    id: "own-public",
    mine: true,
    name: "Own Public",
    visibility: "public",
  });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: Response.json({ error: "router down" }, { status: 503 }),
    starts,
  });
  const view = renderHome(
    queryClientWithAgents([own]),
    "/?ask=Find%20my%20meeting",
  );
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Find my meeting"));
  expect(starts).toEqual([]);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() => expect(starts).toEqual([["own-public"]]));
});

test("/ draws the app a link names as a chip beside the words", async () => {
  const own = agent({ id: "own-public", mine: true, name: "Own Public" });
  const queryClient = queryClientWithAgents([own]);
  // The catalogue the app's page already read, in the cache: the chip's name comes from it.
  queryClient.setQueryData(pluginKeys.page(), {
    botsMayCallBack: true,
    catalogue: [
      {
        auth: "user-oauth",
        category: "Documents and knowledge",
        docsUrl: "https://developers.google.com/sheets",
        key: "google-sheets",
        oneStep: false,
        perInstance: false,
        summary: "Read your spreadsheets.",
        title: "Google Sheets",
        vendor: "Google",
      },
    ],
    composioConfigured: false,
    redirectUri: null,
    servers: [],
    skills: [],
  });
  installHomeRoutingFetch({
    routeResponse: Response.json({ error: "router down" }, { status: 503 }),
    starts: [],
  });
  const view = renderHome(
    queryClient,
    "/?ask=Resuma%20os%20n%C3%BAmeros&connection=google-sheets",
  );
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() =>
    expect(
      box
        .querySelector('.prompt-area-chip[data-chip-trigger="\u2060"]')
        ?.getAttribute("data-chip-display"),
    ).toBe("Google Sheets"),
  );
  expect(box.textContent).toContain("Resuma os números");
});

test("/ fallback routing matches the server default when route selection is unavailable", async () => {
  const ownPublic = agent({
    id: "own-public",
    mine: true,
    name: "Own Public",
    visibility: "public",
  });
  const sharedPublic = agent({
    id: "shared-public",
    mine: false,
    name: "Shared Public",
    visibility: "public",
  });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: Response.json({ error: "router down" }, { status: 503 }),
    starts,
  });
  const view = renderHome(queryClientWithAgents([ownPublic, sharedPublic]));

  await submitHomeMessage(view, "hello");

  await waitFor(() => expect(starts).toEqual([["own-public"]]));
});

test("the guide gives the welcome and is the default recipient even when it is not first", async () => {
  const first = agent({
    id: "first-public",
    mine: true,
    name: "First Public",
    visibility: "public",
  });
  const guide = agent({
    id: "guide",
    guide: true,
    mine: false,
    name: "The Guide",
    visibility: "private",
  });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: Response.json({ error: "router down" }, { status: 503 }),
    starts,
  });
  const view = renderHome(queryClientWithAgents([first, guide]));

  await view.findByRole("textbox", { name: "Message" });
  await submitHomeMessage(view, "hello");
  await waitFor(() => expect(starts).toEqual([["guide"]]));
});

test("/ keeps a successful route decision ahead of the fallback", async () => {
  const ownPublic = agent({
    id: "own-public",
    mine: true,
    name: "Own Public",
    visibility: "public",
  });
  const sharedPublic = agent({
    id: "shared-public",
    mine: false,
    name: "Shared Public",
    visibility: "public",
  });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: Response.json({
      agentId: "shared-public",
      fallback: false,
      name: "Shared Public",
      reason: "matched",
      viaMention: false,
    }),
    starts,
  });
  const view = renderHome(queryClientWithAgents([ownPublic, sharedPublic]));

  await submitHomeMessage(view, "hello");

  await waitFor(() => expect(starts).toEqual([["shared-public"]]));
});

for (const refusal of [
  {
    status: 409,
    body: {
      error: "More than one coworker matches that name.",
      names: ["Data Analyst", "Risk Analyst"],
    },
    message: "Data Analyst, Risk Analyst",
  },
]) {
  test(`routing refusal ${refusal.status} preserves the draft and shows the explanation without starting a fallback`, async () => {
    const starts: string[][] = [];
    installHomeRoutingFetch({
      routeResponse: Response.json(refusal.body, { status: refusal.status }),
      starts,
    });
    const view = renderHome(
      queryClientWithAgents([
        agent({ id: "default", name: "Default", visibility: "public" }),
      ]),
    );
    await submitHomeMessage(view, "ask analyst");
    await waitFor(() =>
      expect(view.getByRole("alert").textContent).toContain(refusal.message),
    );
    expect(starts).toEqual([]);
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
      "ask analyst",
    );
  });
}

test("send opens the placeholder at once, before an agent is picked or a channel made", async () => {
  const asked: string[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      // Only the writes: the page's own reads (who is signed in, the roster) are not the start.
      if (init?.method === "POST")
        asked.push(typeof input === "string" ? input : input.toString());
      // Routing never answers: whatever is on screen got there without it.
      return new Promise<Response>(() => {});
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(
    queryClientWithAgents([
      agent({ id: "default", name: "Default", visibility: "public" }),
    ]),
  );

  await submitHomeMessage(view, "hello");

  expect(await view.findByText("Starting")).toBeTruthy();
  expect(asked).toEqual(["/api/route"]);
});

test("a start that fails after the person went back home shows its words and reason on that home page", async () => {
  // Routing answers only when told to, so the person can leave the placeholder before it does.
  let answer: (response: Response) => void = () => undefined;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/route")
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(
    queryClientWithAgents([
      agent({ id: "default", name: "Default", visibility: "public" }),
    ]),
  );

  await submitHomeMessage(view, "ask analyst");
  expect(await view.findByText("Starting")).toBeTruthy();
  // Home's own link, while the Bot is still being picked: a home page mounted before the failure.
  await view.router.navigate({ to: "/" });
  await view.findByRole("textbox", { name: "Message" });

  answer(
    Response.json(
      {
        error: "More than one coworker matches that name.",
        names: ["Data Analyst", "Risk Analyst"],
      },
      { status: 409 },
    ),
  );

  // Both, in one wait. The reason shows in the render that restores the start, and the words reach
  // the box after it, in PromptArea's own effect, which under load runs a task later.
  await waitFor(() => {
    expect(view.getByRole("alert").textContent).toContain(
      "Data Analyst, Risk Analyst",
    );
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
      "ask analyst",
    );
  });
});

test("a start that fails while the person is writing something else on home leaves the box alone", async () => {
  let answer: (response: Response) => void = () => undefined;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/route")
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(
    queryClientWithAgents([
      agent({ id: "default", name: "Default", visibility: "public" }),
    ]),
  );

  await submitHomeMessage(view, "ask analyst");
  expect(await view.findByText("Starting")).toBeTruthy();
  await view.router.navigate({ to: "/" });
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "something new",
  );

  answer(
    Response.json(
      {
        error: "More than one coworker matches that name.",
        names: ["Data Analyst", "Risk Analyst"],
      },
      { status: 409 },
    ),
  );

  // Nothing to wait on but the failure itself; give it the turns it needs to land.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
    "something new",
  );
  // Kept for the next home page, which is not this test's to open.
  expect(takeFailedStart()?.text).toBe("ask analyst");
});

for (const status of [409, 500]) {
  test(`skill routing failure ${status} preserves the message without starting an incompatible fallback`, async () => {
    const starts: string[][] = [];
    const requests: unknown[] = [];
    installHomeRoutingFetch({
      routeResponse: Response.json(
        { error: "Cannot route these skills" },
        { status },
      ),
      starts,
    });
    const installed = global.fetch;
    global.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (input === "/api/route")
          requests.push(JSON.parse(String(init?.body)));
        return installed(input, init);
      },
      { preconnect: originalFetch.preconnect },
    );
    const client = queryClientWithAgents([
      agent({ id: "default", name: "Default", visibility: "public" }),
    ]);
    // The home menu reads the one request for every Bot (#435), keyed by the ids it asks about.
    client.setQueryData(pluginKeys.skillsForBots(["default"]), {
      default: [
        { slug: "first", title: "First skill", instructions: "Use first" },
      ],
    });
    const view = renderHome(client);
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(await view.findByRole("textbox", { name: "Message" }));
    await user.keyboard("/first");
    await user.click(await view.findByRole("option", { name: /First skill/ }));
    await user.click(await view.findByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(view.getByRole("alert").textContent).toContain(
        "Cannot route these skills",
      ),
    );
    expect(requests).toEqual([{ text: "/first", skillSlugs: ["first"] }]);
    expect(starts).toEqual([]);
    expect(
      view.getByRole("textbox", { name: "Message" }).textContent,
    ).toContain("/first");
  });
}

test("the home box asks the agent who answers by name, not the group (#293)", async () => {
  const lead = agent({ id: "lead", name: "Turno", visibility: "public" });
  const other = agent({ id: "other", name: "Marina" });
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/route") return Response.json({});
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(queryClientWithAgents([lead, other]));
  await view.findByRole("textbox", { name: "Message" });
  // Two agents used to read "Message the group", though nothing here is a group chat.
  await waitFor(() => {
    expect(view.container.innerHTML).toContain("Ask @Turno anything");
  });
  expect(view.container.innerHTML).not.toContain("Message the group");
});
