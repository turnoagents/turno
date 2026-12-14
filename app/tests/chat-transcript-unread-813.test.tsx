import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #813 — Open conversation at the start of the first unread message:
 * 1. With unread messages: opens at the start of the first unread response & exposes `firstUnreadId`.
 * 2. Without unread messages: opens at the bottom and exposes no `firstUnreadId`.
 * 3. Incoming reply while open follows the bottom; "Jump to latest" stays 1 tap; no horizontal overflow.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async () =>
      Response.json({
        enabled: false,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      }),
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const baseMessages: Message[] = [
  { id: "m1", role: "user", content: "Old question" },
  { id: "m2", role: "assistant", content: "Old answer" },
  { id: "m3", role: "assistant", content: "First unread reply" },
  { id: "m4", role: "assistant", content: "Second unread reply" },
];

const timestamps: Record<string, string> = {
  m1: "2026-12-11T10:00:00.000Z",
  m2: "2026-12-11T10:01:00.000Z",
  m3: "2026-12-11T10:05:00.000Z",
  m4: "2026-12-11T10:06:00.000Z",
};

test("ChatTranscript opens at first unread when unread exists, opens at bottom when none, and avoids horizontal overflow", async () => {
  const scrolledTargets: Array<{ id: string | null; block?: string }> = [];
  const origScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (
    arg?: boolean | ScrollIntoViewOptions,
  ) {
    scrolledTargets.push({
      id: this.getAttribute("data-message-id"),
      block: typeof arg === "object" ? arg?.block : undefined,
    });
  };

  try {
    // Case 1: unread messages present -> exposes data-first-unread-id="m3" and scrolls m3 to start.
    const viewUnread = render(
      <QueryClientProvider client={queryClient}>
        <TurnoChatProvider>
          <ChatTranscript
            busy={false}
            lastReadAt="2026-12-11T10:02:00.000Z"
            messages={baseMessages}
            messageTimes={timestamps}
            restoring={false}
          />
        </TurnoChatProvider>
      </QueryClientProvider>,
    );

    const viewport = viewUnread.container.querySelector(
      '[data-slot="message-scroller-viewport"]',
    );
    expect(viewport).toBeTruthy();
    expect(viewport?.getAttribute("data-first-unread-id")).toBe("m3");
    // No horizontal overflow on transcript viewport/container.
    expect(viewport?.className).toContain("overflow-x-hidden");

    await waitFor(() => {
      expect(
        scrolledTargets.some((t) => t.id === "m3" && t.block === "start"),
      ).toBe(true);
    });
    cleanup();

    // Case 2: no unread messages -> data-first-unread-id is absent and no unread scrollIntoView fires.
    scrolledTargets.length = 0;
    const viewCaughtUp = render(
      <QueryClientProvider client={queryClient}>
        <TurnoChatProvider>
          <ChatTranscript
            busy={false}
            lastReadAt="2026-12-11T10:10:00.000Z"
            messages={baseMessages}
            messageTimes={timestamps}
            restoring={false}
          />
        </TurnoChatProvider>
      </QueryClientProvider>,
    );
    const viewport2 = viewCaughtUp.container.querySelector(
      '[data-slot="message-scroller-viewport"]',
    );
    expect(viewport2?.getAttribute("data-first-unread-id")).toBeNull();
    expect(scrolledTargets.some((t) => t.block === "start")).toBe(false);

    // Case 3: incoming live reply while open does not trigger an unread jump back up.
    const withLiveReply: Message[] = [
      ...baseMessages,
      { id: "m5", role: "assistant", content: "Live incoming reply" },
    ];
    viewCaughtUp.rerender(
      <QueryClientProvider client={queryClient}>
        <TurnoChatProvider>
          <ChatTranscript
            busy={false}
            lastReadAt="2026-12-11T10:10:00.000Z"
            messages={withLiveReply}
            messageTimes={{
              ...timestamps,
              m5: "2026-12-11T10:11:00.000Z",
            }}
            restoring={false}
          />
        </TurnoChatProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(
        viewCaughtUp.container.querySelector('[data-message-id="m5"]'),
      ).toBeTruthy();
    });
    expect(scrolledTargets.some((t) => t.block === "start")).toBe(false);
  } finally {
    Element.prototype.scrollIntoView = origScrollIntoView;
  }
});
