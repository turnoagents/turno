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
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { ApprovalSettings } from "@/components/approvals/settings";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import {
  groupToolSteps,
  ToolActivity,
} from "@/components/channels/tool-activity";
import { TeamBotConsents } from "@/components/settings/team-bot-consents";
import i18n from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const floors = [
  {
    id: "delete_for_good",
    title: "Delete for good",
    description:
      "Asks before deleting without the Trash. Scripts and programs running in the granted folder can delete files on their own.",
    behaviour: "ask",
    locked: true,
    source: "built_in",
  },
  {
    id: "git",
    title: "Git hooks and config",
    description: "They run code on your computer.",
    behaviour: "deny",
    locked: true,
    source: "built_in",
  },
];

const originalFetch = global.fetch;
let role: "user" | "admin" = "user";
const sent: { path: string; method: string; body: unknown }[] = [];

const inbox = {
  enabled: false,
  requests: [
    {
      id: "request-1",
      status: "pending",
      createdAt: new Date().toISOString(),
      action: {
        botId: "Shopper",
        toolRef: "computer_click",
        effect: "write",
        scope: "shop.example",
        threadId: "thread",
        args: { element: "Pay now" },
        target: {},
        toolCallId: "pay-call",
        policy: {
          behaviour: "hand_off",
          source: "safety",
          reason:
            "Paying, purchasing or moving money is always done by the person.",
        },
      },
    },
  ],
  rules: [
    {
      id: "mine",
      botId: "*",
      toolRef: "mcp/gmail/*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
    },
  ],
  teamRules: [
    {
      id: "locked",
      botId: "*",
      toolRef: "mcp/drive/share",
      effect: "*",
      scope: "*",
      behaviour: "ask",
    },
  ],
  preferences: {
    enabled: false,
    autoReview: false,
    hostCommands: "follow",
    mode: "auto",
  },
  team: {
    enforceAutoReview: true,
    customRulesEnabled: true,
    hostCommandsCap: "ask",
  },
  hostCommands: "ask",
  questions: [],
};

/** Per-test changes to the inbox the server returns. */
let inboxOverride: Record<string, unknown> = {};
/** A refusal the server gives the next time a rule is added, or none. */
let refuseRule: string | null = null;

