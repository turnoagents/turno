import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import type { QueuedMessage } from "@/components/channels/composer/queue";
import { clearQueues } from "@/components/channels/composer/queue-store";
import { QueueTray } from "@/components/channels/composer/queue-tray";
import { ConversationView } from "@/components/channels/conversation-view";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

const originalFetch = globalThis.fetch;

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("en");
});

beforeEach(() => {
  clearQueues();
  globalThis.fetch = originalFetch;
});

afterEach(cleanup);

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function makeItem(overrides: Partial<QueuedMessage>): QueuedMessage {
  return {
    id: "item-1",
    text: "Queued message",
    attachments: [],
    commandIds: [],
    connectionKeys: [],
    ...overrides,
  };
}

function makeServerWireItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    channelId: "ch-1",
    userId: "user-me",
    authorName: "Alice",
    content: "Queued on server",
    attachmentIds: [],
    attachments: [],
    commandIds: [],
    connectionKeys: [],
    state: "queued",
    claimedBy: null,
    claimedAt: null,
    lastError: null,
    createdAt: "2026-12-13T12:00:00.000Z",
    updatedAt: "2026-12-13T12:00:00.000Z",
    ...overrides,
  };
}

test("shows Edit and Remove only on current user's own items, and displays author name on teammates' items", async () => {
  const edited: Array<{ id: string; text: string }> = [];
  const removed: string[] = [];

  const items: QueuedMessage[] = [
    makeItem({
      id: "mine-1",
      text: "My own queued follow-up",
      userId: "user-me",
      authorName: "Alice",
      state: "queued",
    }),
    makeItem({
      id: "other-1",
      text: "Teammate queued follow-up",
      userId: "user-other",
      authorName: "Bob",
      state: "queued",
    }),
    makeItem({
      id: "mine-sending",
      text: "Currently sending",
      userId: "user-me",
      authorName: "Alice",
      state: "sending",
    }),
  ];

  const { container, queryByLabelText, getByLabelText } = render(
    <QueueTray
      currentUserId="user-me"
      error="Model rate limit"
      onEdit={(id, text) => {
        edited.push({ id, text });
      }}
      onRemove={(id) => {
        removed.push(id);
      }}
      queued={items}
    />,
  );

  // Own queued item has Edit and Remove buttons, and does NOT show author name prefix.
  const editMine = getByLabelText(
    "Edit queued message: My own queued follow-up",
  );
  const removeMine = getByLabelText(
    "Remove queued message: My own queued follow-up",
  );
  expect(editMine).toBeTruthy();
  expect(removeMine).toBeTruthy();

  // Teammate's item has NEITHER Edit NOR Remove, and displays authorName ("Bob").
  expect(
    queryByLabelText("Edit queued message: Teammate queued follow-up"),
  ).toBeNull();
  expect(
    queryByLabelText("Remove queued message: Teammate queued follow-up"),
  ).toBeNull();
  expect(container.textContent).toContain("Bob");

  // Sending item has NEITHER Edit NOR Remove.
  expect(queryByLabelText("Edit queued message: Currently sending")).toBeNull();
  expect(
    queryByLabelText("Remove queued message: Currently sending"),
  ).toBeNull();

  // Queue error alert banner is shown.
  const alert = container.querySelector('[data-slot="queue-error"]');
  expect(alert?.textContent).toContain("Model rate limit");

  // Inline edit saves updated content via userEvent.
  const user = userEvent.setup({ document: container.ownerDocument });
  await user.click(editMine);
  const input = container.querySelector<HTMLInputElement>("input");
  expect(input).toBeTruthy();
  if (input) {
    await user.clear(input);
    await user.type(input, "Updated follow-up{Enter}");
  }
  expect(edited).toEqual([{ id: "mine-1", text: "Updated follow-up" }]);

  // Remove invokes onRemove with own item id.
  await user.click(removeMine);
  expect(removed).toEqual(["mine-1"]);
});

