/**
 * #458 (v2), point 2: the creators that want a NEW conversation still get one.
 *
 * THE ROUTE MUST NOT ANSWER WITH THE BOT'S MAIN CONVERSATION. `POST /api/channels` with one Bot and
 * no title is the body three different creators send: "New subject" creates and then names, a
 * routine's new conversation creates and then names, and the composer's first send creates and —
 * when the start fails — deletes with `discardFailedStart`. Answering the main from that route
 * renamed the main as a subject, and a failed start deleted it with the whole history.
 *
 * These two are driven as the app drives them, over the same `client` every screen uses, with only
 * `fetch` replaced: the assertions are about which requests leave the page.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { createSubjectMutationOptions } from "@/lib/channels/mutations";
import { createRoutineMutationOptions } from "@/lib/routines/mutations";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type Call = { method: string; path: string; body: unknown };

const originalFetch = globalThis.fetch;

/** A server for the two creators: a new channel per POST, and a name for it. */
function stubServer(): { calls: Call[]; created: string[] } {
  const calls: Call[] = [];
  const created: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path: url.pathname, body });

      if (url.pathname === "/api/channels" && method === "POST") {
        // Deliberately NOT the main: a creator asks for a conversation of its own.
        const id = `new-${created.length + 1}`;
        created.push(id);
        return Response.json(
          { channel: { id, name: "", agentIds: ["agent-1"] } },
          { status: 201 },
        );
      }
      if (/^\/api\/channels\/[^/]+\/title$/.test(url.pathname)) {
        return Response.json({ summary: { id: "new-1", name: "Assunto" } });
      }
      if (url.pathname === "/api/routines" && method === "POST") {
        return Response.json({ id: "routine-1" }, { status: 201 });
      }
      return new Response(JSON.stringify({ error: "unexpected" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  return { calls, created };
}

function client(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("a NEW conversation is still new (#458)", () => {
  test("New subject creates a channel of its own and names it", async () => {
    const { calls, created } = stubServer();
    const options = createSubjectMutationOptions(client());

    await options.mutationFn?.(
      { agentId: "agent-1", title: "Assunto" },
      undefined as never,
    );

    expect(created).toEqual(["new-1"]);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /api/channels",
      "PUT /api/channels/new-1/title",
    ]);
    expect(calls[0]?.body).toEqual({ agentIds: ["agent-1"] });
    // The Bot's main is asked for by `GET …/main`, never by a create.
    expect(calls.some((call) => call.path.endsWith("/main"))).toBe(false);
  });

  test("a routine in a new conversation sends the sentinel and lets the server make it", async () => {
    /*
     * #633: the server owns the room now, so it can tell a room made FOR the routine from one the
     * person already used, and archive the former when the routine is deleted. The page sends
     * "new" as it always did; it no longer starts a conversation first.
     */
    const { calls, created } = stubServer();
    const options = createRoutineMutationOptions(client());

    await options.mutationFn?.(
      {
        agentId: "agent-1",
        instruction: "Resuma as notícias",
        cron: "0 9 * * *",
        timezone: "America/Sao_Paulo",
        channelId: "new",
      } as Parameters<NonNullable<typeof options.mutationFn>>[0],
      undefined as never,
    );

    expect(created).toEqual([]);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /api/routines",
    ]);
    expect(calls[0]?.body).toMatchObject({
      channelId: "new",
      instruction: "Resuma as notícias",
    });
    expect(calls.some((call) => call.path.endsWith("/main"))).toBe(false);
  });
});
