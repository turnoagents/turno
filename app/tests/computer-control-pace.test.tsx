import { afterAll, afterEach, beforeAll, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { HandoffResumeNotice } from "@/components/computer/handoff-resume-notice";
import { useComputerControl } from "@/lib/computers/use-control";
import { settleReactWork } from "./settle-react-work";

/**
 * HOW OFTEN AN OPEN WINDOW ASKS WHO IS DRIVING A BOT'S COMPUTER.
 *
 * Seen on OpenBot Cloud on 2026-12-01: the read of who has control of a Bot's computer reached the servers about once
 * a second from every open view of one, OpenBot Desktop windows that were minimised or behind other apps included,
 * and every read is a trip to the Bot's computer on the server. Now a window nobody is looking at asks rarely or not
 * at all, a wheel nobody has touched for a while is asked about less and less often, and anything that moves, or
 * anything the person presses, brings the pace back at once.
 *
 * Drawn for real: every view of a Bot's computer shares one read of the wheel (`useComputerControl`), and an open
 * conversation looks for a paused browser task (`HandoffResumeNotice`). Both go through the generated client to a
 * stand-in at the API's address that answers as the server does and counts what it was asked. The OpenBot Desktop
 * window is the web view with Tauri's IPC in it, as `window.__TAURI_INTERNALS__`.
 */

const CONTROL = /^\/api\/computers\/([^/]+)\/control$/;
const originalFetch = globalThis.fetch;

type Holder = "human" | "bot";
let holder: Holder = "human";
let reads = 0;

/** A server that answers the control read with whoever holds the wheel now, counting the reads. */
function serve() {
  holder = "human";
  reads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    if (path === "/api/capabilities")
      return Response.json({ botComputers: true });
    if (!CONTROL.test(path)) return new Response(null, { status: 401 });
    reads += 1;
    return Response.json({
      holder,
      since: new Date(0).toISOString(),
      requested: false,
    });
  }) as typeof fetch;
}

/** Whether the window is on screen, and whether it has the focus. */
let visibility: DocumentVisibilityState = "visible";
let hasFocus = true;

/** Tauri's event plugin, as the Desktop window carries it: a callback per listener, and the events it emits. */
let shellCallbacks = new Map<number, (message: unknown) => void>();
let shellListeners = new Map<string, number>();
let shellGrantsEvents = true;

function installDesktop(grantsEvents: boolean) {
  shellGrantsEvents = grantsEvents;
  shellCallbacks = new Map();
  shellListeners = new Map();
  let next = 1;
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" } },
    transformCallback: (callback: (message: unknown) => void) => {
      const id = next++;
      shellCallbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id: number) => shellCallbacks.delete(id),
    invoke: async (command: string, args?: Record<string, unknown>) => {
      if (command === "plugin:event|listen") {
        // Tauri's answer to a page no capability grants `core:event:allow-listen`.
        if (!shellGrantsEvents)
          throw "event.listen not allowed. Permissions associated with this command: core:event:allow-listen, core:event:default";
        shellListeners.set(String(args?.event), Number(args?.handler));
        return next++;
      }
      if (command === "plugin:event|unlisten") return null;
      throw `${command} not allowed`;
    },
  };
}

/** The Desktop window coming to the front, or going behind another app. */
function desktopFocus(focused: boolean) {
  hasFocus = focused;
  const event = focused ? "tauri://focus" : "tauri://blur";
  if (shellGrantsEvents) {
    const callback = shellCallbacks.get(shellListeners.get(event) ?? -1);
    callback?.({ event, id: 1, payload: null });
  } else window.dispatchEvent(new Event(focused ? "focus" : "blur"));
}

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeAll(() => {
  GlobalRegistrator.register();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => visibility === "hidden",
  });
  Object.defineProperty(document, "hasFocus", {
    configurable: true,
    value: () => hasFocus,
  });
});

afterEach(async () => {
  cleanup();
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
  visibility = "visible";
  hasFocus = true;
  window.localStorage.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Let `ms` of the clock go by, answering every read as it is asked. */
async function pass(ms: number) {
  const step = 100;
  for (let elapsed = 0; elapsed < ms; elapsed += step)
    await act(async () => {
      jest.advanceTimersByTime(Math.min(step, ms - elapsed));
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    });
}

/** How many reads `ms` of the clock brings. */
async function readsIn(ms: number): Promise<number> {
  const before = reads;
  await pass(ms);
  return reads - before;
}

/** How many reads `happen` brings, with `ms` of the clock after it. */
async function readsAfter(happen: () => void, ms: number): Promise<number> {
  const before = reads;
  await act(async () => happen());
  await pass(ms);
  return reads - before;
}

/** A view of the Bot's computer. */
function Probe({ computerId }: { computerId: string }) {
  useComputerControl(computerId);
  return null;
}

const quiet = { messages: [], isRunning: false, setMessages: () => {} };
function conversation(botId: string) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <HandoffResumeNotice
        agent={quiet}
        botId={botId}
        ready
        run={async () => {}}
      />
    </QueryClientProvider>
  );
}

test("OpenBot Desktop behind another app asks who is driving rarely, and at once when it is in front again", async () => {
  jest.useFakeTimers();
  serve();
  installDesktop(true);
  render(<Probe computerId="desktop-behind" />);
  await pass(1_500);
  expect(reads).toBe(2);

  await act(async () => desktopFocus(false));
  // A minute behind another app: once or twice, where it used to be sixty times.
  const behind = await readsIn(60_000);
  expect(behind).toBeGreaterThanOrEqual(1);
  expect(behind).toBeLessThanOrEqual(2);

  expect(await readsAfter(() => desktopFocus(true), 200)).toBe(1);
  // And at the pace of a window in front from then on.
  expect(await readsIn(2_000)).toBe(2);
}, 30_000);

