import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotsNavBadge } from "@/components/bot-profile/attention";
import { GroupChat } from "@/components/channels/group-chat";
import type { GroupMessage } from "@/lib/groups";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's question in a conversation with two Bots.
 *
 * The person asked Errand Helper which area to do first, and it asked them back. The question was
 * saved and the sidebar badge counted it, but the group conversation drew no question, so Answer on
 * the Bots page opened a conversation with nothing in it to answer and the badge could not be
 * cleared. It now waits above the composer, as it does in a conversation with one Bot, and what
 * the person sends answers it.
 *
 * The group, the inbox, the badge and the answer route are played at the HTTP boundary, the way the
 * server answers them (`server/tests/group-ask-person.integration.test.ts` holds the server to its
 * half). Everything above it is the real GroupChat and the real badge.
 */

const CHANNEL = "group-1";
const ERRANDS = "picked-harness";
const BUDGET = "budget-buddy";
const QUESTION =
  "Where are you starting, and which errands are downtown versus in Riverside?";
const WHY =
  "The best order depends on your starting point and where the errands are.";
const ANSWER =
  "From home. Dry cleaning is downtown, groceries are in Riverside.";
const REPLY = "Do downtown first, then Riverside on the way home.";

function line(
  id: string,
  agentId: string | null,
  text: string,
  status: GroupMessage["status"] = "completed",
): GroupMessage {
  return {
    id,
    channelId: CHANNEL,
    ownerUserId: "me",
    agentId,
    text,
    status,
    createdAt: new Date().toISOString(),
  };
}

