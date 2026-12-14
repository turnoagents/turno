import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as NewBotSheetModule from "@/components/agents/new-bot-sheet";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import * as SidebarToggleModule from "@/components/layout/sidebar-toggle";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import {
  NewBotCreationStub,
  SidebarToggleStub,
} from "./channel-new-error-state.fixture";
import { settleReactWork } from "./settle-react-work";

const NativeResponse = globalThis.Response;

beforeAll(() => GlobalRegistrator.register());

// The shared preload supplies the Vite-only marks module before importing the real sheet.
// Namespace spies can be restored; mock.module would leak these handoff stubs into later suites.
const realNewBotSheet = NewBotSheetModule.NewBotSheet;
const realSidebarToggle = SidebarToggleModule.SidebarToggle;
let restoreComponents = () => {};

beforeEach(() => {
  const newBotSheetSpy = spyOn(
    NewBotSheetModule,
    "NewBotSheet",
  ).mockImplementation(NewBotCreationStub);
  const sidebarToggleSpy = spyOn(
    SidebarToggleModule,
    "SidebarToggle",
  ).mockImplementation(SidebarToggleStub);
  restoreComponents = () => {
    newBotSheetSpy.mockRestore();
    sidebarToggleSpy.mockRestore();
  };
});

afterEach(() => {
  try {
    cleanup();
  } finally {
    restoreComponents();
    expect(NewBotSheetModule.NewBotSheet).toBe(realNewBotSheet);
    expect(SidebarToggleModule.SidebarToggle).toBe(realSidebarToggle);
  }
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    avatarSeed: "seed",
    builtIn: true,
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

/** The roster, and which edition this is, as `/api/capabilities` says it. */
function queryClientWithEdition(
  agents: AgentProfile[],
  edition: DeploymentCapabilities["edition"],
) {
  const queryClient = queryClientWithAgents(agents);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  } satisfies DeploymentCapabilities);
  return queryClient;
}

function queryClientWithFailingAgents() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(agentKeys.list(false), undefined);
  queryClient.setQueryDefaults(agentKeys.list(false), {
    queryFn: async () => {
      throw new Error("roster exploded");
    },
    retry: false,
  });
  return queryClient;
}

function queryClientWithHiddenDetail(
  agents: AgentProfile[],
  agentId: string,
  queryFn: () => Promise<AgentProfile>,
) {
  const queryClient = queryClientWithAgents(agents);
  queryClient.setQueryDefaults(agentKeys.detail(agentId), {
    queryFn,
    retry: false,
  });
  return queryClient;
}

/**
 * The page with the sidebar's + beside it, as the app draws them: a plain link to `/channel/new`
 * that sits outside the To: picker, so pressing it is an outside press the picker reacts to.
 */
function PlusBesidePage() {
  return (
    <>
      <Link aria-label="New conversation" to="/channel/new">
        +
      </Link>
      <Outlet />
    </>
  );
}

const rootRoute = createRootRoute({ component: PlusBesidePage });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
type TestFileRouteWiring = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const testChannelNewRoute = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([appRoute.addChildren([testChannelNewRoute])]),
]);

function renderChannelNew(
  queryClient: QueryClient,
  initialEntry = "/channel/new",
) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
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

/**
 * `hidden: true` BECAUSE AN OPEN PICKER MAKES THE PAGE INERT, not because the composer is missing.
 *
 * `/channel/new` opens the recipient combobox when To: has nobody — no default, or the person
 * removed the last Bot — and Base UI marks everything outside its popup `data-base-ui-inert` while
 * it is open, so the composer is removed from the accessibility tree and the default role query
 * cannot see it at all. That is the real browser behaviour, and it only shows up in a test once
 * `app/tests/preload.ts` has evaluated Base UI against a DOM: without it the isomorphic layout
 * effect is a no-op, the popup never mounts, nothing is inert, and this query found the composer by
 * accident.
 *
 * The assertion itself is unchanged and is still the property under test: `aria-disabled` says
 * whether the composer would take a message. Being behind an open picker is a second reason it
 * cannot be typed into, not a substitute for the first.
 */