test("a Desktop that does not let the page hear its window events: the web view's own blur says the same", async () => {
  // Desktop grants the app's page no `core:event` today, so Tauri refuses its `listen`.
  jest.useFakeTimers();
  serve();
  installDesktop(false);
  render(<Probe computerId="desktop-behind-no-events" />);
  await pass(1_500);

  // Focus that only moved into a frame on the page keeps the window in front.
  hasFocus = true;
  await act(async () => window.dispatchEvent(new Event("blur")));
  expect(await readsIn(3_000)).toBeGreaterThanOrEqual(2);

  await act(async () => desktopFocus(false));
  expect(await readsIn(60_000)).toBeLessThanOrEqual(2);

  expect(await readsAfter(() => desktopFocus(true), 200)).toBe(1);
}, 30_000);

test("a minimised window asks nothing, from the view of the computer or the conversation, and asks at once when it is back", async () => {
  jest.useFakeTimers();
  serve();
  installDesktop(false);
  render(
    <>
      <Probe computerId="minimised" />
      {conversation("minimised")}
    </>,
  );
  await pass(1_500);
  expect(reads).toBeGreaterThan(0);

  // Minimised: the web view says the page is hidden.
  await act(async () => setVisibility("hidden"));
  expect(await readsIn(120_000)).toBe(0);

  // Each of the two asks once, at once.
  expect(await readsAfter(() => setVisibility("visible"), 200)).toBe(2);
}, 60_000);

test("a wheel nobody touches is asked about less and less often, and a change brings the pace back", async () => {
  jest.useFakeTimers();
  serve();
  render(<Probe computerId="settled-wheel" />);

  // Thirty seconds of the same answer: about eight reads, where it used to be thirty-one.
  const settled = await readsIn(30_000);
  expect(settled).toBeGreaterThanOrEqual(6);
  expect(settled).toBeLessThanOrEqual(9);
  // At the slowest, one read every ten seconds.
  expect(await readsIn(20_000)).toBe(2);

  // The Bot takes the wheel: the next read sees it, and the reads are a second apart again.
  holder = "bot";
  const before = reads;
  for (let waited = 0; reads === before && waited < 11_000; waited += 100)
    await pass(100);
  expect(reads).toBe(before + 1);
  expect(await readsIn(3_000)).toBe(3);
}, 60_000);

test("anything the person presses brings the pace back", async () => {
  jest.useFakeTimers();
  serve();
  render(<Probe computerId="pressed-wheel" />);
  await pass(60_000);
  // Settled: one read every ten seconds.
  expect(await readsIn(5_000)).toBeLessThanOrEqual(1);

  expect(
    await readsAfter(
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })),
      3_000,
    ),
  ).toBe(3);
}, 60_000);

test("an open conversation asks about a paused browser task less often while nothing changes", async () => {
  jest.useFakeTimers();
  serve();
  render(conversation("quiet-conversation"));
  const settled = await readsIn(30_000);
  expect(settled).toBeGreaterThanOrEqual(6);
  expect(settled).toBeLessThanOrEqual(9);
}, 60_000);

/** A server whose control read refuses with 503 while `refusing` is true. */
function serveRefusing() {
  const state = {
    holder: "bot" as const,
    since: new Date(0).toISOString(),
    requested: false,
  };
  let refusing = true;
  let readCount = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    if (path === "/api/capabilities")
      return Response.json({ botComputers: true });
    if (!CONTROL.test(path)) return new Response(null, { status: 401 });
    readCount += 1;
    if (refusing)
      return Response.json(
        { error: "The computer is unavailable." },
        { status: 503 },
      );
    return Response.json(state);
  }) as typeof fetch;
  return {
    reads: () => readCount,
    answer: () => {
      refusing = false;
    },
    refuse: () => {
      refusing = true;
    },
  };
}

test("a 503 waits the settled pace before asking again, and a good answer brings the pace back", async () => {
  jest.useFakeTimers();
  const server = serveRefusing();
  render(<Probe computerId="refused-wheel" />);

  await pass(500);
  expect(server.reads()).toBe(1);
  // Eight and a half more seconds: one read in total, not one every second.
  const beforeSettled = server.reads();
  await pass(8_500);
  expect(server.reads()).toBe(beforeSettled);

  // The settled wait brings the next read, and a good state puts the wheel back at full pace.
  server.answer();
  await pass(2_000);
  expect(server.reads()).toBe(beforeSettled + 1);
  const beforePace = server.reads();
  await pass(3_000);
  expect(server.reads() - beforePace).toBeGreaterThanOrEqual(3);
}, 30_000);

test("anything the person presses after a 503 asks at once, not after the settle wait", async () => {
  jest.useFakeTimers();
  const server = serveRefusing();
  render(<Probe computerId="refused-then-pressed" />);

  await pass(500);
  expect(server.reads()).toBe(1);
  const before = server.reads();
  await pass(2_000);
  expect(server.reads()).toBe(before);

  server.answer();
  const beforePress = server.reads();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })),
  );
  // The person's action asks on the full one-second pace, not after the ten-second settle.
  await pass(1_200);
  expect(server.reads()).toBe(beforePress + 1);
  // And the good answer is watched at the full pace from then on.
  const beforePace = server.reads();
  await pass(2_000);
  expect(server.reads() - beforePace).toBeGreaterThanOrEqual(2);
}, 30_000);
