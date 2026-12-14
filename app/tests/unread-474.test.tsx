import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { channelKeys, type ChannelSummary } from "@/lib/channels/queries";
import { noteUnreadAsked, useUnreadAsked } from "@/lib/channels/unread-asked";
import { settleReactWork } from "./settle-react-work";

/**
 * "Mark as unread" holds, and lets go when something is said (#474 review v4, point 6).
 *
 * A CONVERSATION OPEN ON SCREEN MARKS ITSELF READ, which is exactly wrong for the moment after a
 * person asks for the dot back: the effect that makes the row unread is the one that would clear it.
 * The first version held that off for four seconds, from a comparison that was never true, and the
 * review asked for a test ten seconds later with the list refreshed in between — "the effect reads
 * it" is not a proof. This drives the two hooks the way the conversation's route composes them, against
 * a stand-in for the server, and counts the calls that really leave: the `PUT .../read`.
 *
 * THE CLOCK IS MOVED, NOT WAITED FOR. `setSystemTime` jumps `Date.now()` ten seconds on; a version that
 * compared the clock to a deadline would let go there, and this one has no deadline to compare.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** One conversation per test: "asked unread" is remembered per conversation, for as long as the page lives. */
let CHANNEL = "";
let sequence = 0;
const FIRST = "2026-11-23T10:00:00.000Z";
const SECOND = "2026-11-23T10:00:30.000Z";

let server: ChannelSummary;
/** How many times the screen asked the server to mark the conversation read. */
let marks = 0;
const realFetch = globalThis.fetch;

function row(overrides: Partial<ChannelSummary>): ChannelSummary {
  return {
    id: CHANNEL,
    name: "Lia",
    agentIds: ["agent-1"],
    threadId: "thread-1",
    active: true,
    summary: null,
    lastMessage: "Quanto ficou o relatório?",
    lastMessageAgentId: "agent-1",
    lastMessageAt: FIRST,
    createdAt: FIRST,
    pinned: false,
    lastReadAt: FIRST,
    ...overrides,
  } as ChannelSummary;
}

beforeEach(() => {
  marks = 0;
  sequence += 1;
  CHANNEL = `c-unread-474-${sequence}`;
  server = row({});
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const path = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost:3010",
    ).pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    if (path === "/api/channels" && method === "GET")
      return Response.json({ channels: [server], nextCursor: null });
    if (path === `/api/channels/${CHANNEL}/read` && method === "PUT") {
      marks += 1;
      // The server's own pointer moves to now, which is what makes the row read.
      server = { ...server, lastReadAt: new Date().toISOString() };
      return new Response(null, { status: 204 });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  setSystemTime();
  globalThis.fetch = realFetch;
});

/** The screen's own composition: the route reads the channel's last message and asks both hooks. */
function renderScreen(queryClient: QueryClient, lastMessageAt: string | null) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(
    ({ at }: { at: string | null }) =>
      useMarkOpenChannelRead(CHANNEL, {
        standAside: useUnreadAsked(CHANNEL, at),
      }),
    { wrapper, initialProps: { at: lastMessageAt } },
  );
}

const refresh = (queryClient: QueryClient) =>
  act(async () => {
    await queryClient.refetchQueries({ queryKey: channelKeys.list() });
  });

test("asked unread, the open conversation stays unread ten seconds later, across a list refresh, until a message is said", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const screen = renderScreen(queryClient, FIRST);
  await waitFor(() =>
    expect(queryClient.getQueryData(channelKeys.list())).toBeDefined(),
  );
  // Read and open: nothing to mark.
  expect(marks).toBe(0);

  // THE PERSON ASKS. The server moves its pointer to before the last message, the row reads unseen.
  noteUnreadAsked(CHANNEL, FIRST);
  server = { ...server, lastReadAt: "2026-11-23T09:59:59.999Z" };
  await refresh(queryClient);
  await settleReactWork();
  expect(marks).toBe(0);

  // TEN SECONDS ON, the clock moved rather than waited for.
  setSystemTime(new Date(Date.now() + 10_000));
  await settleReactWork();
  expect(marks).toBe(0);

  // A LIST REFRESH IN THE MIDDLE: a new array of new row objects, the same values.
  server = { ...server };
  await refresh(queryClient);
  setSystemTime(new Date(Date.now() + 10_000));
  await settleReactWork();
  screen.rerender({ at: FIRST });
  await settleReactWork();
  expect(marks).toBe(0);

  // SOMETHING IS SAID: the conversation's last message moves, and the screen marks it read as ever.
  server = row({
    lastMessageAt: SECOND,
    lastReadAt: "2026-11-23T09:59:59.999Z",
  });
  await refresh(queryClient);
  screen.rerender({ at: SECOND });
  await waitFor(() => expect(marks).toBe(1));
  await settleReactWork();
  expect(marks).toBe(1);
});

test("a conversation nobody asked to be unread is marked read as soon as it is open and unseen", async () => {
  server = row({ lastReadAt: "2026-11-23T09:00:00.000Z" });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  renderScreen(queryClient, FIRST);
  await waitFor(() => expect(marks).toBe(1));
});