async function expectMessageComposerDisabled(
  view: ReturnType<typeof render>,
  disabled: boolean,
) {
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  await waitFor(() =>
    expect(editor.getAttribute("aria-disabled") === "true").toBe(disabled),
  );
}

const GENERAL_ASSISTANT = agent({
  id: "general-assistant",
  name: "General Assistant",
  title: "Everyday work",
});

test("a new group refuses attachments without creating the group or losing the draft", async () => {
  const second = agent({ id: "second-bot", name: "Second Bot" });
  const view = renderChannelNew(
    queryClientWithAgents([GENERAL_ASSISTANT, second]),
    "/channel/new?agent=general-assistant",
  );
  await typeDraft("keep this", view);
  const input = await view.findByRole("combobox", { hidden: true });
  await userEvent.setup({ document }).type(input, "Second");
  fireEvent.click(await view.findByRole("option", { name: /Second Bot/ }));
  await view.findByRole("button", {
    hidden: true,
    name: "Remove Second Bot",
  });
  const fileInput = view.container.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  fireEvent.change(fileInput, {
    target: { files: [new File(["png"], "screen.png", { type: "image/png" })] },
  });
  fireEvent.click(view.getByLabelText("Send message"));
  await view.findAllByText(
    "Attachments are available in a conversation with one agent.",
  );
  expect(view.getByLabelText("Remove screen.png")).toBeTruthy();
  expect(
    view.getByRole("textbox", { name: "Message", hidden: true }).textContent,
  ).toContain("keep this");
  expect(view.router.state.location.pathname).toBe("/channel/new");
});

test("new conversation retries a failed image upload with the draft intact", async () => {
  const originalFetch = globalThis.fetch;
  let channels = 0;
  let uploads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/route") return NativeResponse.json({});
    if (url === "/api/channels" && init?.method === "POST") {
      channels++;
      return NativeResponse.json({
        channel: {
          id: `c${channels}`,
          threadId: `t${channels}`,
          participantIds: [GENERAL_ASSISTANT.id],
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
        ? NativeResponse.json({ error: "Upload failed" }, { status: 500 })
        : NativeResponse.json({
            id: "image",
            name: "screen.png",
            mimeType: "image/png",
          });
    }
    if (init?.method === "DELETE") return NativeResponse.json({});
    return NativeResponse.json({ error: "Not here" }, { status: 404 });
  }) as typeof fetch;
  try {
    const view = renderChannelNew(
      queryClientWithAgents([GENERAL_ASSISTANT]),
      "/channel/new?agent=general-assistant",
    );
    await typeDraft("keep words", view);
    const input = view.container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(["png"], "remove.png", { type: "image/png" })],
      },
    });
    fireEvent.click(view.getByLabelText("Remove remove.png"));
    expect(view.queryByLabelText("Remove remove.png")).toBeNull();
    expect(channels).toBe(0);
    fireEvent.change(input, {
      target: {
        files: [new File(["png"], "screen.png", { type: "image/png" })],
      },
    });
    expect(channels).toBe(0);
    fireEvent.click(view.getByLabelText("Send message"));
    const retry = await view.findByRole("button", {
      name: /Retry upload|Tentar de novo/,
    });
    expect(
      view.getByRole("textbox", { name: "Message", hidden: true }).textContent,
    ).toContain("keep words");
    expect(view.getByLabelText("Remove screen.png")).toBeTruthy();
    fireEvent.click(retry);
    await waitFor(() => expect(uploads).toBe(2));
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/channel/c2"),
    );
    const first = takeFirstMessage("c2");
    expect(first?.text).toBe("keep words");
    expect(first?.attachments).toHaveLength(1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
/**
 * A team's Bots: more than one, so the default-selection rule has somebody to choose between.
 */
const SEVERAL_BOTS = [
  GENERAL_ASSISTANT,
  agent({ id: "research-assistant", name: "Research Assistant" }),
];

test("/channel/new reports a failed initial roster load", async () => {
  const view = renderChannelNew(queryClientWithFailingAgents());

  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load your agents. Reload the page.",
  );
  expect(view.queryByText("No agents found.")).toBeNull();
  await expectMessageComposerDisabled(view, true);
});