test("Volta 4 C & F: Try again button appears only on own paused item, and QueueTray preserves line-clamp-2 break-words and attachment role=img aria-label", async () => {
  const retried: string[] = [];
  const items: QueuedMessage[] = [
    makeItem({
      id: "paused-mine",
      text: "My paused message with long text",
      userId: "user-me",
      authorName: "Alice",
      state: "queued",
      lastError: "Upstream 503",
      attachments: [
        {
          id: "att-1",
          type: "document",
          source: { type: "url", value: "/api/attachments/att-1" },
          filename: "a.pdf",
          status: "ready",
        },
        {
          id: "att-2",
          type: "document",
          source: { type: "url", value: "/api/attachments/att-2" },
          filename: "b.pdf",
          status: "ready",
        },
      ],
    }),
    makeItem({
      id: "paused-other",
      text: "Teammate paused message",
      userId: "user-other",
      authorName: "Bob",
      state: "queued",
      lastError: "Upstream 503",
    }),
  ];

  const { container, getAllByRole, getByRole } = render(
    <QueueTray
      currentUserId="user-me"
      error="Upstream 503"
      onRetry={(id) => retried.push(id)}
      queued={items}
    />,
  );

  // Only own paused item gets a "Try again" button.
  const retryButtons = container.querySelectorAll('[data-slot="queue-retry"]');
  expect(retryButtons).toHaveLength(1);
  const user = userEvent.setup({ document: container.ownerDocument });
  await user.click(retryButtons[0] as HTMLElement);
  expect(retried).toEqual(["paused-mine"]);

  // Text span uses line-clamp-2 + break-words (not truncate).
  const bubble = container.querySelector('[data-slot="queued-bubble"]');
  const textSpan = bubble?.querySelector("span.line-clamp-2");
  expect(textSpan).not.toBeNull();
  expect(textSpan?.className).toContain("break-words");

  // Attachment badge has role="img" and aria-label="2 attachments".
  const attImg = getByRole("img", { name: "2 attachments" });
  expect(attImg).toBeTruthy();
  expect(getAllByRole("img", { name: "2 attachments" })).toHaveLength(1);
});

test("Volta 4 B: direct submit while server queue is paused sends ONLY the live draft (no merge/duplication)", async () => {
  const serverItem = makeServerWireItem({
    id: "22222222-2222-4222-8222-222222222222",
    content: "Paused server item",
    lastError: "Previous turn failed",
  });
  let serverQueue = [serverItem];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/channels/ch-b/queue")) {
      return Response.json({
        items: serverQueue,
        lastError: serverQueue[0]?.lastError ?? null,
      });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }) as unknown as typeof fetch;

  const submitted: string[] = [];
  const view = render(
    <ConversationView
      channelId="ch-b"
      currentUserId="user-me"
      messages={[]}
      onSubmit={async (draft: ComposerDraft) => {
        submitted.push(draft.text);
      }}
      pending={false}
      queueWhileBusy
      threadId="thread-b"
    />,
  );

  // Wait for server queue to load and show paused error.
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-slot="queue-error"]'),
    ).not.toBeNull(),
  );

  // User types and sends a direct message while the server queue is paused.
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Direct message now",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));

  await waitFor(() => expect(submitted).toEqual(["Direct message now"]));
  // The paused server item was NOT merged into the direct message.
  expect(submitted[0]).not.toContain("Paused server item");
  // Server item remains untouched on the server (1 direct + 1 server = 2 total, no duplicate).
  expect(serverQueue).toHaveLength(1);
  serverQueue = [];
});

