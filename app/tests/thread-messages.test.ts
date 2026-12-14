import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  EVERY_PAGE_SIZE,
  readableTurns,
  readEveryPage,
  readRecentPages,
  readShare,
  readThreadMessages,
} from "../src/lib/copilot/thread-messages";

/**
 * Reading back a conversation that used a tool.
 *
 * The shapes below are copied from a live thread rather than invented. The store writes a tool call
 * as `{id, name, args}`; AG-UI describes `{id, type: "function", function: {name, arguments}}`. A
 * reader that insists on the second and refuses the first throws away every turn in which a Bot did
 * anything, which is the half of the conversation worth keeping.
 */
const userTurn = {
  id: "6953d56c",
  role: "user",
  content: "open hackernews.com and tell me the top 3 stories",
};

/** As the history store writes it. */
const storedToolCall = {
  id: "0fe7b049",
  role: "assistant",
  toolCalls: [
    {
      id: "call_maB4q3",
      name: "computer_navigate",
      args: '{"url":"https://news.ycombinator.com"}',
    },
  ],
};

const toolResult = {
  id: "aa5e9452",
  role: "tool",
  toolCallId: "call_maB4q3",
  content: '{"ok":true,"title":"Hacker News"}',
};

const answer = { id: "5c1f", role: "assistant", content: "Top 3 stories…" };

describe("restoring a conversation that used a tool", () => {
  test("a browsing turn survives the read", () => {
    const { messages, unreadable } = readableTurns([
      userTurn,
      storedToolCall,
      toolResult,
      answer,
    ]);

    // Every one of them, and the tool call above all: without it the transcript keeps the sentence
    // the Bot wrote and loses the browsing that produced it.
    expect(messages).toHaveLength(4);
    expect(unreadable).toBe(0);
  });

  test("the tool call comes back in the shape every renderer reads", () => {
    const { messages } = readableTurns([storedToolCall]);
    expect(messages[0]).toMatchObject({
      role: "assistant",
      toolCalls: [
        {
          id: "call_maB4q3",
          type: "function",
          function: {
            name: "computer_navigate",
            arguments: '{"url":"https://news.ycombinator.com"}',
          },
        },
      ],
    });
  });

  test("a call already in AG-UI's shape is left alone", () => {
    const already = {
      id: "x",
      role: "assistant",
      toolCalls: [
        {
          id: "c1",
          type: "function",
          function: { name: "computer_click", arguments: "{}" },
        },
      ],
    };
    const { messages, unreadable } = readableTurns([already]);
    expect(unreadable).toBe(0);
    expect(messages[0]).toEqual(already as never);
  });

  test("a turn that is genuinely malformed is still refused", () => {
    /*
     * The guard is not being removed, only taught a second spelling. A tool call with neither shape
     * is something no renderer can draw, and letting it through is how one bad turn used to take a
     * whole conversation down.
     */
    const nonsense = { id: "y", role: "assistant", toolCalls: [{ id: "c2" }] };
    const { messages, unreadable } = readableTurns([nonsense]);
    expect(messages).toHaveLength(0);
    expect(unreadable).toBe(1);
  });

  test("a mixed array is refused rather than half-translated", () => {
    // Guessing at half of it would be this file inventing history rather than reading it.
    const mixed = {
      id: "z",
      role: "assistant",
      toolCalls: [
        { id: "a", name: "one", args: "{}" },
        {
          id: "b",
          type: "function",
          function: { name: "two", arguments: "{}" },
        },
      ],
    };
    expect(readableTurns([mixed]).unreadable).toBe(1);
  });

  test("everything else passes through untouched", () => {
    const { messages, unreadable } = readableTurns([userTurn, answer]);
    expect(unreadable).toBe(0);
    expect(messages[0]).toEqual(userTurn as never);
  });
});

/**
 * The cases the rewrite dropped, plus the one it never had.
 *
 * A reader that translates between two dialects is exactly where a quiet data-loss bug lives, and
 * these are the shapes a real thread contains: arguments the store kept as an object, content that
 * is a list of parts rather than a string, a turn with no content at all, and an order that has to
 * survive the trip because a conversation read out of sequence is not the conversation.
 */
