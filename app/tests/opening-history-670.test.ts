import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  readOpeningThread,
  startsMidTurn,
} from "@/lib/copilot/thread-messages";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("a page that starts on an orphan tool result walks back to the turn", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://openbot.test");
    asked.push(url.search);
    if (!url.searchParams.has("cursor"))
      return Response.json({
        messages: [{ id: "t1", role: "tool", toolCallId: "c1", content: "ok" }],
        messageTimes: {},
        nextCursor: "t1",
      });
    return Response.json({
      messages: [{ id: "u1", role: "user", content: "Pergunta" }],
      messageTimes: { u1: "2026-12-02T10:00:00.000Z" },
      nextCursor: null,
    });
  }) as unknown as typeof fetch;

  expect(startsMidTurn([{ id: "t1", role: "tool" } as never])).toBe(true);
  expect(startsMidTurn([{ id: "a1", role: "assistant" } as never])).toBe(true);
  expect(startsMidTurn([{ id: "r1", role: "reasoning" } as never])).toBe(true);
  expect(startsMidTurn([{ id: "u1", role: "user" } as never])).toBe(false);

  const stored = await readOpeningThread("thread-670", "bot-670", {
    limit: 50,
    deadlineMs: 1_000,
  });
  expect(stored.availability).toBe("ready");
  expect(
    stored.messages.map((message) => (message as { id: string }).id),
  ).toEqual(["u1", "t1"]);
  expect(asked.some((query) => query.includes("cursor=t1"))).toBe(true);
});

test("a page that starts on a person's message is read once", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return Response.json({
      messages: [{ id: "u1", role: "user", content: "Pergunta" }],
      messageTimes: {},
      nextCursor: "u1",
    });
  }) as unknown as typeof fetch;

  const stored = await readOpeningThread("thread-670", "bot-670", {
    limit: 50,
    deadlineMs: 1_000,
  });
  expect(calls).toBe(1);
  expect(stored.messages).toHaveLength(1);
});

test("page 2 is read from page 1's snapshot, never from the head", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://openbot.test");
    asked.push(url.search);
    if (!url.searchParams.has("cursor"))
      return Response.json({
        messages: [{ id: "t1", role: "tool", toolCallId: "c1", content: "ok" }],
        messageTimes: {},
        nextCursor: "t1",
        snapshot: 7,
      });
    return Response.json({
      messages: [{ id: "u1", role: "user", content: "Pergunta" }],
      messageTimes: {},
      nextCursor: null,
      snapshot: 7,
    });
  }) as unknown as typeof fetch;

  const stored = await readOpeningThread("thread-670", "bot-670", {
    limit: 50,
    deadlineMs: 1_000,
  });
  expect(stored.availability).toBe("ready");
  expect(stored.snapshot).toBe(7);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain("snapshot=7");
});

test("a 409 retry on page 2 starts again from page 1, once", async () => {
  let pageOne = 0;
  let pageTwo = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://openbot.test");
    if (!url.searchParams.has("cursor")) {
      pageOne += 1;
      return Response.json({
        messages:
          pageOne === 1
            ? [{ id: "t1", role: "tool", toolCallId: "c1", content: "ok" }]
            : [{ id: "u1", role: "user", content: "Pergunta" }],
        messageTimes: {},
        nextCursor: "t1",
        snapshot: pageOne === 1 ? 7 : 8,
      });
    }
    pageTwo += 1;
    if (pageTwo === 1)
      return Response.json(
        {
          error: "This page's snapshot is gone. Start again from page 1.",
          retry: true,
        },
        { status: 409 },
      );
    return Response.json({
      messages: [{ id: "u1", role: "user", content: "Pergunta" }],
      messageTimes: {},
      nextCursor: null,
      snapshot: 8,
    });
  }) as unknown as typeof fetch;

  const stored = await readOpeningThread("thread-670", "bot-670", {
    limit: 50,
    deadlineMs: 1_000,
  });
  expect(pageOne).toBe(2);
  expect(pageTwo).toBe(1);
  expect(stored.availability).toBe("ready");
  expect(stored.snapshot).toBe(8);
  expect(
    stored.messages.map((message) => (message as { id: string }).id),
  ).toEqual(["u1"]);
});

test("a page of steps with no words is not shown as a ready opening", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      messages: [
        { id: "t1", role: "tool", toolCallId: "c1", content: "ok" },
        {
          id: "a1",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "c1",
              type: "function",
              function: { name: "x", arguments: "{}" },
            },
          ],
        },
      ],
      messageTimes: {},
      nextCursor: null,
      snapshot: 7,
    })) as unknown as typeof fetch;

  const stored = await readOpeningThread("thread-670", "bot-670", {
    limit: 50,
    deadlineMs: 1_000,
  });
  expect(stored.availability).toBe("unavailable");
  // What the server does have is still returned, to be drawn under the notice.
  expect(stored.messages).toHaveLength(2);
});