test("/channel/new reports a failed URL-selected hidden detail load", async () => {
  const view = renderChannelNew(
    queryClientWithHiddenDetail([GENERAL_ASSISTANT], "hidden-bot", async () => {
      throw new Error("detail exploded");
    }),
    "/channel/new?agent=hidden-bot",
  );

  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load that agent. Reload the page.",
  );
  expect(view.queryByText("No agents found.")).toBeNull();
  await expectMessageComposerDisabled(view, true);
});

test("/channel/new keeps a successful empty roster as an empty picker", async () => {
  const view = renderChannelNew(queryClientWithAgents([]));

  expect(view.queryByRole("alert")).toBeNull();
  await expectSendHeldForABot(view);
});

test("/channel/new in the team edition with several agents starts on the roster's default", async () => {
  const view = renderChannelNew(
    queryClientWithEdition(
      [
        agent({ id: "picked-harness", name: "Picked Harness" }),
        GENERAL_ASSISTANT,
      ],
      "team",
    ),
  );

  await expectDefaultAgentSelected(view, "Picked Harness");
  await expectMessageComposerDisabled(view, false);
  expect(
    view
      .getByRole("button", { hidden: true, name: "Remove Picked Harness" })
      .getAttribute("aria-label"),
  ).toBe("Remove Picked Harness");
});

test("/channel/new keeps a successful visible recipient enabled", async () => {
  const view = renderChannelNew(
    queryClientWithAgents([GENERAL_ASSISTANT]),
    "/channel/new?agent=general-assistant",
  );

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new ignores stale detail errors when the URL agent is listed", async () => {
  const queryClient = queryClientWithAgents([GENERAL_ASSISTANT]);
  await queryClient.prefetchQuery({
    queryKey: agentKeys.detail("general-assistant"),
    queryFn: async () => {
      throw new Error("stale detail exploded");
    },
    retry: false,
  });
  const view = renderChannelNew(
    queryClient,
    "/channel/new?agent=general-assistant",
  );

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new keeps a successful hidden URL recipient enabled", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const queryClient = queryClientWithAgents([GENERAL_ASSISTANT]);
  queryClient.setQueryData(agentKeys.detail("hidden-bot"), hiddenBot);
  const view = renderChannelNew(queryClient, "/channel/new?agent=hidden-bot");

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new keeps a usable hidden detail when a background refetch fails", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const queryClient = queryClientWithHiddenDetail(
    [GENERAL_ASSISTANT],
    "hidden-bot",
    async () => {
      throw new Error("background detail exploded");
    },
  );
  queryClient.setQueryData(agentKeys.detail("hidden-bot"), hiddenBot);
  const view = renderChannelNew(queryClient, "/channel/new?agent=hidden-bot");

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("New agent is a fixed action outside the auto-highlighted recipient options", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await expectDefaultAgentSelected(view);
  const input = view.getByRole("combobox", { hidden: true });
  await userEvent.setup({ document }).click(input);
  const create = await view.findByRole("button", {
    name: "New agent Create a new agent",
  });
  expect(view.queryByRole("option", { name: /New Bot/ })).toBeNull();
  expect(create.hasAttribute("data-highlighted")).toBe(false);
  await userEvent.setup({ document }).type(input, "no matching recipient");
  await view.findByText("No agents found.");
  expect(
    view.getByRole("button", { name: "New agent Create a new agent" }),
  ).toBeTruthy();
  fireEvent.click(create);
  expect(await view.findByRole("dialog", { name: "New agent" })).toBeTruthy();
});

