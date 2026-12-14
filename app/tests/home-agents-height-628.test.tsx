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
import { cleanup, render } from "@testing-library/react";
import { HomeAgents } from "@/components/agents/home-agents";
import type { AgentProfile } from "@/lib/agents/queries";
import { channelKeys } from "@/lib/channels/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * The Home's agent list takes the height of what it holds (#628 r3).
 *
 * It used to be a fixed 214 px box — three whole rows — so four agents left two empty rows under
 * their cards. The fixed height stays only in the loading skeleton, where there is no content to
 * follow and the page would otherwise jump when the cards arrive.
 */

const AGENT: AgentProfile = {
  avatarSeed: "ada-bot",
  builtIn: false,
  canManage: true,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  hidden: false,
  id: "ada-bot",
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  mine: true,
  name: "Ada's Bot",
  pinned: false,
  roleDescription: "Helps with the day.",
  systemOwned: false,
  title: "Assistant",
  visibility: "private",
};

const many = (count: number): AgentProfile[] =>
  Array.from({ length: count }, (_, index) => ({
    ...AGENT,
    id: `agent-${index}`,
    name: `Agent ${index}`,
    avatarSeed: `seed-${index}`,
  }));

/** What the home route draws, changed before each render. */
let scene: { agents: AgentProfile[]; loading: boolean } = {
  agents: [],
  loading: false,
};

const rootRoute = createRootRoute({ component: Outlet });
const homeRoute = createRoute({
  component: () => (
    <HomeAgents agents={scene.agents} boxed loading={scene.loading} />
  ),
  getParentRoute: () => rootRoute,
  path: "/",
});
const routeTree = rootRoute.addChildren([homeRoute]);

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(next: { agents?: AgentProfile[]; loading?: boolean } = {}) {
  scene = {
    agents: next.agents ?? [],
    loading: next.loading ?? false,
  };
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(channelKeys.list(), {
    pageParams: [""],
    pages: [{ channels: [], nextCursor: null }],
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree,
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

test("four agents take one row, not the fixed three", async () => {
  const view = draw({ agents: many(4) });
  const list = await view.findByTestId("home-agents-list");
  expect(list.className).toContain("max-h-[214px]");
  expect(list.className.split(" ")).not.toContain("h-[214px]");
});

test("twelve agents still keep the list at three rows", async () => {
  const view = draw({ agents: many(12) });
  const list = await view.findByTestId("home-agents-list");
  expect(list.className).toContain("max-h-[214px]");
  expect(list.children).toHaveLength(12);
});

test("the loading skeleton keeps the 214 px reserve", async () => {
  const view = draw({ agents: [], loading: true });
  const skeleton = await view.findByTestId("home-agents-skeleton");
  expect(skeleton.className).toContain("h-[214px]");
  expect(view.queryByTestId("home-agents-list")).toBeNull();
});

test("nothing is drawn with no agents and nothing on the way", () => {
  const view = draw({ agents: [] });
  expect(view.queryByTestId("home-agents-list")).toBeNull();
  expect(view.queryByTestId("home-agents-skeleton")).toBeNull();
});
