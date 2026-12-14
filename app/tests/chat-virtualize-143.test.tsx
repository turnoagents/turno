import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { Profiler, useState } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ConversationView } from "@/components/channels/conversation-view";
import { VIRTUALIZE_THRESHOLD } from "@/components/channels/use-transcript-virtualizer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { settleReactWork } from "./settle-react-work";

/**
 * Tests for #840: virtualizing long transcripts while keeping short conversations unvirtualized,
 * preserving `?message=` focus jumps, streaming assistant + reasoning chunks at the tail without
 * unmounting, and isolating `ChatTranscript` from composer/lateral state changes.
 */

let restoreViewportGeometry: (() => void) | null = null;

function installViewportHeight(height: number): () => void {
  const origClientHeight = Object.getOwnPropertyDescriptor(
    window.HTMLElement.prototype,
    "clientHeight",
  );
  const origOffsetHeight = Object.getOwnPropertyDescriptor(
    window.HTMLElement.prototype,
    "offsetHeight",
  );
  const origGetRect = window.HTMLElement.prototype.getBoundingClientRect;

  Object.defineProperty(window.HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.getAttribute?.("data-slot") === "message-scroller-viewport") {
        return height;
      }
      return origClientHeight?.get ? origClientHeight.get.call(this) : 0;
    },
  });
  Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      const slot = this.getAttribute?.("data-slot");
      if (slot === "message-scroller-viewport") return height;
      if (slot === "message-scroller-item") return 96;
      return origOffsetHeight?.get ? origOffsetHeight.get.call(this) : 0;
    },
  });
  window.HTMLElement.prototype.getBoundingClientRect = function patchedRect(
    this: HTMLElement,
  ) {
    const slot = this.getAttribute?.("data-slot");
    if (slot === "message-scroller-viewport") {
      return new window.DOMRect(0, 0, 900, height);
    }
    if (slot === "message-scroller-item") {
      return new window.DOMRect(0, 0, 720, 96);
    }
    return origGetRect.call(this);
  };

  return () => {
    if (origClientHeight) {
      Object.defineProperty(
        window.HTMLElement.prototype,
        "clientHeight",
        origClientHeight,
      );
    }
    if (origOffsetHeight) {
      Object.defineProperty(
        window.HTMLElement.prototype,
        "offsetHeight",
        origOffsetHeight,
      );
    }
    window.HTMLElement.prototype.getBoundingClientRect = origGetRect;
  };
}