test("creating an agent preserves existing recipients and selects the created agent", async () => {
  const query = queryClientWithAgents([GENERAL_ASSISTANT]);
  query.setQueryData(
    agentKeys.detail("created-bot"),
    agent({ id: "created-bot", name: "Created agent" }),
  );
  const view = renderChannelNew(query, "/channel/new?agent=general-assistant");
  const input = await view.findByRole("combobox");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.click(
    await view.findByRole("button", { name: "New agent Create a new agent" }),
  );
  fireEvent.click(await view.findByRole("button", { name: "Finish creation" }));
  await waitFor(() => {
    expect(
      view.getByRole("button", { name: "Remove General Assistant" }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Remove Created agent" }),
    ).toBeTruthy();
  });
});

/** What the sidebar's + does: a plain link to `/channel/new`, no recipient, no state. */
async function pressPlus(view: ReturnType<typeof renderChannelNew>) {
  await view.router.navigate({ to: "/channel/new" });
}

async function typeDraft(
  text: string,
  view: ReturnType<typeof renderChannelNew>,
) {
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  const user = userEvent.setup({ document });
  await user.click(editor);
  await user.keyboard(text);
  await waitFor(() => expect(editor.textContent).toBe(text));
}

test("+ while composing a new conversation starts a fresh one with the default agent", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  // The To: field is answered on arrival; the message is the only thing left to write.
  await expectDefaultAgentSelected(view);
  await typeDraft("half a thought", view);

  await pressPlus(view);

  // A fresh conversation, with the same default Bot and none of the half-written message.
  await expectDefaultAgentSelected(view);
  expect(view.router.state.location.pathname).toBe("/channel/new");
  expect(view.router.state.location.search).toEqual({
    agent: "general-assistant",
  });
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  expect(editor.textContent).toBe("");
  await expectMessageComposerDisabled(view, false);
});

test("picking and removing agents keeps the conversation being written", async () => {
  const second = agent({ id: "second-bot", name: "Second Bot" });
  const view = renderChannelNew(
    queryClientWithAgents([GENERAL_ASSISTANT, second]),
    "/channel/new?agent=general-assistant",
  );
  await typeDraft("for both of you", view);
  const input = await view.findByRole("combobox", { hidden: true });
  await userEvent.setup({ document }).type(input, "Second");
  fireEvent.click(await view.findByRole("option", { name: /Second Bot/ }));
  await view.findByRole("button", {
    hidden: true,
    name: "Remove Second Bot",
  });
  fireEvent.click(
    view.getByRole("button", {
      hidden: true,
      name: "Remove General Assistant",
    }),
  );

  // The page's own navigation moved the first Bot in the URL; nothing was thrown away.
  await waitFor(() =>
    expect(view.router.state.location.search).toEqual({ agent: "second-bot" }),
  );
  expect(
    view.getByRole("button", { hidden: true, name: "Remove Second Bot" }),
  ).toBeTruthy();
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("for both of you");
});

/** The To: field arrives answered: the first Bot is picked and the picker is put away. */
async function expectDefaultAgentSelected(
  view: ReturnType<typeof renderChannelNew>,
  name = "General Assistant",
) {
  await view.findByRole("button", {
    hidden: true,
    name: `Remove ${name}`,
  });
  await waitFor(() =>
    expect(
      view
        .getByRole("combobox", { hidden: true })
        .getAttribute("aria-expanded"),
    ).toBe("false"),
  );
}

/** The To: picker is open and the caret is in it, ready for a Bot's name. */
async function expectPickerOpenAndFocused(
  view: ReturnType<typeof renderChannelNew>,
) {
  await waitFor(() => {
    const input = view.getByRole("combobox", { hidden: true });
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(
      view.getByRole("option", { hidden: true, name: /General Assistant/ }),
    ).toBeTruthy();
  });
}

/**
 * Writing before choosing anybody: the default Bot is removed, the picker that opens is put away,
 * and the message is typed into the composer.
 */
async function typeDraftToNobody(
  text: string,
  view: ReturnType<typeof renderChannelNew>,
) {
  const user = userEvent.setup({ document });
  // The page is drawn before its To: field can be read (the roster and history decide it).
  await view.findByRole("textbox", { hidden: true, name: "Message" });
  const remove = view.queryByRole("button", {
    hidden: true,
    name: /^Remove /,
  });
  if (remove) fireEvent.click(remove);
  await waitFor(() =>
    expect(
      view
        .getByRole("combobox", { hidden: true })
        .getAttribute("aria-expanded"),
    ).toBe("true"),
  );
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(
      view
        .getByRole("combobox", { hidden: true })
        .getAttribute("aria-expanded"),
    ).toBe("false"),
  );
  await typeDraft(text, view);
}

/**
 * Nobody is in To:, so nothing can be sent: the composer takes words, and Enter keeps them and asks
 * for a Bot rather than sending them anywhere.
 */