describe("shapes a real thread contains", () => {
  test("arguments the store kept as an object become a string", () => {
    const [turn] = readableTurns([
      {
        id: "m1",
        role: "assistant",
        toolCalls: [
          { id: "c1", name: "computer_navigate", args: { url: "https://x" } },
        ],
      },
    ]).messages as Array<Record<string, unknown>>;

    const call = (turn.toolCalls as Array<Record<string, unknown>>)[0];
    const fn = call.function as Record<string, unknown>;
    /*
     * AG-UI types this as a string. Passing the object through produced a call that looked
     * translated and still failed validation, so the turn was dropped anyway: this function's own
     * bug, one layer down.
     */
    expect(typeof fn.arguments).toBe("string");
    expect(JSON.parse(fn.arguments as string)).toEqual({ url: "https://x" });
  });

  test("a string of arguments is passed through exactly", () => {
    const [turn] = readableTurns([
      {
        id: "m1",
        role: "assistant",
        toolCalls: [{ id: "c1", name: "t", args: '{"url": "https://x"}' }],
      },
    ]).messages as Array<Record<string, unknown>>;

    const call = (turn.toolCalls as Array<Record<string, unknown>>)[0];
    // Down to the whitespace: it may be a fragment of a stream that was never valid JSON, and
    // re-encoding it would change what the model actually said.
    expect((call.function as Record<string, unknown>).arguments).toBe(
      '{"url": "https://x"}',
    );
  });

  /*
   * A call with no arguments at all. Not `args` missing entirely, which the dialect check refuses on
   * purpose so that it never rewrites something that was not a stored call in the first place.
   */
  test("a call with empty arguments becomes something a reader can parse", () => {
    const [turn] = readableTurns([
      {
        id: "m1",
        role: "assistant",
        toolCalls: [{ id: "c1", name: "t", args: null }],
      },
    ]).messages as Array<Record<string, unknown>>;

    const call = (turn.toolCalls as Array<Record<string, unknown>>)[0];
    expect((call.function as Record<string, unknown>).arguments).toBe("{}");
  });

  /*
   * A turn that called a tool and said nothing alongside it is written exactly this way, and it was
   * being dropped: the same loss the tool-call dialect caused, arriving by a different route. The
   * schema makes an assistant's content optional and does not allow null, so the two say the same
   * thing and only one parsed.
   */
  test("an assistant turn that said nothing while it worked survives", () => {
    const { messages, unreadable } = readableTurns([
      {
        id: "m1",
        role: "assistant",
        content: null,
        toolCalls: [{ id: "c1", name: "computer_navigate", args: "{}" }],
      },
    ]);

    expect(messages).toHaveLength(1);
    expect(unreadable).toBe(0);
  });

  /*
   * And a person's turn is not the same case. Content is required there, so `null` is not a message
   * somebody sent: it used to reach a projection and draw as a blank line. Refused and counted, so
   * the surface can say so, which is the decision #207 made and this does not disturb.
   */
  test("a person's turn with no content is still refused and counted", () => {
    const { messages, unreadable } = readableTurns([
      { id: "m1", role: "user", content: null },
    ]);

    expect(messages).toEqual([]);
    expect(unreadable).toBe(1);
  });

  test("content that is a list of parts survives", () => {
    const content = [{ type: "text", text: "What is in this?" }];

    const { messages, unreadable } = readableTurns([
      { id: "m1", role: "user", content },
    ]);

    expect(messages).toHaveLength(1);
    expect(unreadable).toBe(0);
  });

  test("the order of the conversation is the order it came in", () => {
    const read = readableTurns([
      { id: "m1", role: "user", content: "one" },
      {
        id: "m2",
        role: "assistant",
        toolCalls: [
          { id: "c1", name: "computer_navigate", args: { url: "u" } },
        ],
      },
      { id: "m3", role: "assistant", content: "three" },
    ]).messages as Array<Record<string, unknown>>;

    expect(read.map((m) => m.role)).toEqual(["user", "assistant", "assistant"]);
    expect(read[0]?.content).toBe("one");
    expect(read[2]?.content).toBe("three");
  });
});

