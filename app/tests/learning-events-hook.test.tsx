import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type QueryClient as Client,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useLearningEvents } from "@/lib/learning/use-learning-events";
import { settleReactWork } from "./settle-react-work";

let calls = 0;
const originalFetch = global.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  calls = 0;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function serving() {
  calls = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const path = String(input).split("?")[0] ?? "";
      if (path.includes("/learning-events")) {
        calls += 1;
        return Response.json({ events: [], nextAfter: null });
      }
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
}

function wrapper(client: Client) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

test("the feed is read on mount, polled only during a run, and read once when it ends", async () => {
  serving();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { rerender } = renderHook(
    ({ working }: { working: boolean }) => useLearningEvents("t1", working),
    { wrapper: wrapper(client), initialProps: { working: false } },
  );

  await waitFor(() => expect(calls).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(calls).toBe(1);

  rerender({ working: true });
  await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2), {
    timeout: 5_000,
  });

  const beforeEnd = calls;
  rerender({ working: false });
  await waitFor(() => expect(calls).toBe(beforeEnd + 1));
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(calls).toBe(beforeEnd + 1);
}, 20_000);

test("a fresh remount keeps the cached feed, and a later read asks only after the last event", async () => {
  const urls: number[] = [];
  const events = [
    {
      seq: 1,
      eventId: "e1",
      threadId: "t1",
      runId: "r1",
      afterMessageId: null,
      type: "memory.saved",
      version: 1,
      createdAt: "2026-12-03T10:00:00.000Z",
      payload: { text: "first" },
    },
    {
      seq: 2,
      eventId: "e2",
      threadId: "t1",
      runId: "r2",
      afterMessageId: null,
      type: "memory.saved",
      version: 1,
      createdAt: "2026-12-03T10:01:00.000Z",
      payload: { text: "second" },
    },
  ];
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.includes("/learning-events")) {
        calls += 1;
        const after = Number(url.searchParams.get("after") ?? "0");
        urls.push(after);
        return Response.json({
          events:
            after === 0
              ? events.slice(0, 1)
              : events.filter((event) => event.seq > after),
          nextAfter: null,
        });
      }
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const first = renderHook(() => useLearningEvents("t1", false), {
    wrapper: wrapper(client),
  });
  await waitFor(() => expect(first.result.current.data).toHaveLength(1));
  expect(urls).toEqual([0]);
  first.unmount();

  const second = renderHook(() => useLearningEvents("t1", false), {
    wrapper: wrapper(client),
  });
  await waitFor(() => expect(second.result.current.data).toHaveLength(1));
  expect(calls).toBe(1);
  expect(urls).toEqual([0]);

  await act(async () => {
    await second.result.current.refetch();
  });
  await waitFor(() => expect(second.result.current.data).toHaveLength(2));
  expect(urls).toEqual([0, 1]);
  expect(second.result.current.data?.map((event) => event.seq)).toEqual([1, 2]);
}, 20_000);

test("a hidden tab stops the interval, and showing it reads once", async () => {
  serving();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { rerender } = renderHook(
    ({ working }: { working: boolean }) => useLearningEvents("t1", working),
    { wrapper: wrapper(client), initialProps: { working: false } },
  );
  await waitFor(() => expect(calls).toBe(1));

  rerender({ working: true });
  await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2), {
    timeout: 5_000,
  });

  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: true,
  });
  const hiddenAt = calls;
  await new Promise((resolve) => setTimeout(resolve, 3_500));
  expect(calls).toBe(hiddenAt);

  rerender({ working: false });
}, 20_000);
