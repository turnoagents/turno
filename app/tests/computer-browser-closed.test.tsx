import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ComputerView } from "@/components/computer/computer-view";
import { LiveScreen } from "@/components/computer/live-screen";

/**
 * The panel only LOOKS at a browser (#277).
 *
 * After Stop, or after the idle close, a conversation that is open used to bring the browser straight
 * back: its once-a-second screenshot made the computer launch Chromium (108 MiB, 826 with a page, 91 after
 * Stop, 712 again twelve seconds later). The computer now answers "the browser is closed" and the panel
 * draws that as a state. This file pins the panel's half: it says so calmly, it asks for nothing that
 * could open a browser, and it shows the screen again by itself when the Bot opens one.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static all: SocketDouble[] = [];

  readyState = SocketDouble.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(_url: string) {
    SocketDouble.all.push(this);
    queueMicrotask(() => this.onopen?.());
  }

  send() {}

  close() {
    this.readyState = SocketDouble.CLOSED;
  }
}

let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
let originalIntersectionObserver: typeof IntersectionObserver | undefined;
let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
let originalDecode: typeof HTMLImageElement.prototype.decode;

beforeAll(() => {
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
  originalWebSocket = globalThis.WebSocket;
  originalIntersectionObserver = globalThis.IntersectionObserver;
  originalGetContext = HTMLCanvasElement.prototype.getContext;
  originalDecode = HTMLImageElement.prototype.decode;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
  Reflect.deleteProperty(globalThis, "IntersectionObserver");
  HTMLImageElement.prototype.decode = () => Promise.resolve();
});

afterEach(() => {
  cleanup();
  SocketDouble.all = [];
  globalThis.fetch = originalFetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  if (originalIntersectionObserver)
    globalThis.IntersectionObserver = originalIntersectionObserver;
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  HTMLImageElement.prototype.decode = originalDecode;
  GlobalRegistrator.unregister();
});

function renderWithQueries(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

const control = {
  holder: "bot",
  since: new Date(0).toISOString(),
  requested: false,
};

/** Every request the panel makes, as "METHOD path", so a test can say what it never asked for. */
function serve(answer: (path: string) => Response | undefined) {
  const requests: string[] = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    requests.push(`${init?.method ?? "GET"} ${path}`);
    const given = answer(path);
    if (given) return given;
    if (path.endsWith("/control")) return Response.json(control);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return requests;
}

const closed = () => Response.json({ ready: true, browserClosed: true });
const picture = () =>
  Response.json({
    base64: "AAAA",
    width: 320,
    height: 200,
    capturedAt: new Date(0).toISOString(),
    url: "https://example.com",
  });

test("a closed browser reads as closed, calmly, and the panel asks for nothing that could open one", async () => {
  const requests = serve((path) =>
    path.endsWith("/screenshot") ? closed() : undefined,
  );

  const view = renderWithQueries(
    <ComputerView
      active
      computerId="sales"
      intervalMs={10}
      name="Sales"
      toolCallId="call-1"
    />,
  );

  await view.findByText(
    /browser is closed\. It opens when the agent next needs it/,
  );
  // Not a failure, not a wait, not a start.
  expect(view.queryByText(/Can't show the screen/)).toBeNull();
  expect(view.queryByText(/Starting/)).toBeNull();
  expect(view.queryByText(/taking longer than usual/)).toBeNull();
  // Nothing to control without a browser (#280): the action is not offered, and the panel is not a
  // second way to launch one. The agent opens it on its next action.
  expect(view.queryByRole("button", { name: /Take control/ })).toBeNull();

  // A panel left open: many polls. Every one is a read; none is a request that can launch anything.
  await waitFor(() =>
    expect(
      requests.filter((r) => r.endsWith("/screenshot")).length,
    ).toBeGreaterThan(5),
  );
  expect(view.queryByText(/Can't show the screen/)).toBeNull();
  for (const request of requests) {
    expect(request.startsWith("GET ")).toBe(true);
    // Nothing of the browser's own: no navigate, no tabs, no recording, no stream upgrade over HTTP.
    expect(request).not.toMatch(/\/(browser|navigate|stream)/);
  }
});

test("the screen is back, by itself, when the agent opens a browser", async () => {
  let open = false;
  serve((path) =>
    path.endsWith("/screenshot") ? (open ? picture() : closed()) : undefined,
  );

  const view = renderWithQueries(
    <ComputerView
      active
      computerId="sales"
      intervalMs={10}
      name="Sales"
      toolCallId="call-1"
    />,
  );
  await view.findByText(/browser is closed/);

  open = true;

  await waitFor(() => expect(view.queryByText(/browser is closed/)).toBeNull());
  await waitFor(() =>
    expect(
      view.container.querySelector('img[src^="data:image/png;base64,"]'),
    ).not.toBeNull(),
  );
  // With a browser again, the wheel is offered as before.
  await waitFor(() =>
    expect(view.getByRole("button", { name: /Take control/ })).toBeTruthy(),
  );
});

test("the live screen takes 'browser closed' as a state: no error, no reconnect", async () => {
  serve(() => undefined);
  const states: boolean[] = [];
  const problems: Array<string | null> = [];
  const reconnecting: boolean[] = [];

  renderWithQueries(
    <LiveScreen
      computerId="sales"
      driving={false}
      onBrowserClosed={(value) => states.push(value)}
      onProblem={(problem) => problems.push(problem)}
      onReconnecting={(value) => reconnecting.push(value)}
    />,
  );
  await waitFor(() => expect(SocketDouble.all.length).toBe(1));
  const socket = SocketDouble.all[0];
  await act(async () => {
    socket?.onmessage?.({
      data: JSON.stringify({ type: "browser", open: false }),
    });
  });

  expect(states).toEqual([true]);
  // The only problem ever reported is the "no problem" at connect time; the socket stays up.
  expect(problems.filter((problem) => problem !== null)).toEqual([]);
  expect(reconnecting.filter(Boolean)).toEqual([]);
  expect(socket?.readyState).toBe(SocketDouble.OPEN);
  expect(SocketDouble.all.length).toBe(1);
});

test("with the browser closed, the person can open one: the wheel is taken, then a tab is asked for in the address typed", async () => {
  let wheel = control as Record<string, unknown>;
  const requests: Array<{ line: string; body: unknown }> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ line: `${init?.method ?? "GET"} ${path}`, body });
    if (path.endsWith("/screenshot")) return closed();
    if (path.endsWith("/control/request"))
      return Response.json({
        ...wheel,
        requested: true,
        request: { id: "req-1", status: "pending" },
      });
    if (path.endsWith("/control/take")) {
      wheel = { ...wheel, holder: "human", heldBy: "me", requested: false };
      return Response.json(wheel);
    }
    if (path.endsWith("/browser/tabs"))
      return Response.json({
        open: true,
        mine: true,
        tabs: [
          {
            id: "t1",
            active: true,
            url: "https://example.com",
            title: "Example",
          },
        ],
      });
    if (path.endsWith("/control")) return Response.json(wheel);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );
  await view.findByText(/browser is closed/);
  // Looking asked for nothing; the button is the person's own act.
  expect(requests.some((r) => r.line.startsWith("POST"))).toBe(false);

  const user = userEvent.setup({ document: globalThis.document });
  await user.type(view.getByLabelText("Address"), "example.com");
  await user.click(view.getByRole("button", { name: "Open browser" }));

  await waitFor(() =>
    expect(
      requests.some((r) => r.line === "POST /api/computers/sales/browser/tabs"),
    ).toBe(true),
  );
  const posts = requests.filter((r) => r.line.startsWith("POST"));
  const order = posts.map((r) =>
    r.line.replace("POST /api/computers/sales", ""),
  );
  // The wheel first, then the tab: the server refuses a tab to anyone who does not hold it.
  expect(order.indexOf("/control/take")).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("/control/take")).toBeLessThan(
    order.indexOf("/browser/tabs"),
  );
  expect(posts.find((r) => r.line.endsWith("/browser/tabs"))?.body).toEqual({
    action: "new",
    url: "https://example.com",
  });
});