async function expectSendHeldForABot(
  view: ReturnType<typeof renderChannelNew>,
) {
  await expectMessageComposerDisabled(view, false);
  await typeDraftToNobody("for whoever", view);
  await userEvent.setup({ document }).keyboard("{Enter}");
  expect(await view.findByText("Choose an agent first.")).toBeTruthy();
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("for whoever");
}

function plusButton(view: ReturnType<typeof renderChannelNew>) {
  return view.getByLabelText("New conversation");
}

test("+ pressed twice fast opens a fresh conversation with the default agent each time", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await expectDefaultAgentSelected(view);

  await userEvent.setup({ document }).dblClick(plusButton(view));

  await expectDefaultAgentSelected(view);
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("");
});

test("+ pressed again after the screen has settled opens a fresh conversation again", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  const user = userEvent.setup({ document });
  await expectDefaultAgentSelected(view);
  await user.click(plusButton(view));
  await expectDefaultAgentSelected(view);
  await settleReactWork();

  await user.click(plusButton(view));

  await expectDefaultAgentSelected(view);
  expect(view.router.state.location.pathname).toBe("/channel/new");
});

test("+ while writing to nobody yet starts a fresh conversation with the default agent", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await typeDraftToNobody("not for anyone yet", view);

  await userEvent.setup({ document }).click(plusButton(view));

  await expectDefaultAgentSelected(view);
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("");
});

test("Enter with no agent chosen keeps the message, says so, and opens the To: picker", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await typeDraftToNobody("hello there", view);

  await userEvent.setup({ document }).keyboard("{Enter}");

  const hint = await view.findByText("Choose an agent first.");
  expect(hint.getAttribute("role")).toBe("status");
  // Inset to the composer's text, not flush with the column's edge.
  expect(hint.className).toContain("px-3.5");
  await expectPickerOpenAndFocused(view);
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  expect(editor.textContent).toBe("hello there");

  // Answering the question clears it, and the message is still there to send.
  fireEvent.click(
    await view.findByRole("option", {
      hidden: true,
      name: /General Assistant/,
    }),
  );
  await view.findByRole("button", {
    hidden: true,
    name: "Remove General Assistant",
  });
  await waitFor(() =>
    expect(view.queryByText("Choose an agent first.")).toBeNull(),
  );
  expect(editor.textContent).toBe("hello there");
  await waitFor(() => expect(document.activeElement).toBe(editor));
  await expectMessageComposerDisabled(view, false);
});

/*
 * + opens a conversation with a Bot already in To:, in either edition and however many Bots there
 * are. The picker is still there to change it before the first word.
 */
test("+ in the personal edition starts on the account's default agent", async () => {
  const errandHelper = agent({ id: "picked-harness", name: "Errand Helper" });
  const view = renderChannelNew(
    queryClientWithEdition([GENERAL_ASSISTANT, errandHelper], "personal"),
  );

  await expectDefaultAgentSelected(view, "Errand Helper");
  expect(
    view.getByRole("button", { hidden: true, name: /^Remove / }),
  ).toBeTruthy();
  expect(view.router.state.location.search).toEqual({
    agent: "picked-harness",
  });
});

test("+ with only one agent starts with it in To:, and Enter sends to it", async () => {
  const created: unknown[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    if (url.pathname === "/api/channels" && init?.method === "POST") {
      created.push(JSON.parse(String(init.body)));
      return NativeResponse.json(
        {
          channel: {
            id: "assistant-channel",
            name: "General Assistant",
            agentIds: [GENERAL_ASSISTANT.id],
            threadId: "assistant-thread",
            active: true,
            lastMessageAt: null,
          },
        },
        { status: 201 },
      );
    }
    return NativeResponse.json({ error: "Not here." }, { status: 404 });
  }) as typeof fetch;
  try {
    const view = renderChannelNew(
      queryClientWithEdition([GENERAL_ASSISTANT], "team"),
    );
    await expectDefaultAgentSelected(view);

    await typeDraft("what changed in the latest release?", view);
    await userEvent.setup({ document }).keyboard("{Enter}");

    await waitFor(() =>
      expect(created).toEqual([{ agentIds: [GENERAL_ASSISTANT.id] }]),
    );
    expect(view.queryByText("Choose an agent first.")).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});