let open = true;
let messages: GroupMessage[] = [];
let answers: unknown[] = [];
let groupSends: unknown[] = [];
const ME = {
  userId: "me",
  email: "me@example.test",
  name: null,
  creator: true,
};
const ALEX = {
  userId: "u2",
  email: "alex@example.test",
  name: "Alex",
  creator: false,
};
let people: Array<{
  userId: string;
  email: string;
  name: string | null;
  creator: boolean;
}> = [ME];
let mentionOnly = true;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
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
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/me")
      return Response.json({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    if (url.pathname === "/api/agents")
      return Response.json({
        agents: [
          { id: ERRANDS, name: "Errand Helper", avatarSeed: "personal" },
          { id: BUDGET, name: "Budget Buddy", avatarSeed: BUDGET },
        ],
      });
    if (url.pathname === `/api/groups/${CHANNEL}`) {
      if (method === "POST") {
        groupSends.push(JSON.parse(String(init?.body)));
        return Response.json({ queued: true }, { status: 202 });
      }
      return Response.json({
        bots: [
          { id: ERRANDS, name: "Errand Helper" },
          { id: BUDGET, name: "Budget Buddy" },
        ],
        people,
        mentionOnly,
        messages,
      });
    }
    if (url.pathname === "/api/approvals")
      return Response.json({
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: open
          ? [
              {
                id: "q-1",
                botId: ERRANDS,
                conversationBotId: ERRANDS,
                // The Bot's own thread in the group, not the channel's.
                threadId: "errand-helper-group-thread",
                channelId: CHANNEL,
                question: QUESTION,
                why: WHY,
                createdAt: "2026-11-08T05:16:39.000Z",
              },
            ]
          : [],
      });
    if (url.pathname === "/api/bots/attention")
      return Response.json({
        lastPingId: null,
        bots: [
          {
            agentId: ERRANDS,
            name: "Errand Helper",
            questions: open ? 1 : 0,
            approvals: 0,
            handoffs: 0,
            unread: 0,
            paused: false,
            notify: "none",
            items: 0,
            tasks: { needsInput: 0, ready: 0, failed: 0 },
          },
        ],
      });
    // As the server answers a group question: closed, the answer posted to the group, and the Bot
    // that asked queued to answer it there.
    if (url.pathname === "/api/approvals/questions/q-1/respond") {
      answers.push(JSON.parse(String(init?.body)));
      open = false;
      messages = [
        ...messages,
        line("person-response:q-1", null, ANSWER),
        line(`person-response:q-1:${ERRANDS}`, ERRANDS, REPLY),
      ];
      return Response.json({ id: "q-1", queued: true });
    }
    throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
  }) as typeof fetch;
});
beforeEach(() => {
  queryClient.clear();
  open = true;
  answers = [];
  groupSends = [];
  people = [ME];
  mentionOnly = true;
  messages = [
    line(
      "m-1",
      null,
      "@Errand Helper which area should I do first on Saturday, downtown or Riverside? One sentence.",
    ),
    line(
      `m-1:${ERRANDS}`,
      ERRANDS,
      "Where are you starting, and which errands are in each area?",
    ),
  ];
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function conversation() {
  // The waiting line's Open link is a router link; the real app has this route.
  const root = createRootRoute({ component: Outlet });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <GroupChat channelId={CHANNEL} />,
  });
  const bot = createRoute({
    getParentRoute: () => root,
    path: "/bots/$agentId",
    component: () => null,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([index, bot]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <BotsNavBadge />
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("with two people, the composer asks for @ to call a Bot", async () => {
  people = [ME, ALEX];
  const view = conversation();
  await view.findByRole("textbox", { name: "Message" });
  expect(view.container.innerHTML).toContain("use @ to call an agent");
});

test("with the switch off, the composer has no @ hint and the group follows the old rule", async () => {
  people = [ME, ALEX];
  mentionOnly = false;
  messages = [];
  open = false;
  const view = conversation();
  await view.findByRole("textbox", { name: "Message" });
  expect(view.container.innerHTML).not.toContain("use @ to call an agent");
  expect(view.container.innerHTML).toContain("Every agent answers in turn");
});

test("with two people, the empty group explains that no @ stays with the people", async () => {
  people = [ME, ALEX];
  messages = [];
  open = false;
  const view = conversation();
  expect(await view.findByText(/without @/)).toBeTruthy();
  expect(view.container.innerHTML).toContain("use @ to call an agent");
});

test("an agent's question waits in the group, and answering it there clears the badge", async () => {
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });

  // The question is in the conversation it was asked in, with why it was asked.
  const card = await view.findByRole("region", {
    name: "Errand Helper is waiting on your answer",
  });
  expect(card.textContent).toContain(QUESTION);
  expect(card.textContent).toContain(WHY);
  await view.findByRole("img", { name: "1 thing needs you" });

  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    ANSWER,
  );
  await user.click(view.getByRole("button", { name: "Send message" }));

  // What they sent is the answer to the question, not a new message to every Bot.
  await waitFor(() => expect(answers).toEqual([{ response: ANSWER }]));
  expect(groupSends).toEqual([]);
  // Answered: the card and the badge go, and the Bot's answer to it is in the conversation.
  await waitFor(() =>
    expect(
      view.queryByRole("region", {
        name: "Errand Helper is waiting on your answer",
      }),
    ).toBeNull(),
  );
  await waitFor(() =>
    expect(view.queryByRole("img", { name: /needs? you/ })).toBeNull(),
  );
  await view.findByText(ANSWER);
  await view.findByText(REPLY);
});

/*
 * #1827: the Open link belongs to the person whose turn it was. A teammate reading the same group
 * gets the neutral line, not a link to a page with nothing of theirs to answer.
 */
test("a waiting Bot gives the Open link only to the person whose turn it is", async () => {
  people = [ME, ALEX];
  messages = [
    {
      ...line("waiting-mine", ERRANDS, "", "waiting"),
      ownerUserId: ME.userId,
    },
  ];
  const view = conversation();
  await view.findByText("Waiting for your response.");
  expect(view.getByRole("link", { name: "Open Errand Helper" })).toBeTruthy();
});

test("another member reads the neutral waiting line, without a link", async () => {
  people = [ME, ALEX];
  messages = [
    {
      ...line("waiting-theirs", ERRANDS, "", "waiting"),
      ownerUserId: ALEX.userId,
    },
  ];
  const view = conversation();
  await view.findByText("Waiting for someone else to answer.");
  expect(view.queryByRole("link", { name: "Open Errand Helper" })).toBeNull();
});

test("a declined group share is a quiet status notice, not a destructive alert", async () => {
  messages = [
    {
      ...line(
        "declined",
        ERRANDS,
        "Alex chose not to share this reply.",
        "failed",
      ),
      declined: true,
    },
  ];
  const view = conversation();
  const notice = await view.findByText("Alex chose not to share this reply.");
  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.className).toContain("text-muted-foreground");
  expect(notice.className).not.toContain("text-destructive");
});