test("opening with no address asks for a blank tab, and a refusal says why", async () => {
  const requests: Array<{ line: string; body: unknown }> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    requests.push({
      line: `${init?.method ?? "GET"} ${path}`,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (path.endsWith("/screenshot")) return closed();
    if (path.endsWith("/control/request"))
      return Response.json({
        ...control,
        requested: true,
        request: { id: "req-1", status: "pending" },
      });
    if (path.endsWith("/control/take"))
      return Response.json({ ...control, holder: "human", heldBy: "me" });
    if (path.endsWith("/browser/tabs"))
      return Response.json({ error: "Take control first." }, { status: 409 });
    if (path.endsWith("/control")) return Response.json(control);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );
  await view.findByText(/browser is closed/);
  fireEvent.click(view.getByRole("button", { name: "Open browser" }));
  const alert = await view.findByRole("alert", undefined, { timeout: 8000 });
  expect(alert.textContent).toMatch(/Take control first/);
  const tabs = requests.filter((r) => r.line.endsWith("/browser/tabs"));
  expect(tabs.length).toBeGreaterThan(1);
  expect(tabs[0]?.body).toEqual({ action: "new" });
}, 15000);

test("the panel's face is the agent's own, whatever the computer's id", async () => {
  serve((path) => {
    if (path.endsWith("/screenshot")) return closed();
    if (path.startsWith("/api/agents"))
      return Response.json([
        { id: "agent-1", name: "Atlas", avatarSeed: "seed-atlas" },
      ]);
    return undefined;
  });
  const view = renderWithQueries(
    <>
      <ComputerView
        active
        agentId="agent-1"
        computerId="shared-computer"
        intervalMs={10}
        name="Atlas"
      />
      <div data-testid="reference">
        <ChannelAvatar participantIds={["agent-1"]} size={24} />
      </div>
    </>,
  );
  await view.findByText(/browser is closed/);
  const face = view.container.querySelector("figcaption svg");
  const reference = view.getByTestId("reference").querySelector("svg");
  expect(face).not.toBeNull();
  // Drawn at a size that keeps the whole face, not the two-eyes mark of a smaller one.
  expect(face?.getAttribute("width")).toBe("24");
  await waitFor(() => {
    const drawn = view.container.querySelector("figcaption svg");
    const wanted = view.getByTestId("reference").querySelector("svg");
    expect(
      drawn?.innerHTML.replace(/id="[^"]*"|url\(#[^)]*\)|#[\w:-]+/g, ""),
    ).toBe(wanted?.innerHTML.replace(/id="[^"]*"|url\(#[^)]*\)|#[\w:-]+/g, ""));
  });
  expect(reference).not.toBeNull();
});
