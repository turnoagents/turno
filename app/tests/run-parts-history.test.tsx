// Ported from CopilotKit/OpenBot PR #3080 (9fde09ca0) (MIT). See THIRD_PARTY_NOTICES.md.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MessageSchema } from "@ag-ui/core/schemas";
import {
  fillRunParts,
  RUN_PARTS,
  RUN_PARTS_NEEDED,
  RUN_PARTS_NEEDED_TYPE,
} from "@openbot/shared/run-parts";
import { readableStoredTurns } from "@openbot/shared/stored-turns";
import { QueryClient } from "@tanstack/react-query";
import {
  forgetHeldRunParts,
  holdPartOfHistory,
  partsByReference,
} from "@/lib/copilot/run-parts";
import { deploymentKeys } from "@/lib/deployment/queries";

/**
 * A LONG CONVERSATION'S RUN NAMES THE FIRST MESSAGE IT HOLDS, AND THE SERVER PUTS THE REST BACK.
 *
 * The screen holds the newest page of a 200-message thread. With a server that takes the history by
 * reference (`runHistoryByReference`), the run carries that page and `{ before: <first id> }`; the
 * server's `fillRunParts` puts the 150 stored messages before it back. Against a server that does
 * not take it, or one that lost the anchor, the screen reads the whole history first and sends the
 * run whole, so a Bot is never sent the newest page as though it were the conversation.
 */

const STORED_COUNT = 200;
const PAGE = 50;

function storedThread() {
  return Array.from({ length: STORED_COUNT }, (_, index) =>
    index % 2 === 0
      ? { id: `m${index}`, role: "user", content: `Question ${index}` }
      : { id: `m${index}`, role: "assistant", content: `Answer ${index}` },
  );
}

const stored = storedThread();
const firstHeld = `m${STORED_COUNT - PAGE}`;

function screenRun() {
  return {
    threadId: "thread-long",
    runId: "run-long",
    state: {},
    messages: [
      ...stored.slice(STORED_COUNT - PAGE),
      { id: "m-new", role: "user", content: "And the next one?" },
    ],
    forwardedProps: {},
  };
}

function conversationIds(body: Record<string, unknown>): string[] {
  return (body.messages as { id: string }[]).map((message) => message.id);
}

async function serverHistory(_threadId: string, before: string) {
  const at = stored.findIndex((message) => message.id === before);
  if (at < 0) return undefined;
  return readableStoredTurns(
    stored.slice(0, at),
    (candidate) => MessageSchema.safeParse(candidate).success,
  ).messages;
}

