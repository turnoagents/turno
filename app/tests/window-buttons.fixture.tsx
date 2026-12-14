import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppFrame } from "@/components/frame/app-frame";
import { PageShell } from "@/components/layout/page-shell";

/**
 * The app's frame around a page, as `_authed/_app` draws it, as a page of its own for
 * window-buttons.test.tsx to bundle and load in Chromium. OpenBot's API is a fake that
 * answers in the shapes the real endpoints return, and the live socket never connects.
 *
 * `?path=<path>` picks the page the frame opens on.
 */
const params = new URLSearchParams(location.search);
const path = params.get("path") ?? "/";

const now = "2026-10-27T10:00:00.000Z";

function channel(id: string, agentIds: string[], summary: string) {
  return {
    id,
    name: agentIds.length > 1 ? "Ops group" : "Inbox agent",
    agentIds,
    threadId: `t-${id}`,
    active: true,
    lastMessageAt: now,
    summary,
    lastMessage: summary,
    lastMessageAgentId: null,
    createdAt: now,
    pinned: false,
    lastReadAt: now,
  };
}

const bodies: Record<string, unknown> = {
  "/api/me": {
    user: {
      id: "u-1",
      name: "Pat Example",
      email: "pat@example.com",
      role: "admin",
      onboarding: null,
    },
  },
  "/api/capabilities": { transcription: true },
  "/api/settings/preferences": {
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: true,
    },
  },
  "/api/channels": {
    channels: [
      channel("c-1", ["b-1"], "Renewal for the studio policy"),
      channel("g-1", ["b-1", "b-2"], "Kiln repair plan"),
    ],
    nextCursor: null,
  },
  "/api/bots/attention": { bots: [], lastPingId: null },
  "/api/agents": {
    agents: [
      { id: "b-1", name: "Inbox agent" },
      { id: "b-2", name: "Ops agent" },
    ],
  },
};

window.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input), location.href);
  if (url.pathname in bodies) return Response.json(bodies[url.pathname]);
  return Response.json({ error: "not served" }, { status: 404 });
}) as typeof fetch;

/** The frame keeps OpenBot's live socket open; here it never connects. */
class QuietSocket {
  onopen: unknown = null;
  onclose: unknown = null;
  onmessage: unknown = null;
  onerror: unknown = null;
  readyState = 0;
  close() {}
  send() {}
  addEventListener() {}
  removeEventListener() {}
}
window.WebSocket = QuietSocket as unknown as typeof WebSocket;

/*
 * `?update=1`: the desktop app offers a new version, as the IPC Tauri injects
 * (`__TAURI_INTERNALS__`) answers it, so the update notice is drawn across the top.
 */
if (params.get("update") === "1")
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ =
    {
      invoke: async (command: string) => {
        if (command === "plugin:openbot-desktop|update_offer")
          return {
            version: "1.0.3",
            current: "1.0.2",
            installing: null,
            updatesItself: true,
            ready: { state: "ready" },
          };
        throw `command ${command} not found`;
      },
      transformCallback: () => 0,
    };

const rootRoute = createRootRoute({
  component: () => (
    <AppFrame>
      <Outlet />
    </AppFrame>
  ),
});
const page = (routePath: string, body: () => React.ReactNode) =>
  createRoute({
    path: routePath,
    getParentRoute: () => rootRoute,
    component: body,
  });
/* Routines had its own address while more than one look shipped; it is a page of its own now. */
const routinesRoute = createRoute({
  path: "/routines",
  getParentRoute: () => rootRoute,
  component: () => (
    <PageShell title="Routines">
      <p data-page="">The routines</p>
    </PageShell>
  ),
});
const router = createRouter({
  routeTree: rootRoute.addChildren([
    page("/", () => <h1 data-page="">Start a conversation</h1>),
    page("/bots", () => (
      <PageShell
        backButton={{ label: "Home", linkProps: { to: "/" } }}
        description="Your agents and the ones shared with you."
        title="Agents"
      >
        <p data-page="">The roster</p>
      </PageShell>
    )),
    page("/channel/$channelId", () => <p data-page="">A conversation</p>),
    routinesRoute,
  ]),
  history: createMemoryHistory({ initialEntries: [path] }),
});
const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
