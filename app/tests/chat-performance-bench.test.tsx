import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Profiler, type ReactNode, useState } from "react";
import {
  dropCarriedItems,
  toVisibleChatItems,
} from "@/components/channels/chat-messages";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Composer } from "@/components/channels/composer";
import { ConversationView } from "@/components/channels/conversation-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ReactionGroup } from "@/lib/reactions";

const origFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({}), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  if (typeof window.ResizeObserver === "undefined") {
    // Minimal ResizeObserver polyfill for Happy-DOM layout measurements
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window.IntersectionObserver === "undefined") {
    (
      window as unknown as { IntersectionObserver: unknown }
    ).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

afterAll(() => {
  globalThis.fetch = origFetch;
  GlobalRegistrator.unregister();
});

function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

function buildConversation(pairCount: number): {
  messages: Message[];
  messageTimes: Record<string, string>;
} {
  const messages: Message[] = [];
  const messageTimes: Record<string, string> = {};
  const baseMs = Date.parse("2026-12-13T12:00:00.000Z");

  for (let i = 0; i < pairCount; i += 1) {
    const userId = `u-${i}`;
    const assistantId = `a-${i}`;
    messages.push({
      id: userId,
      role: "user",
      content: `Question #${i + 1}: please summarize the latest status for milestone ${i + 1} and list any blockers.`,
    });
    messageTimes[userId] = new Date(baseMs + i * 60_000).toISOString();

    messages.push({
      id: assistantId,
      role: "assistant",
      content:
        `Milestone **#${i + 1}** is on track.\n\n` +
        `- API p95 latency: \`142ms\`\n` +
        `- Open tasks: ${i % 5} remaining\n` +
        `- Next review scheduled for Monday at 10:00.`,
    });
    messageTimes[assistantId] = new Date(
      baseMs + i * 60_000 + 8_000,
    ).toISOString();
  }
  return { messages, messageTimes };
}

test("BENCH 1 — Streaming 30 chunks into a 60-message ConversationView (commit latency + composer render isolation)", () => {
  const { messages: initialMessages, messageTimes } = buildConversation(30);
  const streamingId = "a-stream-live";
  const allInitial: Message[] = [
    ...initialMessages,
    { id: "u-live", role: "user", content: "Generate a rollout checklist." },
    { id: streamingId, role: "assistant", content: "Starting" },
  ];
  messageTimes["u-live"] = "2026-12-13T13:00:00.000Z";
  messageTimes[streamingId] = "2026-12-13T13:00:02.000Z";

  let totalActualDuration = 0;
  let commitCount = 0;

  const { rerender } = render(
    <Wrapper>
      <Profiler
        id="conversation-stream"
        onRender={(_id, _phase, actualDuration) => {
          totalActualDuration += actualDuration;
          commitCount += 1;
        }}
      >
        <ConversationView
          channelId="ch-bench-1"
          threadId="th-bench-1"
          messages={allInitial}
          messageTimes={messageTimes}
          busy
          pending
          isWorking
          queueWhileBusy
          onSubmit={async () => {}}
          onReact={() => {}}
          onReplyTo={() => {}}
          onMarkUnread={() => {}}
        />
      </Profiler>
    </Wrapper>,
  );

  // Reset counters after initial mount
  totalActualDuration = 0;
  commitCount = 0;

  let currentMessages = allInitial;
  const CHUNKS = 30;
  const t0 = performance.now();
  for (let c = 1; c <= CHUNKS; c += 1) {
    const nextText = `${String(currentMessages[currentMessages.length - 1]?.content ?? "")} step-${c} verified;`;
    currentMessages = [
      ...currentMessages.slice(0, -1),
      { id: streamingId, role: "assistant", content: nextText },
    ];
    act(() => {
      rerender(
        <Wrapper>
          <Profiler
            id="conversation-stream"
            onRender={(_id, _phase, actualDuration) => {
              totalActualDuration += actualDuration;
              commitCount += 1;
            }}
          >
            <ConversationView
              channelId="ch-bench-1"
              threadId="th-bench-1"
              messages={currentMessages}
              messageTimes={messageTimes}
              busy
              pending
              isWorking
              queueWhileBusy
              onSubmit={async () => {}}
              onReact={() => {}}
              onReplyTo={() => {}}
              onMarkUnread={() => {}}
            />
          </Profiler>
        </Wrapper>,
      );
    });
  }
  const wallMs = performance.now() - t0;

  console.log(
    `[BENCH 1: Streaming ${CHUNKS} chunks on 62 msgs] wall=${wallMs.toFixed(1)}ms | avg/chunk=${(wallMs / CHUNKS).toFixed(2)}ms | reactActual=${totalActualDuration.toFixed(1)}ms | commits=${commitCount}`,
  );
  expect(commitCount).toBeGreaterThanOrEqual(CHUNKS);
});

test("BENCH 2 — Reaction / Mark-Unread click updates on 60-message ChatTranscript", () => {
  const { messages, messageTimes } = buildConversation(30);
  const onReact = () => {};
  const onReplyTo = () => {};
  const onMarkUnread = () => {};

  let totalActualDuration = 0;
  let commits = 0;

  const { rerender } = render(
    <Wrapper>
      <Profiler
        id="transcript-click"
        onRender={(_id, _phase, actualDuration) => {
          totalActualDuration += actualDuration;
          commits += 1;
        }}
      >
        <ChatTranscript
          channelId="ch-bench-2"
          threadId="th-bench-2"
          messages={messages}
          messageTimes={messageTimes}
          reactions={new Map()}
          onReact={onReact}
          onReplyTo={onReplyTo}
          onMarkUnread={onMarkUnread}
          markedMessageId={null}
          actionsPending={false}
        />
      </Profiler>
    </Wrapper>,
  );

  totalActualDuration = 0;
  commits = 0;

  const CLICKS = 20;
  const t0 = performance.now();
  for (let i = 0; i < CLICKS; i += 1) {
    const nextReactions = new Map<string, readonly ReactionGroup[]>();
    if (i % 2 === 0) {
      nextReactions.set("a-29", [
        { emoji: "👍", count: 1, mine: true, people: ["You"] },
      ]);
    }
    act(() => {
      rerender(
        <Wrapper>
          <Profiler
            id="transcript-click"
            onRender={(_id, _phase, actualDuration) => {
              totalActualDuration += actualDuration;
              commits += 1;
            }}
          >
            <ChatTranscript
              channelId="ch-bench-2"
              threadId="th-bench-2"
              messages={messages}
              messageTimes={messageTimes}
              reactions={nextReactions}
              onReact={onReact}
              onReplyTo={onReplyTo}
              onMarkUnread={onMarkUnread}
              markedMessageId={i % 2 === 0 ? "a-29" : null}
              actionsPending={i % 2 === 0}
            />
          </Profiler>
        </Wrapper>,
      );
    });
  }
  const wallMs = performance.now() - t0;

  console.log(
    `[BENCH 2: ${CLICKS} action clicks on 60 msgs] wall=${wallMs.toFixed(1)}ms | avg/click=${(wallMs / CLICKS).toFixed(2)}ms | reactActual=${totalActualDuration.toFixed(1)}ms | commits=${commits}`,
  );
  expect(commits).toBeGreaterThanOrEqual(CLICKS);
});

test("BENCH 3 — Composer 50 keystrokes (typing latency + synchronous localStorage writes)", () => {
  let localStorageWrites = 0;
  const origSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key: string, value: string) {
    localStorageWrites += 1;
    return origSetItem.call(this, key, value);
  };

  try {
    const { container } = render(
      <Wrapper>
        <Composer channelId="ch-bench-3" onSubmit={async () => {}} />
      </Wrapper>,
    );

    const editable = container.querySelector<HTMLElement>(
      '[data-slot="composer-input"] [contenteditable="true"]',
    );
    expect(editable).not.toBeNull();

    localStorageWrites = 0;
    const KEYS = 50;
    const t0 = performance.now();
    let text = "";
    for (let i = 0; i < KEYS; i += 1) {
      text += String.fromCharCode(97 + (i % 26));
      act(() => {
        if (editable) {
          editable.textContent = text;
          fireEvent.input(editable);
        }
      });
    }
    const wallMs = performance.now() - t0;

    console.log(
      `[BENCH 3: ${KEYS} keystrokes in Composer] wall=${wallMs.toFixed(1)}ms | avg/key=${(wallMs / KEYS).toFixed(2)}ms | syncLocalStorageWrites=${localStorageWrites}`,
    );
    expect(wallMs).toBeGreaterThan(0);
  } finally {
    Storage.prototype.setItem = origSetItem;
  }
});

