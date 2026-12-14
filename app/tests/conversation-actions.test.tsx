import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useConversationMenu } from "@/components/channels/conversation-actions";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ChannelSummary } from "@/lib/channels/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Pin and Delete in the bar's More menu of an open conversation. Whether it is pinned is read from
 * the sidebar's list, and leaving the conversation is the caller's, so these tests serve the list
 * and assert on the requests and on when `leave` ran.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function summary(
  id: string,
  pinned: boolean,
  named: string | null = null,
): ChannelSummary {
  return {
    id,
    name: "Expenses",
    agentIds: ["expenses"],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    summary: named,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    pinned,
    lastReadAt: null,
  };
}

const requests: string[] = [];
function serving(channels: ChannelSummary[]) {
  requests.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requests.push(`${method} ${String(input)}`);
    if (method === "GET") return Response.json({ channels, nextCursor: null });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
}

/** The bar's More menu, held open: its items inside the menu and its dialog beside it, as the bar draws them. */
function Menu({
  leave,
  title = "Expenses",
}: {
  leave: () => Promise<unknown>;
  title?: string;
}) {
  const conversation = useConversationMenu({
    channelId: "c1",
    leave,
    name: "Expenses",
    title,
  });
  return (
    <DropdownMenu open>
      <DropdownMenuTrigger render={<button type="button">More</button>} />
      <DropdownMenuContent>{conversation.items}</DropdownMenuContent>
      {conversation.dialog}
    </DropdownMenu>
  );
}

function draw(
  leave: () => Promise<unknown> = async () => {},
  title: string | undefined = undefined,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Menu leave={leave} title={title} />
    </QueryClientProvider>,
  );
}

test("a conversation that is not pinned offers Pin, and pinning asks for it", async () => {
  serving([summary("c1", false)]);
  const view = draw();

  const pin = await view.findByRole("menuitem", { name: "Pin conversation" });
  await waitFor(() => expect(pin.hasAttribute("data-disabled")).toBe(false));
  fireEvent.click(pin);

  await waitFor(() => expect(requests).toContain("PUT /api/channels/c1/pin"));
});

test("a pinned conversation offers Unpin", async () => {
  serving([summary("c1", true)]);
  const view = draw();

  expect(
    await view.findByRole("menuitem", { name: "Unpin conversation" }),
  ).toBeTruthy();
});

test("Delete is confirmed, and leaves the conversation before deleting it", async () => {
  serving([summary("c1", false)]);
  let deletedBeforeLeaving = false;
  const view = draw(async () => {
    deletedBeforeLeaving = requests.includes("DELETE /api/channels/c1");
  });

  fireEvent.click(
    await view.findByRole("menuitem", { name: "Delete conversation…" }),
  );
  expect(requests).not.toContain("DELETE /api/channels/c1");

  fireEvent.click(await view.findByRole("button", { name: "Delete" }));

  await waitFor(() => expect(requests).toContain("DELETE /api/channels/c1"));
  /*
   * Leaving first, so whatever drew the dialog can unmount before the delete lands. The number of
   * requests already made by then is somebody else's business (the dialog reads the edition to word
   * itself), so this asserts the order and not a count.
   */
  expect(deletedBeforeLeaving).toBe(false);
});

test("Delete asks about the conversation by its name, not its agent's", async () => {
  /*
   * The channel's `name` is its Bot's ("Expenses"); the conversation is called by its own name. The
   * question read "Delete Expenses?" and looked like deleting the Bot. Ported from
   * CopilotKit/OpenBot, #1535 (MIT).
   */
  serving([summary("c1", false, "Kingfisher Back Colour")]);
  const view = draw(async () => {}, "Kingfisher Back Colour");

  fireEvent.click(
    await view.findByRole("menuitem", { name: "Delete conversation…" }),
  );

  expect(
    await view.findByRole("dialog", {
      name: "Delete “Kingfisher Back Colour”?",
    }),
  ).toBeTruthy();
});

test("a conversation nobody has used yet asks without quoting a name", async () => {
  serving([summary("c1", false)]);
  const view = draw(async () => {}, "");

  fireEvent.click(
    await view.findByRole("menuitem", { name: "Delete conversation…" }),
  );

  expect(
    await view.findByRole("dialog", { name: "Delete this conversation?" }),
  ).toBeTruthy();
});