describe("thread history retrieval outcomes", () => {
  type FetchHandler = (
    ...args: Parameters<typeof globalThis.fetch>
  ) => ReturnType<typeof globalThis.fetch>;

  const withFetch = async (handler: FetchHandler, run: () => Promise<void>) => {
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(handler, {
      preconnect: original.preconnect,
    });
    try {
      await run();
    } finally {
      globalThis.fetch = original;
    }
  };

  test("HTTP failures are unavailable history, not valid empty history", async () => {
    await withFetch(
      async () => new Response("broken", { status: 500 }),
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1");

        expect(read).toEqual({
          messages: [],
          unreadable: 0,
          availability: "unavailable",
        });
      },
    );
  });

  test("network failures are unavailable history, not valid empty history", async () => {
    await withFetch(
      async () => {
        throw new TypeError("network down");
      },
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1");

        expect(read).toEqual({
          messages: [],
          unreadable: 0,
          availability: "unavailable",
        });
      },
    );
  });

  /*
   * #578 r2 (upstream #2474): a long conversation's history takes the store seconds to build.
   * Asked for again while it was on its way, it was built again from the start, once for every
   * ask, and each ask was cut off at its deadline before it could answer.
   */
  test("a shared read is one request for everyone who asks while it is on its way, and outlasts a caller who stops waiting", async () => {
    let requests = 0;
    const answers: (() => void)[] = [];
    // One open conversation's reads.
    const share = readShare();
    await withFetch(
      async () => {
        requests += 1;
        await new Promise<void>((resolve) => answers.push(resolve));
        return Response.json({
          messages: [{ id: `m${requests}`, role: "user", content: "hi" }],
        });
      },
      async () => {
        const first = await readThreadMessages("long-thread", "agent-1", {
          share,
          deadlineMs: 20,
        });
        expect(first.availability).toBe("unavailable");

        const second = readThreadMessages("long-thread", "agent-1", {
          share,
          deadlineMs: 5_000,
        });
        await Bun.sleep(10);
        answers.shift()?.();
        const read = await second;
        expect(read.availability).toBe("ready");
        expect(read.messages.map((message) => message.id)).toEqual(["m1"]);
        expect(requests).toBe(1);

        // Once it has answered, the next read asks again: what it found is not kept.
        const third = readThreadMessages("long-thread", "agent-1", {
          share,
          deadlineMs: 5_000,
        });
        await Bun.sleep(10);
        answers.shift()?.();
        expect((await third).messages.map((message) => message.id)).toEqual([
          "m2",
        ]);
        expect(requests).toBe(2);
      },
    );
  });

  test("a shared read given up at its ceiling says so, and is not kept", async () => {
    let requests = 0;
    const share = readShare();
    await withFetch(
      async (_input, init) => {
        requests += 1;
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        });
      },
      async () => {
        const read = await readThreadMessages("stuck-thread", "agent-1", {
          share,
          deadlineMs: 5_000,
          ceilingMs: 30,
        });
        expect(read.availability).toBe("unavailable");
        expect(read.noAnswer).toBe(true);
        expect(requests).toBe(1);
      },
    );
  });

  test.each([
    { name: "missing messages field", body: {} },
    { name: "non-array messages field", body: { messages: { id: "m1" } } },
  ])("a 200 response with $name is unavailable history", async ({ body }) => {
    await withFetch(
      async () => Response.json(body),
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1");

        expect(read).toEqual({
          messages: [],
          unreadable: 0,
          availability: "unavailable",
        });
      },
    );
  });

  test.each([
    {
      name: "headers",
      handler: ({ signal }: { signal?: AbortSignal }) =>
        new Promise<Response>((resolve) => {
          signal?.addEventListener("abort", () =>
            resolve(new Response("aborted", { status: 499 })),
          );
        }),
    },
    {
      name: "body",
      handler: ({ signal }: { signal?: AbortSignal }) =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                signal?.addEventListener("abort", () => controller.close());
              },
            }),
            { headers: { "content-type": "application/json" } },
          ),
        ),
    },
  ])(
    "a stalled $name read aborts and returns unavailable history",
    async ({ handler }) => {
      let capturedSignal: AbortSignal | undefined;
      await withFetch(
        (_input, init) => {
          capturedSignal = init?.signal ?? undefined;
          return handler({ signal: capturedSignal });
        },
        async () => {
          const read = await readThreadMessages("thread-1", "agent-1", {
            deadlineMs: 20,
          });

          expect(capturedSignal?.aborted).toBe(true);
          expect(read).toEqual({
            messages: [],
            unreadable: 0,
            availability: "unavailable",
          });
        },
      );
    },
  );

  test("a page asks for its size and carries the cursor to older messages", async () => {
    let asked: URL | null = null;
    await withFetch(
      async (input) => {
        asked = new URL(String(input), "http://localhost");
        return Response.json({
          messages: [{ id: "m50", role: "user", content: "the newest page" }],
          messageTimes: { m50: "2026-11-30T12:00:00.000Z" },
          nextCursor: "m50",
        });
      },
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1", {
          limit: 50,
        });
        expect(asked?.searchParams.get("limit")).toBe("50");
        expect(asked?.searchParams.get("cursor")).toBeNull();
        expect(read.messages.map((message) => message.id)).toEqual(["m50"]);
        expect(read.messageTimes).toEqual({
          m50: "2026-11-30T12:00:00.000Z",
        });
        expect(read.nextCursor).toBe("m50");
      },
    );
  });

  test("an older page sends the cursor the server gave it", async () => {
    let asked: URL | null = null;
    await withFetch(
      async (input) => {
        asked = new URL(String(input), "http://localhost");
        return Response.json({
          messages: [{ id: "m1", role: "user", content: "older" }],
          nextCursor: null,
        });
      },
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1", {
          limit: 50,
          cursor: "m50/older",
        });
        expect(asked?.searchParams.get("limit")).toBe("50");
        expect(asked?.searchParams.get("cursor")).toBe("m50/older");
        expect(read.nextCursor).toBeNull();
      },
    );
  });

  test("a readable empty response remains a valid empty history", async () => {
    await withFetch(
      async () =>
        Response.json({
          messages: [],
        }),
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1");

        expect(read).toEqual({
          messages: [],
          messageTimes: {},
          unreadable: 0,
          availability: "ready",
        });
      },
    );
  });

  test("unreadable stored turns are still a ready retrieval with holes", () => {
    expect(readableTurns([{ id: "m1", role: "user", content: null }])).toEqual({
      messages: [],
      unreadable: 1,
      availability: "ready",
    });
  });

  /** A store of `total` messages that answers one page at a time, cursor included. */
  const pageStore = (total: number) => {
    const asked: URL[] = [];
    const handler: FetchHandler = async (input) => {
      const url = new URL(String(input), "http://localhost");
      asked.push(url);
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const cursor = url.searchParams.get("cursor");
      const end =
        cursor === null ? total : Number.parseInt(cursor.slice(1), 10) || 0;
      const start = Math.max(0, end - limit);
      const messages = Array.from({ length: end - start }, (_, index) => {
        const id = start + index;
        return {
          id: `m${id}`,
          role: id % 2 === 0 ? "user" : "assistant",
          content: `Message ${id}`,
        };
      });
      return Response.json({
        messages,
        nextCursor: start > 0 ? `m${start}` : null,
      });
    };
    return { asked, handler };
  };

  test("a bounded look-back walks back only until it finds what it needs", async () => {
    const store = pageStore(1_000);
    await withFetch(store.handler, async () => {
      const read = await readRecentPages("thread-1", "agent-1", {
        pageSize: 50,
        maxPages: 4,
        until: (messages) => messages.some((message) => message.id === "m920"),
      });
      // The newest page is m950…m999; the one behind it holds m920, so two pages are enough.
      expect(store.asked).toHaveLength(2);
      expect(store.asked.map((url) => url.searchParams.get("limit"))).toEqual([
        "50",
        "50",
      ]);
      expect(read.messages[0]?.id).toBe("m900");
      expect(read.messages.at(-1)?.id).toBe("m999");
      expect(read.nextCursor).toBe("m900");
    });
  });

  test("a bounded look-back stops at its page ceiling, never at the first message", async () => {
    const store = pageStore(1_000);
    await withFetch(store.handler, async () => {
      const read = await readRecentPages("thread-1", "agent-1", {
        pageSize: 50,
        maxPages: 3,
        until: () => false,
      });
      expect(store.asked).toHaveLength(3);
      expect(read.messages).toHaveLength(150);
      expect(read.messages[0]?.id).toBe("m850");
      expect(read.nextCursor).toBe("m850");
    });
  });

  test("a whole history is read a page at a time, newest back, and kept in order", async () => {
    const store = pageStore(250);
    await withFetch(store.handler, async () => {
      const read = await readEveryPage("thread-1", "agent-1", {
        pageSize: 100,
      });
      expect(store.asked).toHaveLength(3);
      expect(
        store.asked.every((url) => url.searchParams.get("limit") === "100"),
      ).toBe(true);
      expect(read.availability).toBe("ready");
      expect(read.messages.map((message) => message.id)).toEqual(
        Array.from({ length: 250 }, (_, index) => `m${index}`),
      );
      expect(read.nextCursor).toBeNull();
    });
  });

  test("a whole history with a page that fails is unavailable, never partial", async () => {
    let calls = 0;
    await withFetch(
      async () => {
        calls += 1;
        if (calls === 1)
          return Response.json({
            messages: [{ id: "m1", role: "user", content: "one" }],
            nextCursor: "m1",
          });
        return new Response("broken", { status: 500 });
      },
      async () => {
        const read = await readEveryPage("thread-1", "agent-1", {
          pageSize: EVERY_PAGE_SIZE,
        });
        expect(read).toEqual({
          messages: [],
          unreadable: 0,
          availability: "unavailable",
        });
      },
    );
  });
});

