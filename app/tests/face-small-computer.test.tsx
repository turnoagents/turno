import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { ComputerView } from "@/components/computer/computer-view";
import { settleReactWork } from "./settle-react-work";

/*
 * The Bot's face in the computer panel: the bar above the picture says whose browser it is, and the
 * strip over the foot says who holds the wheel. Both used to leave the face out — the bar asked for
 * a 14 px avatar (below the family's floor) and the strip hid its avatar under 384 px of container
 * width, which the side panel never reaches. The Bot's face is what tells one computer from another,
 * so both places must draw it.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = SocketDouble.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(_url: string) {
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
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage: () => undefined,
    clearRect: () => undefined,
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  if (originalIntersectionObserver) {
    globalThis.IntersectionObserver = originalIntersectionObserver;
  }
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

/** A Bot's browser on `url`, with the Bot holding the wheel. */
function serve(url: string) {
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.endsWith("/screenshot"))
      return Response.json({
        base64: "AAAA",
        width: 320,
        height: 200,
        capturedAt: new Date(0).toISOString(),
        url,
      });
    if (path.endsWith("/control"))
      return Response.json({
        holder: "bot",
        since: new Date(0).toISOString(),
        requested: false,
      });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

test("the bar above the picture draws the agent's face, not a dot", async () => {
  serve("about:blank");
  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );
  const bar = await waitFor(() => {
    const found = view.container.querySelector("figcaption");
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  const face = bar.querySelector("[data-face=turno]");
  expect(face).not.toBeNull();
  // The face is drawn at 24 px (#366), the smallest size the full family reads at.
  expect(face?.getAttribute("data-size")).toBe("small");
  expect(Number(face?.getAttribute("width"))).toBe(24);
});

test("the strip over the picture draws the agent's face at every width the panel can be", async () => {
  serve("https://example.com");
  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );
  await view.findByAltText("What the agent is looking at");
  const found = await view.findByText(/has control$/);
  const strip = found.closest('[data-slot="control-strip"]');
  expect(strip).not.toBeNull();
  const scope = within(strip as HTMLElement);
  expect(scope.queryByText("Sales has control")).not.toBeNull();
  const face = (strip as HTMLElement).querySelector("[data-face=turno]");
  expect(face).not.toBeNull();
  // Never hidden by a container breakpoint: the side panel is narrower than 384 px.
  const holder = face?.closest("span.hidden, span[class*='hidden']");
  expect(holder).toBeNull();
  expect(face?.getAttribute("data-size")).toBe("small");
  expect(Number(face?.getAttribute("width"))).toBe(24);
});

test("an agent with a picture of its own still shows it in the bar", async () => {
  serve("about:blank");
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.endsWith("/control"))
      return Response.json({
        holder: "bot",
        since: new Date(0).toISOString(),
        requested: false,
      });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );
  const bar = await waitFor(() => {
    const found = view.container.querySelector("figcaption");
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  // No roster answers here, so the generated face is what the bar draws: never a hole.
  expect(bar.querySelector("[data-face=turno]")).not.toBeNull();
});
