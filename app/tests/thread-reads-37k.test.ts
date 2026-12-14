// Ported from CopilotKit/OpenBot PR #3862 (MIT), adapted to the Turno app (#832).
import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { mergeStoredMessages } from "@/components/channels/channel-chat";
import {
  readOpeningThread,
  readRecentPages,
  readThreadMessages,
  THREAD_MESSAGES_PAGE_SIZE,
} from "@/lib/copilot/thread-messages";

// The fixture builds 37,000 messages and the reads walk pages; still far below this.
setDefaultTimeout(30_000);

/**
 * A CONVERSATION OF 37,000 MESSAGES IS READ BY THE PAGE, NOT BY THE THREAD.
 *
 * The upstream incident was a 37,515-message, 109 MB conversation: a recovery path asked for the
 * whole thread, four times, while the live window was still on screen. These tests play the store
 * at the HTTP boundary, with `limit`/`cursor` exactly as the server answers them, and count what
 * each path asks for: opening, reconnecting, reading a broken stream back, and a bounded search.
 * No path may transfer more than the pages it names.
 */

const TOTAL = 37_000;
const PAGE = THREAD_MESSAGES_PAGE_SIZE;

function conversation(): Message[] {
  return Array.from({ length: TOTAL }, (_, index) => ({
    id: `m${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    content: `Message ${index}`,
  }));
}

const stored = conversation();

type Asked = { limit: number; cursor: string | null; snapshot: string | null };

let asked: Asked[] = [];
let transferred = 0;
let bytes = 0;
let originalFetch: typeof fetch;

/** The store, paging exactly as `GET /api/runtime/threads/:id/messages` does. */
function page(input: Parameters<typeof fetch>[0]): Response {
  const url = new URL(String(input), "http://localhost");
  const limit = Number(url.searchParams.get("limit") ?? "100");
  const cursor = url.searchParams.get("cursor");
  const snapshot = url.searchParams.get("snapshot");
  asked.push({ limit, cursor, snapshot });
  let end = stored.length;
  if (cursor !== null) {
    const at = stored.findIndex((message) => message.id === cursor);
    end = at === -1 ? stored.length : at;
  }
  const start = Math.max(0, end - limit);
  const page = stored.slice(start, end);
  const body = JSON.stringify({
    messages: page,
    messageTimes: {},
    nextCursor: start > 0 ? (page[0]?.id ?? null) : null,
    snapshot: 1,
  });
  transferred += page.length;
  bytes += body.length;
  return new Response(body, {
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  asked = [];
  transferred = 0;
  bytes = 0;
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => page(input),
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("opening a 37,000-message conversation reads one page", async () => {
  const startedAt = performance.now();
  const read = await readOpeningThread("thread-37k", "agent-37k", {
    limit: PAGE,
  });
  const elapsed = performance.now() - startedAt;

  // The newest message is an assistant turn and the page begins on the person's line: one page is
  // the whole opening, with no walk back.
  expect(read.availability).toBe("ready");
  expect(read.messages).toHaveLength(PAGE);
  expect(asked).toEqual([{ limit: PAGE, cursor: null, snapshot: null }]);
  expect(transferred).toBe(PAGE);
  expect(bytes).toBeLessThan(10_000);
  expect(elapsed).toBeLessThan(5_000);
});

test("reconnecting reads one page, not the conversation", async () => {
  const read = await readThreadMessages("thread-37k", "agent-37k", {
    limit: PAGE,
  });

  expect(read.availability).toBe("ready");
  expect(read.messages).toHaveLength(PAGE);
  expect(read.nextCursor).toBe(`m${TOTAL - PAGE}`);
  expect(asked).toHaveLength(1);
  expect(transferred).toBe(PAGE);
});

test("a broken stream reads its reply back from one page, and nothing on screen is lost", async () => {
  /*
   * The screen already holds the newest 100 messages and a reply the stream only half drew. The
   * store has the reply whole. The read-back asks for one page and merges it: every drawn row stays,
   * the stored copy lengthens the reply, and nothing is drawn twice.
   */
  const local = [...stored.slice(TOTAL - 100)];
  const halfDrawn: Message = {
    id: "stored-reply",
    role: "assistant",
    content: "The whole answer, drawn only in par",
  };
  local.push(halfDrawn);
  const whole: Message = {
    id: "stored-reply",
    role: "assistant",
    content: "The whole answer, drawn only in part before the stream broke.",
  };
  stored.push(whole);

  try {
    const startedAt = performance.now();
    const read = await readThreadMessages("thread-37k", "agent-37k", {
      limit: PAGE,
    });
    const merged = mergeStoredMessages(local, read.messages, {
      readBack: true,
    });
    const elapsed = performance.now() - startedAt;

    const ids = merged.map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Every row that was on screen is still there, in the same order.
    expect(ids.slice(0, local.length - 1)).toEqual(
      local.slice(0, -1).map((message) => message.id),
    );
    // The reply the stream half drew is the stored, whole one.
    expect(merged.at(-1)).toMatchObject({
      id: "stored-reply",
      content: whole.content,
    });
    expect(asked).toHaveLength(1);
    expect(transferred).toBe(PAGE);
    expect(elapsed).toBeLessThan(5_000);
    // The merge is idempotent: a second read-back of the same page changes nothing.
    expect(mergeStoredMessages(merged, read.messages, { readBack: true })).toBe(
      merged,
    );
  } finally {
    stored.pop();
  }
});

test("a look-back walks back only until it finds the line, under a safe ceiling", async () => {
  const wanted = stored[TOTAL - 80]?.content as string;
  const found = await readRecentPages("thread-37k", "agent-37k", {
    pageSize: PAGE,
    maxPages: 4,
    until: (messages) => messages.some((message) => message.content === wanted),
  });

  // Two pages: the newest, and the one behind it where the line is.
  expect(asked).toHaveLength(2);
  expect(transferred).toBe(PAGE * 2);
  expect(found.messages.some((message) => message.content === wanted)).toBe(
    true,
  );

  // A line that is not in the newest pages stops at the ceiling, never at the first message.
  asked = [];
  transferred = 0;
  const absent = await readRecentPages("thread-37k", "agent-37k", {
    pageSize: PAGE,
    maxPages: 4,
    until: (messages) =>
      messages.some(
        (message) => message.content === "not in this conversation",
      ),
  });
  expect(absent.availability).toBe("ready");
  expect(absent.messages).toHaveLength(PAGE * 4);
  expect(asked).toHaveLength(4);
  expect(transferred).toBe(PAGE * 4);
});
