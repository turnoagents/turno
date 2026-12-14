/**
 * #458 (v2), point 2: coming back to a Bot twice lands in the SAME conversation.
 *
 * THE SCREEN THAT MADE FOURTEEN. The Bot's own page linked "Message <name>" to `/channel/new`, which
 * creates a conversation on its first message: every visit made another, and nothing marked any of
 * them as the Bot's. The sidebar's Bot row already asked `GET /api/channels/:agentId/main`, the
 * server's find-or-create. The page now uses the same call through `useOpenMainConversation`.
 *
 * What is asserted here is the id the person lands on, twice, and that no create leaves the page.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as startModule from "@/lib/channels/start";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;

/** The server's find-or-create: the first ask makes the main, later asks answer the same id. */
function stubServer(): { calls: string[] } {
  const calls: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === "/api/channels/agent-1/main") {
        // The server's own promise: the same conversation, however many times it is asked.
        return Response.json({
          channel: { id: "channel-main-1", agentIds: ["agent-1"] },
        });
      }
      if (url.pathname === "/api/channels" && method === "POST") {
        return Response.json(
          { channel: { id: "channel-created", agentIds: ["agent-1"] } },
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  return { calls };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function ChannelScreen() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  return <p>conversa {channelId}</p>;
}

/**
 * The Bot page, as far as the row is concerned: the "Message <name>" row with the router in scope,
 * which is what `useOpenMainConversation` navigates with.
 */
function BotPage() {
  /*
   * READ FROM THE MODULE, NOT A NAMED IMPORT. On the base the hook does not exist, and a named
   * import of a missing export aborts the file with a module error before any test can say what is
   * wrong. Through the namespace the absence is a failed expectation in the test that cares.
   */
  const useOpenMain = startModule.useOpenMainConversation;
  const openMain = useOpenMain();
  return (
    <button type="button" onClick={() => void openMain("agent-1")}>
      Message
    </button>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => rootRoute,
  component: ChannelScreen,
});
const otherRoute = createRoute({
  path: "/",
  getParentRoute: () => rootRoute,
  component: BotPage,
});

async function draw() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([channelRoute, otherRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return { ...view, router };
}

describe("returning to a Bot (#458)", () => {
  test("twice lands in the same conversation, and creates none", async () => {
    const { calls } = stubServer();
    const view = await draw();
    const person = userEvent.setup({ document });
    const row = view.getByRole("button", { name: "Message" });

    await person.click(row);
    await waitFor(() =>
      expect(view.container.textContent).toContain("conversa channel-main-1"),
    );

    // Back to the Bot's page — where the person came from — and in again.
    await act(async () => {
      await view.router.navigate({ to: "/" });
    });
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Message" })).toBeTruthy(),
    );
    await person.click(view.getByRole("button", { name: "Message" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call === "GET /api/channels/agent-1/main"),
      ).toHaveLength(2),
    );
    expect(view.container.textContent).toContain("conversa channel-main-1");
    expect(calls).not.toContain("POST /api/channels");
  });
});

/**
 * AND THE SCREEN USES IT. The hook above is only half: the Bot page's "Message <name>" row is what
 * the person actually presses, and on the base it links to `/channel/new`, whose first message
 * creates a conversation. This reads the page's own source so a regression to the link fails here
 * rather than after fourteen conversations.
 */
test("the hook that opens the main exists", () => {
  expect(typeof startModule.useOpenMainConversation).toBe("function");
});

test("the Bot page's Message row opens the main, and links nowhere that creates", () => {
  const source = readFileSync(
    join(import.meta.dir, "../src/components/bot-profile/profile.tsx"),
    "utf8",
  );
  expect(source).toContain("useOpenMainConversation");
  expect(source).toContain("openMain(agent.id)");
  // A link to the create-a-conversation route is the defect: it makes a channel on its first message.
  expect(source).not.toContain('to="/channel/new"');
});