test("BENCH 4 — Parent state toggle (e.g. clicking Reply/quoted strip) with unchanged 60 messages", () => {
  const { messages, messageTimes } = buildConversation(30);
  const onReact = () => {};
  const onReplyTo = () => {};
  const onMarkUnread = () => {};
  const onSubmit = async () => {};

  let totalActualDuration = 0;
  let commits = 0;

  const { rerender } = render(
    <Wrapper>
      <Profiler
        id="parent-toggle"
        onRender={(_id, _phase, actualDuration) => {
          totalActualDuration += actualDuration;
          commits += 1;
        }}
      >
        <ConversationView
          channelId="ch-bench-4"
          threadId="th-bench-4"
          messages={messages}
          messageTimes={messageTimes}
          quoted={undefined}
          onSubmit={onSubmit}
          onReact={onReact}
          onReplyTo={onReplyTo}
          onMarkUnread={onMarkUnread}
        />
      </Profiler>
    </Wrapper>,
  );

  totalActualDuration = 0;
  commits = 0;

  const TOGGLES = 25;
  const t0 = performance.now();
  for (let i = 0; i < TOGGLES; i += 1) {
    act(() => {
      rerender(
        <Wrapper>
          <Profiler
            id="parent-toggle"
            onRender={(_id, _phase, actualDuration) => {
              totalActualDuration += actualDuration;
              commits += 1;
            }}
          >
            <ConversationView
              channelId="ch-bench-4"
              threadId="th-bench-4"
              messages={messages}
              messageTimes={messageTimes}
              quoted={
                i % 2 === 0 ? <div>Replying to message #{i}</div> : undefined
              }
              onSubmit={onSubmit}
              onReact={onReact}
              onReplyTo={onReplyTo}
              onMarkUnread={onMarkUnread}
            />
          </Profiler>
        </Wrapper>,
      );
    });
  }
  const wallMs = performance.now() - t0;

  console.log(
    `[BENCH 4: ${TOGGLES} parent Reply toggles on 60 msgs] wall=${wallMs.toFixed(1)}ms | avg/toggle=${(wallMs / TOGGLES).toFixed(2)}ms | reactActual=${totalActualDuration.toFixed(1)}ms | commits=${commits}`,
  );
  expect(commits).toBeGreaterThanOrEqual(TOGGLES);
});

test("BENCH 5 — Transcript message pipeline (120 messages × 50 iterations)", () => {
  const { messages } = buildConversation(60);

  const ITERS = 50;
  const t0 = performance.now();
  let lastLen = 0;
  for (let i = 0; i < ITERS; i += 1) {
    const items = dropCarriedItems(toVisibleChatItems(messages));
    lastLen = items.length;
  }
  const wallMs = performance.now() - t0;

  console.log(
    `[BENCH 5: Transcript pipeline 120 msgs × ${ITERS}] wall=${wallMs.toFixed(1)}ms | avg/pass=${(wallMs / ITERS).toFixed(3)}ms | items=${lastLen}`,
  );
  expect(lastLen).toBeGreaterThan(100);
});