test("reloaded history keeps reused tool calls and their arguments in order", () => {
  const turns = [
    { id: "u1", role: "user", content: "primeira" },
    {
      id: "a1",
      role: "assistant",
      toolCalls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "lookup", arguments: '{"q":1}' },
        },
      ],
    },
    { id: "u2", role: "user", content: "segunda" },
    {
      id: "a2",
      role: "assistant",
      toolCalls: [
        {
          id: "call_1~rr2",
          type: "function",
          function: { name: "lookup", arguments: '{"q":2}' },
        },
      ],
    },
  ] as Message[];
  const reloaded = readableTurns(JSON.parse(JSON.stringify(turns)));
  expect(reloaded.unreadable).toBe(0);
  expect(reloaded.messages).toEqual(turns);
});

describe("a delivered file on a stored turn", () => {
  test("the turn parses and its file part stays, though AG-UI's content schema has no file part", () => {
    const turn = {
      id: "m-file",
      role: "assistant",
      content: [
        { type: "text", text: "Here is the file." },
        {
          type: "file",
          fileId: "file-1",
          name: "qa-sentinel.txt",
          size: 60,
          mimeType: "text/plain",
          kind: "code",
        },
      ],
    };
    const { messages, unreadable } = readableTurns([turn]);
    expect(unreadable).toBe(0);
    expect(messages).toHaveLength(1);
    const [message] = messages;
    if (!message) throw new Error("expected the turn to be readable");
    expect(
      (message.content as unknown as { type: string }[]).map(
        (part) => part.type,
      ),
    ).toEqual(["text", "file"]);
  });
});

/**
 * An instruction written for a model is not a turn somebody said (#622).
 *
 * The runner's snapshot carries the prompt that made a handoff speak. Read back, it was restored as
 * the person's message — English, with a Bot id — and shown above the Bot's own sentence. The
 * internal marker drops it, without counting the history as damaged.
 */
describe("an internal instruction", () => {
  test("is left out, and is not counted as unreadable", () => {
    const read = readableTurns([
      {
        id: "internal:handoff:run-1",
        role: "user",
        content:
          "You asked agent-4f2c to help with this and it never answered. Say this in your own words.",
      },
      userTurn,
    ]);

    expect(read.messages.map((message) => message.id)).toEqual([userTurn.id]);
    expect(read.unreadable).toBe(0);
    expect(read.availability).toBe("ready");
  });
});