beforeEach(() => {
  sent.length = 0;
  inboxOverride = {};
  refuseRule = null;
  role = "user";
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(path);
      if (init?.method && init.method !== "GET") {
        sent.push({
          path: url,
          method: init.method,
          body: init.body ? JSON.parse(String(init.body)) : undefined,
        });
        if (url === "/api/approvals/rules" && refuseRule) {
          const error = refuseRule;
          refuseRule = null;
          return Response.json({ error }, { status: 400 });
        }
        return Response.json({ ok: true });
      }
      if (url === "/api/approvals")
        return Response.json({ ...inbox, ...inboxOverride });
      if (url === "/api/approvals/floors") return Response.json(floors);
      if (url === "/api/settings/preferences/delegated-routine-policy")
        return Response.json({ required: false });
      if (url === "/api/host-access")
        return Response.json({
          connected: true,
          desktop: true,
          grants: [
            {
              id: "host-grant-projects",
              botId: "*",
              actorId: "me",
              displayName: "Projects",
              root: "/tmp/Projects",
            },
          ],
          pending: [],
        });
      if (url.startsWith("/api/agents"))
        return Response.json({ agents: [{ id: "shopper-bot", name: "Shop" }] });
      if (url === "/api/me")
        return Response.json({
          user: { id: "me", email: "me@example.test", role },
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

/** A screen in a router of one route, for the links it holds. */
function draw(
  screen: ReactNode = <ApprovalSettings />,
  edition: "team" | "personal" = "team",
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), { edition });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => screen }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("team rules are locked for members, and the mode replaces the old switches", async () => {
  const view = draw(<ApprovalSettings />);
  await view.findByText("Team rule: Share on Drive");
  const mine = view.getByRole("combobox", {
    name: "Behaviour for Allow: Any action on Gmail",
  });
  expect(mine.textContent).toContain("Allow");
  expect(view.getAllByText("Locked").length).toBeGreaterThan(0);
  expect(
    view.getByRole("button", { name: /^Auto/ }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(view.getByRole("button", { name: /^Manual/ })).toBeTruthy();
  expect(view.queryByRole("switch", { name: "Auto-review" })).toBeNull();
  expect(
    view.getByRole("combobox", { name: "Commands on your computer" })
      .textContent,
  ).toContain("Follow the mode");
  expect(view.queryByText("Team settings")).toBeNull();
});

test("every approvals row has an icon: the app mark, a type icon, and the two delegated switches", async () => {
  role = "admin";
  inboxOverride = {
    rules: [
      {
        id: "app-rule",
        botId: "*",
        toolRef: "mcp/gmail/*",
        effect: "*",
        scope: "*",
        behaviour: "allow",
      },
      {
        id: "host-rule",
        botId: "*",
        toolRef: "host/*",
        effect: "*",
        scope: "*",
        behaviour: "ask",
      },
    ],
  };
  const view = draw(<ApprovalSettings />);
  await view.findByText("Allow: Any action on Gmail");
  const icons = view.getAllByTestId("approval-rule-icon");
  const app = icons.find((icon) => icon.getAttribute("data-app") === "gmail");
  const generic = icons.find((icon) => icon.getAttribute("data-app") === "");
  expect(app?.querySelector('[data-approval-mark="gmail"]')).toBeTruthy();
  expect(generic).toBeTruthy();
  expect(view.getByTestId("delegated-routine-icon")).toBeTruthy();
  expect(view.getByTestId("delegated-routine-admin-icon")).toBeTruthy();
});

test("a member changes a saved rule in place", async () => {
  const view = draw(<ApprovalSettings />);
  const mine = await view.findByRole("combobox", {
    name: "Behaviour for Allow: Any action on Gmail",
  });
  const user = userEvent.setup({ document });
  await user.click(mine);
  await user.click(
    await view.findByRole("option", { name: "Hand off to you" }),
  );
  await waitFor(() =>
    expect(sent).toContainEqual({
      path: "/api/approvals/rules/mine",
      method: "PATCH",
      body: { behaviour: "hand_off" },
    }),
  );
  expect(
    view.queryByRole("combobox", { name: "Behaviour for Share on Drive" }),
  ).toBeNull();
});

test("a member adds a rule with one of the four behaviours", async () => {
  const view = draw(<ApprovalSettings />);
  await view.findAllByText("Add a rule");
  const user = userEvent.setup({ document });
  // Two triggers are drawn for the two layouts (header on a desktop, under the card on a phone);
  // only one is on screen at a time. Either opens the same dialog.
  await user.click(view.getAllByRole("button", { name: /Add a rule/ })[0]);
  await user.type(
    await view.findByRole("textbox", { name: "Tool or app" }),
    "mcp/slack/*",
  );
  // Rules here apply to every Bot, so there is no Bot to name.
  expect(view.queryByRole("textbox", { name: "Agent" })).toBeNull();
  await user.click(view.getByRole("combobox", { name: "Behaviour" }));
  await user.click(
    await view.findByRole("option", { name: "Take action if pre-approved" }),
  );
  await user.click(view.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      path: "/api/approvals/rules",
      method: "POST",
      body: {
        botId: "*",
        toolRef: "mcp/slack/*",
        effect: "*",
        scope: "*",
        behaviour: "pre_approved",
      },
    }),
  );
});

test("a rule that is not saved keeps the dialog open, with what was typed and why", async () => {
  refuseRule = "That tool is not one an agent can use.";
  const view = draw(<ApprovalSettings />);
  await view.findAllByText("Add a rule");
  const user = userEvent.setup({ document });
  // Two triggers are drawn for the two layouts (header on a desktop, under the card on a phone);
  // only one is on screen at a time. Either opens the same dialog.
  await user.click(view.getAllByRole("button", { name: /Add a rule/ })[0]);
  await user.type(
    await view.findByRole("textbox", { name: "Tool or app" }),
    "mcp/nowhere/*",
  );
  await user.click(view.getByRole("button", { name: "Save rule" }));
  const dialog = await view.findByRole("dialog");
  expect((await within(dialog).findByRole("alert")).textContent).toContain(
    "That tool is not one an agent can use.",
  );
  expect(
    (
      within(dialog).getByRole("textbox", {
        name: "Tool or app",
      }) as HTMLInputElement
    ).value,
  ).toBe("mcp/nowhere/*");
  // Saved the second time, the dialog closes.
  await user.click(within(dialog).getByRole("button", { name: "Save rule" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(
    sent.filter((request) => request.path === "/api/approvals/rules"),
  ).toHaveLength(2);
});

test("two rules for one tool are told apart by the rest of what they match, never cut short", async () => {
  inboxOverride = {
    rules: [
      {
        id: "anywhere",
        botId: "*",
        toolRef: "computer_click",
        effect: "*",
        scope: "*",
        behaviour: "ask",
      },
      {
        id: "one-site",
        botId: "*",
        toolRef: "computer_click",
        effect: "write",
        scope: "a-very-long-shop-name.example",
        behaviour: "allow",
      },
    ],
  };
  const view = draw(<ApprovalSettings />);
  const match = await view.findByText(
    "Any agent · a-very-long-shop-name.example · write",
  );
  expect(match.className).toContain("line-clamp-none");
  // The behaviour and the action are the row's title; the detail line tells them apart.
  expect(view.getByText("Ask before: Click")).toBeTruthy();
  expect(view.getByText("Allow: Click")).toBeTruthy();
});

test("the mode and command rows say what they do, and the delegated rows keep their sentences for a screen reader", async () => {
  const view = draw(<ApprovalSettings />);
  await view.findByText("Approval mode");
  const visible = view.container.textContent ?? "";
  expect(visible).toContain(
    "Auto: the agent works on its own inside the granted folder and only stops for what is risky. Manual: asks the first time for each kind of action and remembers until the end of the conversation. Full access: the agent acts anywhere on this computer without asking, except team rules.",
  );
  expect(visible).toContain('Or choose "Never run" to block all of them.');
  // The two delegated rows keep the sentence for a screen reader, where the switch's description
  // reads it; it is not drawn on the page.
  expect(
    view.getByText(/When an agent improves one of your skills/).className,
  ).toContain("sr-only");
  expect(
    view.getByText(/Ask before a team leader creates a routine/).className,
  ).toContain("sr-only");
  const trigger = view.getByRole("combobox", {
    name: "Commands on your computer",
  });
  expect(trigger.textContent).toContain("Follow the mode");
});

test("with personal rules switched off by the team, they are shown as not applying and none can be added", async () => {
  inboxOverride = {
    team: { ...inbox.team, customRulesEnabled: false },
  };
  const view = draw(<ApprovalSettings />);
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", {
      name: "Help for Rules for every agent",
    }),
  );
  expect(
    await view.findByText(
      /An admin has turned off personal rules\. Yours are kept but don't apply\./,
    ),
  ).toBeTruthy();
  expect(view.queryByText("Add a rule")).toBeNull();
});

test("an administrator is told where team settings are", async () => {
  role = "admin";
  const view = draw(<ApprovalSettings />);
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", {
      name: "Help for Rules for every agent",
    }),
  );
  const link = await view.findByRole("link", { name: "Admin → Approvals" });
  expect(link.getAttribute("href")).toBe("/admin/approvals");
});

