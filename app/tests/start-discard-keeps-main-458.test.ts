/**
 * #458 (v2), point 2: a failed start discards the conversation IT MADE, never the Bot's main one.
 *
 * THE RISK ATLAS NAMED. `useStartChannel` creates through `POST /api/channels`, saves the pick, and
 * on failure calls `discardFailedStart` — a `DELETE …?discardFailedStart=true` against the id the
 * create answered. When the create route was made to answer the main conversation, that id WAS the
 * main one, so a failed pick deleted the Bot's whole history.
 *
 * This drives the same two functions the hook binds (`createChannelMutationOptions` and
 * `deleteChannelMutationOptions(client, true)`) through `startWithModel`, with only `fetch`
 * replaced, and follows the ids: the create must ask for a NEW conversation, and the discard must
 * name that one — never the id the main conversation route answers.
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
import {
  createChannelMutationOptions,
  deleteChannelMutationOptions,
} from "@/lib/channels/mutations";
import { startWithModel } from "@/lib/channels/start";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type Call = { method: string; path: string };

const originalFetch = globalThis.fetch;
const MAIN = "channel-main";

/** A server where the Bot already has a main conversation, and every create makes a new one. */
function stubServer(): { calls: Call[] } {
  const calls: Call[] = [];
  let made = 0;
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
      calls.push({ method, path: url.pathname + url.search });

      if (url.pathname.endsWith("/main")) {
        return Response.json({ channel: { id: MAIN } });
      }
      if (url.pathname === "/api/channels" && method === "POST") {
        made += 1;
        return Response.json(
          { channel: { id: `channel-new-${made}` } },
          { status: 201 },
        );
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ error: "unexpected" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  return { calls };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("a failed start (#458)", () => {
  test("discards the conversation it created, leaving the main one alone", async () => {
    const { calls } = stubServer();
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const create = createChannelMutationOptions(queryClient);
    const discard = deleteChannelMutationOptions(queryClient, true);

    await expect(
      startWithModel({
        pick: { model: "gpt-6-astra", effort: "low" },
        create: async () => {
          const channel = await create.mutationFn?.(
            ["agent-1"],
            undefined as never,
          );
          if (!channel) throw new Error("the stub made no channel");
          return channel;
        },
        // The pick is refused — the case that used to take the whole main conversation with it.
        save: async () => {
          throw new Error("That model isn't available.");
        },
        discard: async (channelId) => {
          await discard.mutationFn?.(channelId, undefined as never);
        },
        open: async () => {
          throw new Error("nothing should open after a failed start");
        },
      }),
    ).rejects.toThrow("That model isn't available.");

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /api/channels",
      "DELETE /api/channels/channel-new-1?discardFailedStart=true",
    ]);
    // The main was never read through the create, and never deleted.
    expect(calls.some((call) => call.path === `/api/channels/${MAIN}`)).toBe(
      false,
    );
    expect(calls.some((call) => call.path.endsWith("/main"))).toBe(false);
  });
});
