// Ported from CopilotKit/OpenBot, #2668 (MIT).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { agentKeys, agentListQueryOptions } from "@/lib/agents/queries";
import { channelKeys, channelListQueryOptions } from "@/lib/channels/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * THE BOT LIST AND THE CONVERSATION LIST ARE READ ONCE, NOT ONCE PER THING THAT SHOWS THEM. Every
 * avatar, reply, picker and sidebar row that names a Bot or a conversation holds one of these two
 * lists, and with no `staleTime` each one that mounted read the whole list again, every page of it.
 * A long conversation scrolled into view mounted a reply at a time: one read of every Bot, and one
 * of every conversation, for each.
 *
 * A person with 250 Bots and 450 conversations: replies mount in twenty batches, ten at a time, as
 * a conversation scrolls; nothing more is read. A change made here still reads each list again.
 */

const BOTS = 250;
const CONVERSATIONS = 450;

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let botReads = 0;
let conversationReads = 0;

const bots = Array.from({ length: BOTS }, (_, index) => ({
  id: `bot-${index}`,
  name: `Bot ${index}`,
  visibility: "private",
  mine: true,
  canManage: true,
}));
const conversations = Array.from({ length: CONVERSATIONS }, (_, index) => ({
  id: `conversation-${index}`,
  name: `Conversation ${index}`,
  agentIds: ["bot-0"],
  threadId: `thread-${index}`,
  active: true,
  lastMessageAt: "2026-11-19T09:00:00.000Z",
  createdAt: "2026-11-19T09:00:00.000Z",
}));

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://127.0.0.1:3010");
    if (url.pathname === "/api/agents") {
      botReads++;
      return NativeResponse.json({ agents: bots });
    }
    if (url.pathname === "/api/channels") {
      conversationReads++;
      return NativeResponse.json({
        channels: conversations,
        nextCursor: null,
      });
    }
    return NativeResponse.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
});
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** One reply: the Bot who said it, and the conversation it is in, each read from its list. */
function Reply() {
  const roster = useQuery(agentListQueryOptions());
  const list = useInfiniteQuery(channelListQueryOptions());
  return (
    <li>
      {roster.data?.[0]?.name}
      {list.data?.[0]?.id}
    </li>
  );
}

let showMore: (count: number) => void = () => {};
function Conversation() {
  const [shown, setShown] = useState(1);
  showMore = setShown;
  return (
    <ul>
      {Array.from({ length: shown }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: replies are only ever added at the end.
        <Reply key={index} />
      ))}
    </ul>
  );
}

test("replies mounting as a long conversation scrolls read neither list again, and a change here still reads each", async () => {
  // As the app's own client: no retries, no reading on focus, and no staleTime of its own.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <Conversation />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(botReads).toBe(1));
  // The conversation list reads its first page; more only when the sidebar asks for them.
  await waitFor(() => expect(conversationReads).toBe(1));
  await act(settleReactWork);

  for (let batch = 1; batch <= 20; batch++) {
    await act(async () => showMore(1 + batch * 10));
    await act(settleReactWork);
  }
  expect(botReads).toBe(1);
  expect(conversationReads).toBe(1);

  // A Bot made or changed here reads the Bots again; a conversation changed here, the conversations.
  await act(async () => {
    await client.invalidateQueries({ queryKey: agentKeys.all });
    await client.invalidateQueries({ queryKey: channelKeys.list() });
  });
  expect(botReads).toBe(2);
  expect(conversationReads).toBe(2);
}, 20_000);