test("the personal edition's one person is not pointed at an Admin it does not have", async () => {
  role = "admin";
  const served = global.fetch;
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(path) === "/api/capabilities"
        ? Response.json({ edition: "personal" })
        : served(path, init),
    { preconnect: originalFetch.preconnect },
  );
  const view = draw(<ApprovalSettings />, "personal");
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", {
      name: "Help for Rules for every agent",
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.queryByRole("link", { name: "Admin → Approvals" })).toBeNull();
});

test("a member is not pointed at Admin", async () => {
  const view = draw(<ApprovalSettings />);
  await view.findByText("Rules for every agent");
  expect(view.queryByRole("link", { name: "Admin → Approvals" })).toBeNull();
});

test("rules for every agent point to where rules for a single agent are", async () => {
  inboxOverride = {
    rules: [
      ...inbox.rules,
      {
        id: "one-bot",
        botId: "shopper-bot",
        toolRef: "computer_click",
        effect: "*",
        scope: "*",
        behaviour: "ask",
      },
    ],
  };
  const view = draw(<ApprovalSettings />);
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", {
      name: "Help for Rules for every agent",
    }),
  );
  const link = await view.findByRole("link", { name: "that agent's page" });
  expect(link.getAttribute("href")).toBe("/bots");
  // A rule naming one Bot lives on that Bot's page, not here.
  expect(
    view.queryByRole("combobox", { name: "Behaviour for Ask before: Click" }),
  ).toBeNull();
});

test("a rule naming no agent this person can open is listed so it can be removed", async () => {
  inboxOverride = {
    rules: [
      ...inbox.rules,
      {
        id: "orphan",
        botId: "Shopper",
        toolRef: "computer_click",
        effect: "*",
        scope: "*",
        behaviour: "allow",
      },
    ],
  };
  const view = draw(<ApprovalSettings />);
  expect(await view.findByText("Rules for other agents")).toBeTruthy();
  expect(
    view.getByRole("combobox", { name: "Behaviour for Allow: Click" }),
  ).toBeTruthy();
});

