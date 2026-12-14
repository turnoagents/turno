import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { settleReactWork } from "./settle-react-work";

/**
 * #377, D21 — no socket is opened by a mount React throws away.
 *
 * In development StrictMode mounts, unmounts and mounts again. A socket opened synchronously on the
 * discarded mount was closed while still CONNECTING, which WebKit logs as "WebSocket is closed
 * before the connection is established" on every screen. Opening it one task later means the
 * discarded mount never opens one; the live mount does, and still reconnects.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const realWebSocket = globalThis.WebSocket;
const opened: string[] = [];

class RecordingSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    opened.push(url);
  }
  close() {}
}

function Subscribe({ id }: { id: string }) {
  useChannelEvents();
  return <p data-testid="mounted">{id}</p>;
}

function draw(strict = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute();
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <Subscribe id="one" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    context: { queryClient: client },
    history: createMemoryHistory({ initialEntries: ["/"] }),
  } as never);
  const tree = (
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

test("under StrictMode the discarded mount opens no socket, so WebKit has nothing to report", async () => {
  opened.length = 0;
  globalThis.WebSocket = RecordingSocket as unknown as typeof WebSocket;
  try {
    const view = draw(true);
    await waitFor(() => expect(view.getByTestId("mounted")).toBeTruthy());
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    // StrictMode mounts, unmounts and mounts again. The unmounted one opened a socket that was
    // closed while still connecting — the console warning — so only the live mount may open one.
    expect(opened.length).toBe(1);
    // The socket names what this page understands in its query (a WebSocket takes no header).
    const socket = new URL(opened[0] ?? "");
    expect(socket.pathname).toBe("/api/channels/events");
    expect(socket.searchParams.get("capabilities")).toContain(
      "computer-step-taken",
    );
  } finally {
    globalThis.WebSocket = realWebSocket;
  }
});

test("a mount that goes away before the task runs opens no socket", async () => {
  opened.length = 0;
  globalThis.WebSocket = RecordingSocket as unknown as typeof WebSocket;
  try {
    const view = draw();
    view.unmount();
    await settleReactWork();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(opened).toEqual([]);
  } finally {
    globalThis.WebSocket = realWebSocket;
  }
});