test("Volta 4 A & E: claimed draft carries messageId=claimed.id and onAccepted confirms sent BEFORE onSubmit resolves (and does not release on later failure)", async () => {
  const itemId = "33333333-3333-4333-8333-333333333333";
  let serverItems = [
    makeServerWireItem({
      id: itemId,
      channelId: "ch-e",
      content: "Queued for immediate accept",
    }),
  ];
  const calls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    if (method === "GET" && url.endsWith("/api/channels/ch-e/queue")) {
      return Response.json({ items: serverItems, lastError: null });
    }
    if (
      method === "POST" &&
      url.endsWith(`/api/channels/ch-e/queue/${itemId}/claim`)
    ) {
      serverItems = serverItems.map((i) => ({ ...i, state: "sending" }));
      return Response.json(serverItems[0]);
    }
    if (
      method === "POST" &&
      url.endsWith(`/api/channels/ch-e/queue/${itemId}/sent`)
    ) {
      serverItems = [];
      return Response.json({ ok: true });
    }
    if (
      method === "POST" &&
      url.endsWith(`/api/channels/ch-e/queue/${itemId}/release`)
    ) {
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }) as unknown as typeof fetch;

  let rejectTurn!: (err: Error) => void;
  const receivedDrafts: ComposerDraft[] = [];

  const view = render(
    <ConversationView
      channelId="ch-e"
      currentUserId="user-me"
      messages={[]}
      onSubmit={async (draft: ComposerDraft) => {
        receivedDrafts.push(draft);
        // Simulate channel-chat.tsx adding the message to the transcript before the model answers.
        draft.onAccepted?.();
        await new Promise<void>((_resolve, reject) => {
          rejectTurn = reject;
        });
      }}
      pending={false}
      queueWhileBusy
      threadId="thread-e"
    />,
  );

  // Wait for claim -> onSubmit -> onAccepted -> POST /sent, while onSubmit is STILL pending.
  await waitFor(() =>
    expect(
      calls.some((c) => c === `POST /api/channels/ch-e/queue/${itemId}/sent`),
    ).toBe(true),
  );
  expect(receivedDrafts[0]?.messageId).toBe(itemId);
  // Tray item is already removed while the model turn is still in flight.
  expect(
    view.container.querySelector('[data-testid="queued-message"]'),
  ).toBeNull();

  // Now simulate the turn failing AFTER the message was already accepted into the conversation.
  rejectTurn(new Error("Model crashed mid-answer"));
  await new Promise((r) => setTimeout(r, 50));

  // Must NOT release the item back to the queue.
  expect(
    calls.some((c) => c === `POST /api/channels/ch-e/queue/${itemId}/release`),
  ).toBe(false);
});

test("Volta 4 F: failed enqueueServerMessage keeps local item across refreshServerQueue and retries on next refresh", async () => {
  let postShouldFail = true;
  let serverItems: ReturnType<typeof makeServerWireItem>[] = [];
  let postAttempts = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && url.endsWith("/api/channels/ch-f/queue")) {
      return Response.json({ items: serverItems, lastError: null });
    }
    if (method === "POST" && url.endsWith("/api/channels/ch-f/queue")) {
      postAttempts += 1;
      if (postShouldFail) {
        return Response.json({ error: "Temporary outage" }, { status: 503 });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        content?: string;
      };
      const created = makeServerWireItem({
        id: "44444444-4444-4444-8444-444444444444",
        channelId: "ch-f",
        content: body.content ?? "",
      });
      serverItems = [created];
      return Response.json(created, { status: 201 });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }) as unknown as typeof fetch;

  const view = render(
    <ConversationView
      channelId="ch-f"
      currentUserId="user-me"
      messages={[]}
      onSubmit={async () => {}}
      pending
      queueWhileBusy
      threadId="thread-f"
    />,
  );

  // Wait for initial GET /queue to mark serverQueueActiveRef = true.
  await new Promise((r) => setTimeout(r, 40));

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Survive temporary outage",
  );
  await user.click(view.getByRole("button", { name: "Queue message" }));

  // First POST fails -> item stays visible locally.
  await waitFor(() => expect(postAttempts).toBe(1));
  await waitFor(() =>
    expect(view.container.textContent).toContain("Survive temporary outage"),
  );

  // Trigger a refreshServerQueue while POST still fails: item must NOT vanish!
  window.dispatchEvent(
    new CustomEvent("turno:channel-queue-updated", {
      detail: { channelId: "ch-f" },
    }),
  );
  await waitFor(() => expect(postAttempts).toBe(2));
  expect(view.container.textContent).toContain("Survive temporary outage");

  // Now server recovers: next refresh flushes the local item to the server.
  postShouldFail = false;
  window.dispatchEvent(
    new CustomEvent("turno:channel-queue-updated", {
      detail: { channelId: "ch-f" },
    }),
  );
  await waitFor(() => expect(serverItems).toHaveLength(1));
  expect(serverItems[0]?.content).toBe("Survive temporary outage");
  expect(view.container.textContent).toContain("Survive temporary outage");
});