test("a pending change is drawn in the conversation where the action was, and decided there", async () => {
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <InlineApproval toolCallId="pay-call" fallback={<p>Clicked on page</p>} />
      <InlineApproval
        toolCallId="other-call"
        fallback={<p>Filled in field</p>}
      />
    </QueryClientProvider>,
  );
  await view.findByRole("region", { name: "Waiting for your approval" });
  expect(view.getByText("Click on shop.example")).toBeTruthy();
  // Another call's line is left to its own renderer.
  expect(view.getByText("Filled in field")).toBeTruthy();
  expect(view.queryByText("Clicked on page")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "I did it myself" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      path: "/api/approvals/request-1/decision",
      method: "POST",
      body: { decision: "handled" },
    }),
  );
});

test("in the real transcript shape a waiting click is folded into browser activity, so its card is drawn beside the group", async () => {
  // What the channel transcript builds from the conversation: a navigate that finished and the
  // click the chat stopped on, unanswered, grouped into one browser-activity line.
  const items = groupToolSteps(
    toVisibleChatItems([
      { id: "u1", role: "user", content: "Order a pizza on httpbin" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "nav-call",
            type: "function",
            function: {
              name: "computer_navigate",
              arguments: '{"url":"https://httpbin.org/forms/post"}',
            },
          },
          {
            id: "pay-call",
            type: "function",
            function: {
              name: "computer_click",
              arguments: '{"ref":"e7","snapshotId":3}',
            },
          },
        ],
      },
      {
        id: "t1",
        role: "tool",
        toolCallId: "nav-call",
        content: '{"ok":true,"url":"https://httpbin.org/forms/post"}',
      },
    ] as never),
    // Browser steps fold whatever the app draws, so nothing else needs naming here.
    () => false,
  );
  const group = items.find((item) => item.kind === "tools");
  if (group?.kind !== "tools") throw new Error("no tool group");
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {/* ToolActivity mounts the waiting cards beside its folded line itself. */}
      <ToolActivity group={group} active={false} />
    </QueryClientProvider>,
  );
  await view.findByRole("region", { name: "Waiting for your approval" });
  // Only the waiting call gets a card; the finished navigate does not.
  expect(
    view.getAllByRole("region", { name: "Waiting for your approval" }),
  ).toHaveLength(1);
  expect(view.getByRole("button", { name: "I did it myself" })).toBeTruthy();
});

test("personal approvals keep the person's controls without team-only explanations or shared agents", async () => {
  inboxOverride = {
    teamRules: [],
    team: { enforceAutoReview: false, customRulesEnabled: true },
    hostCommands: "allow",
  };
  const view = draw(
    <>
      <ApprovalSettings />
      <TeamBotConsents />
    </>,
    "personal",
  );
  await view.findByText("Rules for every agent");
  expect(view.queryByText(/Team rules are locked/)).toBeNull();
  expect(view.queryByText("Shared agents")).toBeNull();
  expect(view.getByRole("button", { name: /^Auto/ })).toBeTruthy();
  expect(view.getByRole("button", { name: /^Manual/ })).toBeTruthy();
  expect(
    view.getByRole("combobox", { name: "Commands on your computer" }),
  ).toBeTruthy();
});
test("team approvals still show the shared agent account controls", async () => {
  const view = draw(<TeamBotConsents />);
  expect(await view.findByText("Shared agents")).toBeTruthy();
  expect(view.getByRole("button", { name: "Reset" })).toBeTruthy();
});

/*
 * #625: the page explains the two modes and puts the fixed floors on screen, whatever the edition.
 */
test.each(["team", "personal"] as const)(
  "the %s edition explains the mode and lists the fixed floors",
  async (edition) => {
    inboxOverride = {
      teamRules: [],
      team: { enforceAutoReview: false, customRulesEnabled: true },
    };
    const view = draw(<ApprovalSettings />, edition);
    const user = userEvent.setup({ document });
    await user.click(
      await view.findByRole("button", {
        name: "Help for Before an agent acts",
      }),
    );
    const said = () =>
      (view.baseElement.textContent ?? "").replace(/\s+/g, " ");
    expect(said()).toContain(
      "Auto lets the agent work on its own and stops only for what is risky. Manual asks the first time for each kind of action in a conversation. Some things always ask, whatever the mode.",
    );
    await user.keyboard("{Escape}");
    expect(view.getByText("What asks before it happens")).toBeTruthy();
    expect(view.getByText("Delete for good")).toBeTruthy();
    expect(view.getByText("Git hooks and config")).toBeTruthy();
    expect(view.getByText("Blocked")).toBeTruthy();
    expect(
      view.getByText(
        "Team rules and kinds closed by an admin appear here, locked.",
      ),
    ).toBeTruthy();
  },
);