describe("app run parts with the history by reference (#784)", () => {
  let queries: QueryClient;
  let wireBodies: Record<string, unknown>[];
  let handed: Record<string, unknown>[];
  let serverTakesHistory: boolean;
  let serverKnowsAnchor: boolean;
  let holder: object;
  let threadReads: URL[];
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    forgetHeldRunParts();
    queries = new QueryClient();
    wireBodies = [];
    handed = [];
    serverTakesHistory = true;
    serverKnowsAnchor = true;
    holder = {};
    threadReads = [];
    holdPartOfHistory("thread-long", true, holder);
    queries.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      runPartsByReference: true,
      runStateByReference: true,
      runHistoryByReference: true,
    });
  });

  afterEach(() => {
    holdPartOfHistory("thread-long", false, holder);
    globalThis.fetch = originalFetch;
  });

  /** The store, answering one page at a time as the local server does (100 at most). */
  function historyServer() {
    return (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://openbot.test");
      threadReads.push(url);
      const limit = Number(url.searchParams.get("limit") ?? "100");
      const cursor = url.searchParams.get("cursor");
      let end = stored.length;
      if (cursor !== null) {
        const at = stored.findIndex((message) => message.id === cursor);
        end = at === -1 ? stored.length : at;
      }
      const start = Math.max(0, end - limit);
      const page = stored.slice(start, end);
      return Response.json({
        messages: page,
        nextCursor: start > 0 ? (page[0]?.id ?? null) : null,
      });
    }) as typeof fetch;
  }

  function server() {
    return async (_url: string, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      wireBodies.push(body);
      const filled = await fillRunParts(body, async () => undefined, {
        ...(serverTakesHistory
          ? {
              history: serverKnowsAnchor
                ? serverHistory
                : async () => undefined,
            }
          : {}),
      });
      if (filled.outcome === "needed")
        return new Response(
          JSON.stringify({
            type: RUN_PARTS_NEEDED_TYPE,
            title: "Some of this run's parts aren't here.",
            status: 409,
            code: RUN_PARTS_NEEDED,
            parts: filled.parts,
          }),
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        );
      const whole = filled.outcome === "filled" ? filled.body : body;
      handed.push(whole);
      return new Response("data: {}\n\n", {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };
  }

  test("the run carries the newest page and names it; the server restores the 200-message history", async () => {
    const send = partsByReference(server(), queries);
    const run = screenRun();
    const response = await send("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      body: JSON.stringify(run),
    });
    expect(response.status).toBe(200);

    const references = (
      (wireBodies[0]?.context ?? {}) as Record<string, unknown>
    )[RUN_PARTS] as { history?: { before: string } };
    expect(references.history).toEqual({ before: firstHeld });
    expect(conversationIds(wireBodies[0] ?? {})).toHaveLength(PAGE + 1);

    expect(handed).toHaveLength(1);
    expect(conversationIds(handed[0] ?? {})).toHaveLength(STORED_COUNT + 1);
    expect(conversationIds(handed[0] ?? {}).slice(0, STORED_COUNT)).toEqual(
      stored.map((message) => message.id),
    );
  });

  test("a server that does not take the history is sent the whole conversation, read first", async () => {
    queries.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      runPartsByReference: true,
      runStateByReference: true,
      runHistoryByReference: false,
    });
    globalThis.fetch = historyServer();

    const send = partsByReference(server(), queries);
    const response = await send("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      body: JSON.stringify(screenRun()),
    });
    expect(response.status).toBe(200);
    expect(conversationIds(wireBodies[0] ?? {})).toHaveLength(STORED_COUNT + 1);
    // The whole history was read a page at a time, never in one unbounded call.
    expect(threadReads).toHaveLength(2);
    expect(threadReads.map((url) => url.searchParams.get("limit"))).toEqual([
      "100",
      "100",
    ]);
    expect(threadReads[0]?.searchParams.get("cursor")).toBeNull();
    expect(threadReads[1]?.searchParams.get("cursor")).toBe("m100");
    const references = (
      wireBodies[0]?.context as Record<string, unknown> | undefined
    )?.[RUN_PARTS] as { history?: unknown } | undefined;
    // It went whole, not by reference at all.
    expect(references).toBeUndefined();
    expect(conversationIds(handed[0] ?? {})).toHaveLength(STORED_COUNT + 1);
  });

  test("a server that lost the anchor refuses, and the run goes again with the whole history", async () => {
    serverKnowsAnchor = false;
    globalThis.fetch = historyServer();

    const send = partsByReference(server(), queries);
    const response = await send("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      body: JSON.stringify(screenRun()),
    });
    expect(response.status).toBe(200);
    /*
     * First the page with the reference; then every part whole with the history still by
     * reference; only the second refusal reads the conversation, a page at a time, and sends it
     * whole.
     */
    expect(wireBodies.length).toBe(3);
    expect(conversationIds(wireBodies[0] ?? {})).toHaveLength(PAGE + 1);
    expect(conversationIds(wireBodies[1] ?? {})).toHaveLength(PAGE + 1);
    expect(conversationIds(wireBodies[2] ?? {})).toHaveLength(STORED_COUNT + 1);
    expect(conversationIds(handed.at(-1) ?? {})).toHaveLength(STORED_COUNT + 1);
    expect(threadReads).toHaveLength(2);
    expect(threadReads.map((url) => url.searchParams.get("limit"))).toEqual([
      "100",
      "100",
    ]);
  });

  test("a conversation that holds all of it sends no reference", async () => {
    holdPartOfHistory("thread-long", false, holder);
    const send = partsByReference(server(), queries);
    const run = {
      ...screenRun(),
      messages: [
        ...stored,
        { id: "m-new", role: "user", content: "And the next one?" },
      ],
    };
    const response = await send("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      body: JSON.stringify(run),
    });
    expect(response.status).toBe(200);
    const references = (
      (wireBodies[0]?.context ?? {}) as Record<string, unknown>
    )[RUN_PARTS] as { history?: unknown } | undefined;
    if (!references) throw new Error("the run did not name its parts at all");
    expect(Object.hasOwn(references, "history")).toBe(false);
  });
});