function buildMessages(count: number, prefix = "m"): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push({
      id: `${prefix}-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `${prefix} message number ${i}`,
    });
  }
  return out;
}

const origFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({}), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
});

afterEach(() => {
  restoreViewportGeometry?.();
  restoreViewportGeometry = null;
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = origFetch;
  GlobalRegistrator.unregister();
});

test("virtualizes a 520-message conversation in an 800px viewport and keeps the tail mounted", () => {
  restoreViewportGeometry = installViewportHeight(800);
  const messages = buildMessages(520, "long");
  const client = new QueryClient();
  const { container } = render(
    <QueryClientProvider client={client}>
      <ChatTranscript messages={messages} restoring={false} />
    </QueryClientProvider>,
  );

  const items = container.querySelectorAll(
    '[data-slot="message-scroller-item"]',
  );
  expect(items.length).toBeGreaterThan(0);
  expect(items.length).toBeLessThan(60);
  expect(container.textContent).toContain("long message number 519");
});

test("keeps a short conversation below VIRTUALIZE_THRESHOLD unvirtualized", () => {
  restoreViewportGeometry = installViewportHeight(800);
  const count = Math.min(20, VIRTUALIZE_THRESHOLD - 1);
  const messages = buildMessages(count, "short");
  const client = new QueryClient();
  const { container } = render(
    <QueryClientProvider client={client}>
      <ChatTranscript messages={messages} restoring={false} />
    </QueryClientProvider>,
  );

  const items = container.querySelectorAll(
    '[data-slot="message-scroller-item"]',
  );
  expect(items.length).toBe(count);
  expect(container.textContent).toContain("short message number 0");
  expect(container.textContent).toContain(`short message number ${count - 1}`);
});

test("focusMessageId (?message=) mounts and highlights a distant message in a virtualized transcript", async () => {
  restoreViewportGeometry = installViewportHeight(800);
  const messages = buildMessages(520, "jump");
  const targetId = "jump-42";
  const client = new QueryClient();

  const { container } = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        focusMessageId={targetId}
        messages={messages}
        restoring={false}
      />
    </QueryClientProvider>,
  );

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });

  const targetRow = container.querySelector<HTMLElement>(
    `[data-message-id="${targetId}"]`,
  );
  expect(targetRow).not.toBeNull();
  const highlightTarget =
    targetRow?.querySelector<HTMLElement>('[data-slot="bubble-content"]') ??
    targetRow;
  expect(highlightTarget?.classList.contains("ring-2")).toBe(true);
});

test("streams live assistant and reasoning chunks at the tail without unmounting", async () => {
  restoreViewportGeometry = installViewportHeight(800);
  const base = buildMessages(500, "stream");
  const reasoningId = "stream-r-live";
  const assistantId = "stream-a-live";
  const client = new QueryClient();

  const renderWith = (reasoning: string, reply: string, busy = true) => (
    <QueryClientProvider client={client}>
      <ChatTranscript
        busy={busy}
        messages={[
          ...base,
          { id: reasoningId, role: "reasoning", content: reasoning } as Message,
          { id: assistantId, role: "assistant", content: reply },
        ]}
        restoring={false}
      />
    </QueryClientProvider>
  );

  const view = render(renderWith("Thinking step 1", "Initial answer", true));
  const initialRow = view.container.querySelector(
    `[data-message-id="${assistantId}"]`,
  );
  expect(initialRow).not.toBeNull();
  expect(view.container.textContent).toContain("Initial answer");

  view.rerender(
    renderWith(
      "Thinking step 1 and step 2",
      "Initial answer plus more tokens",
      true,
    ),
  );
  await act(async () => {
    for (let frame = 0; frame < 25; frame += 1) {
      await new Promise((resolve) =>
        window.requestAnimationFrame(() => resolve(undefined)),
      );
    }
  });
  const updatedRow = view.container.querySelector(
    `[data-message-id="${assistantId}"]`,
  );
  expect(updatedRow).toBe(initialRow);
  expect(view.container.textContent).toContain("Initial answer plus more");

  view.rerender(
    renderWith(
      "Thinking step 1 and step 2",
      "Initial answer plus more tokens",
      false,
    ),
  );
  await act(async () => {
    for (let frame = 0; frame < 25; frame += 1) {
      await new Promise((resolve) =>
        window.requestAnimationFrame(() => resolve(undefined)),
      );
    }
  });
  const finalRow = view.container.querySelector(
    `[data-message-id="${assistantId}"]`,
  );
  expect(finalRow).toBe(initialRow);
  expect(view.container.textContent).toContain(
    "Initial answer plus more tokens",
  );
});

test("isolates ChatTranscript from composer typing and lateral state updates", () => {
  restoreViewportGeometry = installViewportHeight(800);
  const messages = buildMessages(120, "iso");
  const client = new QueryClient();

  function Harness() {
    const [lateralCounter, setLateralCounter] = useState(0);
    return (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <button
            data-testid="bump-lateral"
            onClick={() => setLateralCounter((c) => c + 1)}
            type="button"
          >
            {lateralCounter}
          </button>
          <ConversationView
            agents={[{ id: "a1", name: "Atlas", avatarSeed: "atlas" }]}
            busy={false}
            channelId="ch-iso"
            isWorking={false}
            messages={messages}
            notice={<span>notice-{lateralCounter}</span>}
            onSubmit={async () => {}}
            pending={false}
            threadId="th-iso"
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
  }

  // Also verify direct memoized ChatTranscript isolation with React Profiler
  let directCommits = 0;
  function DirectHarness() {
    const [composerDraft, setComposerDraft] = useState("");
    return (
      <QueryClientProvider client={client}>
        <input
          data-testid="draft-box"
          onChange={(e) => setComposerDraft(e.target.value)}
          value={composerDraft}
        />
        <Profiler
          id="chat-transcript"
          onRender={() => {
            directCommits += 1;
          }}
        >
          <ChatTranscript messages={messages} restoring={false} />
        </Profiler>
      </QueryClientProvider>
    );
  }

  const direct = render(<DirectHarness />);
  const initialDirect = directCommits;
  expect(initialDirect).toBeGreaterThan(0);

  const input = direct.container.querySelector<HTMLInputElement>(
    '[data-testid="draft-box"]',
  );
  if (!input) throw new Error("draft input missing");
  act(() => {
    input.value = "a";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    input.value = "ab";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  expect(directCommits).toBe(initialDirect);
  direct.unmount();

  const view = render(<Harness />);
  const editable = view.container.querySelector<HTMLElement>(
    '[data-slot="composer-input"] [contenteditable="true"]',
  );
  expect(editable).not.toBeNull();
  const mountedBefore = view.container.querySelectorAll(
    '[data-slot="message-scroller-item"]',
  ).length;
  act(() => {
    if (editable) {
      editable.textContent = "typing in composer";
      editable.dispatchEvent(new window.Event("input", { bubbles: true }));
    }
  });
  const bump = view.container.querySelector<HTMLButtonElement>(
    '[data-testid="bump-lateral"]',
  );
  act(() => {
    bump?.click();
  });
  const mountedAfter = view.container.querySelectorAll(
    '[data-slot="message-scroller-item"]',
  ).length;
  expect(mountedAfter).toBe(mountedBefore);
});