/*
 * FOUND IN THE 1.0 RC1 MAC PASS: a rule saved from an approval card's "Always allow here" was
 * titled by its tool id ("computer_click", "composio-gmail/GMAIL_SEND_EMAIL" over "on
 * composio-gmail"). It is titled in the words the card used for the same action.
 */
test("a saved rule is titled in its approval card's words, never by its tool id", async () => {
  inboxOverride = {
    rules: [
      {
        id: "click-here",
        botId: "*",
        toolRef: "computer_click",
        effect: "*",
        scope: "en.wikipedia.org",
        behaviour: "allow",
      },
      {
        id: "send-mail",
        botId: "*",
        toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
        effect: "*",
        scope: "composio-gmail",
        behaviour: "allow",
      },
    ],
    teamRules: [],
  };
  const view = draw(<ApprovalSettings />);
  expect(
    await view.findByRole("combobox", {
      name: "Behaviour for Allow: Click",
    }),
  ).toBeTruthy();
  expect(view.getByText("Allow: Click")).toBeTruthy();
  expect(view.getByText("Any agent · en.wikipedia.org")).toBeTruthy();
  expect(view.getByText("Allow: Send email on Gmail")).toBeTruthy();
  const text = view.container.textContent ?? "";
  expect(text).not.toContain("computer_click");
  expect(text).not.toContain("composio");
  expect(text).not.toContain("GMAIL_SEND_EMAIL");
});

/*
 * #595: the rule rows in the 30/11 design say the action with the behaviour in the title, and
 * "who · app · read/write" beneath. The locked team rule is a sentence, not the raw tool name.
 */
const figmaRules = {
  rules: [
    {
      id: "gmail",
      botId: "*",
      toolRef: "mcp/gmail/send_email",
      effect: "write",
      scope: "*",
      behaviour: "ask",
    },
    {
      id: "projects",
      botId: "*",
      toolRef: "host/read_file",
      effect: "read",
      scope: "host-grant-projects",
      behaviour: "allow",
    },
  ],
  teamRules: [
    {
      id: "pay",
      botId: "*",
      toolRef: "computer_pay",
      effect: "write",
      scope: "*",
      behaviour: "ask",
    },
  ],
};

test("the rule rows say the action and the selector speaks Ask and Allow", async () => {
  inboxOverride = figmaRules;
  const view = draw(<ApprovalSettings />);
  expect(
    await view.findByText("Ask before sending email from Gmail"),
  ).toBeTruthy();
  expect(view.getByText("Any agent · Gmail · write")).toBeTruthy();
  expect(
    view.getByText("Let reading files in the Projects folder"),
  ).toBeTruthy();
  expect(view.getByText("Any agent · folder · read")).toBeTruthy();
  expect(view.getByText("Team rule: never pay without approval")).toBeTruthy();
  expect(view.queryByText("Pay")).toBeNull();
  const ask = view.getByRole("combobox", {
    name: "Behaviour for Ask before sending email from Gmail",
  });
  expect(ask.textContent).toContain("Ask");
  const allow = view.getByRole("combobox", {
    name: "Behaviour for Let reading files in the Projects folder",
  });
  expect(allow.textContent).toContain("Allow");
});

test("the rule rows speak the same in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    inboxOverride = figmaRules;
    const view = draw(<ApprovalSettings />);
    expect(
      await view.findByText("Perguntar antes de enviar e-mail no Gmail"),
    ).toBeTruthy();
    expect(view.getByText("Qualquer agente · Gmail · escrita")).toBeTruthy();
    expect(
      view.getByText("Deixar ler arquivos da pasta Projects"),
    ).toBeTruthy();
    expect(view.getByText("Qualquer agente · pasta · leitura")).toBeTruthy();
    expect(
      view.getByText("Regra da equipe: nunca pagar sem aprovação"),
    ).toBeTruthy();
    expect(view.queryByText("Pay")).toBeNull();
    const ask = view.getByRole("combobox", {
      name: "Comportamento para Perguntar antes de enviar e-mail no Gmail",
    });
    expect(ask.textContent).toContain("Perguntar");
    const allow = view.getByRole("combobox", {
      name: "Comportamento para Deixar ler arquivos da pasta Projects",
    });
    expect(allow.textContent).toContain("Permitir");
  } finally {
    await i18n.changeLanguage("en");
  }
});
