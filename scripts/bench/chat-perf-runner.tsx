/**
 * Production-mode chat performance benchmark runner (invoked by `scripts/bench/chat-perf.ts`).
 *
 * Measures pure app time (model time = 0 ms) on a 520-message conversation containing user
 * messages, assistant markdown replies, tool calls/results (WorkBlocks), and file attachments:
 *   1. Conversation switch (click -> DOM commit + next animation frame)
 *   2. Keypress in Composer -> character visible in DOM + next animation frame
 *   3. Send -> user bubble visible in transcript + next animation frame
 *   4. First response text arrival -> visible in transcript + next animation frame
 *   5. Streaming response (40 chunks) -> React Profiler render counts & tasks > 50 ms
 */

import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Profiler, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type {
  ComposerAgentOption,
  ComposerDraft,
} from "../../app/src/components/channels/composer";
import { ConversationView } from "../../app/src/components/channels/conversation-view";
import { TooltipProvider } from "../../app/src/components/ui/tooltip";

// Verify we are running under a genuine production build.
if (process.env.NODE_ENV !== "production") {
  throw new Error(
    `chat-perf-runner must run with NODE_ENV="production" (got ${JSON.stringify(process.env.NODE_ENV)})`,
  );
}

const origFetch = globalThis.fetch;
GlobalRegistrator.register({ url: "http://localhost:3010" });

globalThis.fetch = (async () =>
  new Response(JSON.stringify({ agents: {} }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as unknown as typeof fetch;

if (typeof window.ResizeObserver === "undefined") {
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

// Happy-DOM animation cancel safety (same as app/tests/preload.ts).
{
  const anim = (
    globalThis as unknown as {
      Animation?: { prototype?: { cancel?: () => void } };
    }
  ).Animation;
  const origCancel = anim?.prototype?.cancel;
  if (anim?.prototype && origCancel) {
    anim.prototype.cancel = function patched(
      this: unknown & { finished?: Promise<unknown> },
    ) {
      const finished = this.finished;
      origCancel.call(this);
      finished?.catch(() => {});
    };
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

interface BuiltConversation {
  id: string;
  threadId: string;
  messages: Message[];
  messageTimes: Record<string, string>;
  lastMarker: string;
}

/**
 * Builds a realistic 520-message conversation (130 turns × 4 messages per turn on average):
 * user message (some with file attachments) -> assistant tool call -> tool result -> assistant
 * markdown reply (some with delivered files and code blocks), spanning multiple days.
 */
function buildLongConversation(prefix: string): BuiltConversation {
  const messages: Message[] = [];
  const messageTimes: Record<string, string> = {};
  const baseMs = Date.parse("2026-12-08T09:00:00.000Z");
  const TURNS = 130; // 130 * 4 = 520 messages

  for (let i = 0; i < TURNS; i += 1) {
    const turnMs = baseMs + i * 25 * 60_000;
    const userId = `${prefix}-u-${i}`;
    const callMsgId = `${prefix}-tc-${i}`;
    const toolCallId = `${prefix}-call-${i}`;
    const toolResultId = `${prefix}-tr-${i}`;
    const assistantId = `${prefix}-a-${i}`;

    const hasFile = i % 5 === 0;
    messages.push({
      id: userId,
      role: "user",
      content: hasFile
        ? ([
            {
              type: "text",
              text: `Turn ${i + 1}: analyze the attached Q4 report and verify the rollout metrics for ${prefix}.`,
            },
            {
              type: "document",
              source: {
                type: "url",
                value: `/api/attachments/${prefix}-att-${i}`,
              },
              metadata: {
                attachmentId: `${prefix}-att-${i}`,
                filename: `report-${prefix}-${i + 1}.pdf`,
              },
            },
          ] as unknown as Message["content"])
        : `Turn ${i + 1}: check the deployment status for service-${i % 7} in ${prefix} and summarize any anomalies.`,
    });
    messageTimes[userId] = new Date(turnMs).toISOString();

    messages.push({
      id: callMsgId,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: toolCallId,
          type: "function",
          function: {
            name: i % 3 === 0 ? "read_file" : "search_files",
            arguments: JSON.stringify({
              path: `reports/${prefix}/service-${i % 7}.json`,
              query: `milestone-${i + 1}`,
            }),
          },
        },
      ],
    });
    messageTimes[callMsgId] = new Date(turnMs + 1_000).toISOString();

    messages.push({
      id: toolResultId,
      role: "tool",
      toolCallId,
      content: JSON.stringify({
        ok: true,
        service: `service-${i % 7}`,
        p95Ms: 120 + (i % 40),
        errors: i % 9 === 0 ? 1 : 0,
      }),
    });
    messageTimes[toolResultId] = new Date(turnMs + 2_000).toISOString();

    const replyText =
      i % 4 === 0
        ? `Summary for **${prefix} turn #${i + 1}**:\n\n- Latency p95: \`${120 + (i % 40)}ms\`\n- Status: healthy\n\n\`\`\`json\n{"service": "service-${i % 7}", "ok": true}\n\`\`\``
        : `Completed check **#${i + 1}** for \`service-${i % 7}\` in ${prefix}. All metrics are within budget and no regressions were detected.`;

    const hasDeliveredFile = i % 10 === 9;
    messages.push({
      id: assistantId,
      role: "assistant",
      content: hasDeliveredFile
        ? ([
            { type: "text", text: replyText },
            {
              type: "file",
              fileId: `${prefix}-file-${i}`,
              name: `summary-${prefix}-${i + 1}.csv`,
              size: 14_820,
              kind: "document",
            },
          ] as unknown as Message["content"])
        : replyText,
    });
    messageTimes[assistantId] = new Date(turnMs + 5_000).toISOString();
  }

  return {
    id: `ch-${prefix}`,
    threadId: `th-${prefix}`,
    messages,
    messageTimes,
    lastMarker: `Completed check`,
  };
}

interface BenchState {
  active: BuiltConversation;
  messages: Message[];
  messageTimes: Record<string, string>;
  busy: boolean;
  isWorking: boolean;
  pending: boolean;
}

interface BenchController {
  setState: (updater: (prev: BenchState) => BenchState) => void;
  getState: () => BenchState;
}

const BENCH_AGENTS: ComposerAgentOption[] = [
  { id: "agent-1", name: "Atlas" },
  { id: "agent-2", name: "Neon" },
];

function BenchApp({
  initial,
  controllerRef,
  onConversationRender,
  onSubmitDraft,
}: {
  initial: BenchState;
  controllerRef: { current: BenchController | null };
  onConversationRender: (actualDuration: number) => void;
  onSubmitDraft: (draft: ComposerDraft) => Promise<void>;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
      }),
  );
  const [state, setState] = useState<BenchState>(initial);
  const stateRef = useRef(state);
  stateRef.current = state;

  controllerRef.current = {
    setState: (updater) => {
      flushSync(() => {
        setState(updater);
      });
    },
    getState: () => stateRef.current,
  };

  return (
    <QueryClientProvider client={client}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              height: "900px",
              width: "1200px",
            }}
          >
            <Profiler
              id="conversation-view"
              onRender={(_id, _phase, actualDuration) => {
                onConversationRender(actualDuration);
              }}
            >
              <ConversationView
                key={state.active.id}
                channelId={state.active.id}
                threadId={state.active.threadId}
                messages={state.messages}
                messageTimes={state.messageTimes}
                agents={BENCH_AGENTS}
                busy={state.busy}
                isWorking={state.isWorking}
                pending={state.pending}
                queueWhileBusy
                onSubmit={onSubmitDraft}
                onReact={() => {}}
                onReplyTo={() => {}}
                onMarkUnread={() => {}}
              />
            </Profiler>
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

interface RepResult {
  switchMs: number;
  mountedTranscriptItems: number;
  mountedDomNodes: number;
  scrollPassMs: number;
  keypressMs: number;
  sendMs: number;
  firstTokenMs: number;
  streamTotalMs: number;
  streamMaxTaskMs: number;
  streamRenders: number;
  streamLongTasks50ms: number;
}

/**
 * Happy-DOM reports 0 for layout geometry (`clientHeight`, `getBoundingClientRect`), which keeps
 * unit tests deterministic but prevents a viewport-driven virtualizer from knowing the screen
 * size. Give the scroller viewport a realistic 900 px height for the production benchmark.
 */
function installBenchViewportGeometry(): () => void {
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
        return 900;
      }
      return origClientHeight?.get ? origClientHeight.get.call(this) : 0;
    },
  });
  Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      const slot = this.getAttribute?.("data-slot");
      if (slot === "message-scroller-viewport") return 900;
      if (slot === "message-scroller-item") return 96;
      return origOffsetHeight?.get ? origOffsetHeight.get.call(this) : 0;
    },
  });
  window.HTMLElement.prototype.getBoundingClientRect = function patchedRect(
    this: HTMLElement,
  ) {
    const slot = this.getAttribute?.("data-slot");
    if (slot === "message-scroller-viewport") {
      return new window.DOMRect(0, 0, 1200, 900);
    }
    if (slot === "message-scroller-item") {
      return new window.DOMRect(0, 0, 760, 96);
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

async function runBenchmark() {
  const convA = buildLongConversation("alpha");
  const convB = buildLongConversation("beta");
  const REPS = 10;
  const STREAM_CHUNKS = 40;

  const restoreGeometry = installBenchViewportGeometry();
  const container = document.createElement("div");
  document.body.appendChild(container);

  const controllerRef: { current: BenchController | null } = { current: null };
  let activeRenderCount = 0;

  let pendingSubmitResolver: ((draft: ComposerDraft) => void) | null = null;
  const onSubmitDraft = async (draft: ComposerDraft) => {
    pendingSubmitResolver?.(draft);
  };

  const root = createRoot(container);
  flushSync(() => {
    root.render(
      <BenchApp
        initial={{
          active: convA,
          messages: [...convA.messages],
          messageTimes: { ...convA.messageTimes },
          busy: false,
          isWorking: false,
          pending: false,
        }}
        controllerRef={controllerRef}
        onConversationRender={() => {
          activeRenderCount += 1;
        }}
        onSubmitDraft={onSubmitDraft}
      />,
    );
  });
  await nextFrame();

  const results: RepResult[] = [];
  // 1 warmup + 10 measured repetitions
  for (let rep = -1; rep < REPS; rep += 1) {
    const targetConv = rep % 2 === 0 ? convB : convA;
    const ctrl = controllerRef.current;
    if (!ctrl) throw new Error("Controller not mounted");

    // 1. Conversation switch (click -> DOM commit + rAF paint)
    const switchStart = performance.now();
    ctrl.setState(() => ({
      active: targetConv,
      messages: [...targetConv.messages],
      messageTimes: { ...targetConv.messageTimes },
      busy: false,
      isWorking: false,
      pending: false,
    }));
    await nextFrame();
    const switchMs = performance.now() - switchStart;

    // 1b. Mounted DOM footprint & scroll pass on the 520-message transcript
    const viewport = container.querySelector<HTMLElement>(
      '[data-slot="message-scroller-viewport"]',
    );
    const mountedTranscriptItems = container.querySelectorAll(
      '[data-slot="message-scroller-item"]',
    ).length;
    const mountedDomNodes = viewport
      ? viewport.querySelectorAll("*").length
      : 0;
    const scrollStart = performance.now();
    if (viewport) {
      const maxScroll = Math.max(0, viewport.scrollHeight - 900);
      const stops = [
        Math.round(maxScroll * 0.75),
        Math.round(maxScroll * 0.5),
        Math.round(maxScroll * 0.25),
        0,
        maxScroll,
      ];
      for (const offset of stops) {
        flushSync(() => {
          viewport.scrollTop = offset;
          viewport.dispatchEvent(new window.Event("scroll"));
        });
        await nextFrame();
      }
    }
    const scrollPassMs = performance.now() - scrollStart;

    // 2. Keypress in Composer -> character appears in DOM + rAF paint
    const editable = container.querySelector<HTMLElement>(
      '[data-slot="composer-input"] [contenteditable="true"]',
    );
    if (!editable) throw new Error("Composer editable not found");
    const typedText = `Bench message rep ${rep + 1} `;
    const keyChar = String.fromCharCode(97 + ((rep + 10) % 26));
    // Pre-populate prefix, then time a single keystroke
    flushSync(() => {
      editable.textContent = typedText;
      editable.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await nextFrame();

    const keyStart = performance.now();
    flushSync(() => {
      editable.textContent = typedText + keyChar;
      editable.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await nextFrame();
    const keypressMs = performance.now() - keyStart;
    if (!editable.textContent?.endsWith(keyChar)) {
      throw new Error("Keypress character did not appear in composer");
    }

    // 3. Send -> user bubble appears in transcript + rAF paint
    const userMsgId = `bench-user-${rep}-${Date.now()}`;
    const userMarker = `BENCH_SEND_${rep}_${keyChar}`;
    flushSync(() => {
      editable.textContent = userMarker;
      editable.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await nextFrame();

    const sendButton = container.querySelector<HTMLButtonElement>(
      '[data-slot="composer-send"], button[type="submit"]',
    );
    if (!sendButton) throw new Error("Send button not found");

    const sendStart = performance.now();
    pendingSubmitResolver = (draft) => {
      ctrl.setState((prev) => ({
        ...prev,
        busy: true,
        isWorking: true,
        pending: true,
        messages: [
          ...prev.messages,
          { id: userMsgId, role: "user", content: draft.text },
        ],
        messageTimes: {
          ...prev.messageTimes,
          [userMsgId]: new Date().toISOString(),
        },
      }));
    };
    flushSync(() => {
      sendButton.click();
    });
    await nextFrame();
    const sendMs = performance.now() - sendStart;
    pendingSubmitResolver = null;
    if (!container.textContent?.includes(userMarker)) {
      throw new Error("Sent user bubble did not appear in transcript");
    }

    // 4. First response text arrival (0 ms model delay) -> painted in transcript + rAF
    const assistantMsgId = `bench-assistant-${rep}-${Date.now()}`;
    const firstChunkText = `FIRST_CHUNK_${rep}: Starting analysis of your request.`;
    const firstTokenStart = performance.now();
    ctrl.setState((prev) => ({
      ...prev,
      messages: [
        ...prev.messages,
        { id: assistantMsgId, role: "assistant", content: firstChunkText },
      ],
      messageTimes: {
        ...prev.messageTimes,
        [assistantMsgId]: new Date().toISOString(),
      },
    }));
    let painted = false;
    for (let f = 0; f < 10; f += 1) {
      await nextFrame();
      if (container.textContent?.includes(`FIRST_CHUNK_${rep}`)) {
        painted = true;
        break;
      }
    }
    const firstTokenMs = performance.now() - firstTokenStart;
    if (!painted) {
      throw new Error("First response chunk did not paint in transcript");
    }

    // 5. Streaming response (40 chunks, 0 ms model delay) -> renders & long tasks > 50 ms
    activeRenderCount = 0;
    let streamLongTasks50ms = 0;
    let streamMaxTaskMs = 0;
    let currentText = firstChunkText;
    const streamStart = performance.now();

    for (let c = 1; c <= STREAM_CHUNKS; c += 1) {
      currentText += ` Step ${c} verified with latency \`${90 + c}ms\`.`;
      const chunkStart = performance.now();
      ctrl.setState((prev) => {
        const next = prev.messages.slice(0, -1);
        next.push({
          id: assistantMsgId,
          role: "assistant",
          content: currentText,
        });
        return { ...prev, messages: next };
      });
      const chunkDur = performance.now() - chunkStart;
      if (chunkDur > streamMaxTaskMs) streamMaxTaskMs = chunkDur;
      if (chunkDur > 50) streamLongTasks50ms += 1;
    }
    // End turn
    const finishStart = performance.now();
    ctrl.setState((prev) => ({
      ...prev,
      busy: false,
      isWorking: false,
      pending: false,
    }));
    await nextFrame();
    const finishDur = performance.now() - finishStart;
    if (finishDur > streamMaxTaskMs) streamMaxTaskMs = finishDur;
    if (finishDur > 50) streamLongTasks50ms += 1;

    const streamTotalMs = performance.now() - streamStart;
    const streamRenders = activeRenderCount;

    if (rep >= 0) {
      results.push({
        switchMs,
        mountedTranscriptItems,
        mountedDomNodes,
        scrollPassMs,
        keypressMs,
        sendMs,
        firstTokenMs,
        streamTotalMs,
        streamMaxTaskMs,
        streamRenders,
        streamLongTasks50ms,
      });
    }
  }

  flushSync(() => {
    root.unmount();
  });
  container.remove();
  restoreGeometry();
  // Let any pending React scheduler/timer callbacks drain before removing DOM globals.
  await new Promise((resolve) => setTimeout(resolve, 25));
  globalThis.fetch = origFetch;
  GlobalRegistrator.unregister();

  const summary = {
    nodeEnv: process.env.NODE_ENV,
    messageCount: convA.messages.length,
    repetitions: REPS,
    streamChunks: STREAM_CHUNKS,
    modelTimeMs: 0,
    metrics: {
      switch_ms: {
        median: Number(median(results.map((r) => r.switchMs)).toFixed(2)),
        p95: Number(
          percentile(
            results.map((r) => r.switchMs),
            95,
          ).toFixed(2),
        ),
      },
      mounted_transcript_items: {
        median: Number(
          median(results.map((r) => r.mountedTranscriptItems)).toFixed(1),
        ),
        p95: Number(
          percentile(
            results.map((r) => r.mountedTranscriptItems),
            95,
          ).toFixed(1),
        ),
      },
      mounted_dom_nodes: {
        median: Number(
          median(results.map((r) => r.mountedDomNodes)).toFixed(1),
        ),
        p95: Number(
          percentile(
            results.map((r) => r.mountedDomNodes),
            95,
          ).toFixed(1),
        ),
      },
      scroll_pass_ms: {
        median: Number(median(results.map((r) => r.scrollPassMs)).toFixed(2)),
        p95: Number(
          percentile(
            results.map((r) => r.scrollPassMs),
            95,
          ).toFixed(2),
        ),
      },
      keypress_ms: {
        median: Number(median(results.map((r) => r.keypressMs)).toFixed(2)),
        p95: Number(
          percentile(
            results.map((r) => r.keypressMs),
            95,
          ).toFixed(2),
        ),
      },
      send_ms: {
        median: Number(median(results.map((r) => r.sendMs)).toFixed(2)),
        p95: Number(
          percentile(
            results.map((r) => r.sendMs),
            95,
          ).toFixed(2),
        ),
      },
      first_token_ms: {
        median: Number(median(results.map((r) => r.firstTokenMs)).toFixed(2)),
        p95: Number(
          percentile(
            results.map((r) => r.firstTokenMs),
            95,
          ).toFixed(2),
        ),
      },
      stream_total_ms: {
        median: Number(median(results.map((r) => r.streamTotalMs)).toFixed(2)),
        p95: Number(
          percentile(
            results.map((r) => r.streamTotalMs),
            95,
          ).toFixed(2),
        ),
      },
      stream_max_task_ms: {
        median: Number(
          median(results.map((r) => r.streamMaxTaskMs)).toFixed(2),
        ),
        p95: Number(
          percentile(
            results.map((r) => r.streamMaxTaskMs),
            95,
          ).toFixed(2),
        ),
      },
      stream_renders: {
        median: Number(median(results.map((r) => r.streamRenders)).toFixed(1)),
        p95: Number(
          percentile(
            results.map((r) => r.streamRenders),
            95,
          ).toFixed(1),
        ),
      },
      stream_long_tasks_50ms: {
        median: Number(
          median(results.map((r) => r.streamLongTasks50ms)).toFixed(1),
        ),
        p95: Number(
          percentile(
            results.map((r) => r.streamLongTasks50ms),
            95,
          ).toFixed(1),
        ),
      },
    },
  };

  console.log(JSON.stringify(summary, null, 2));
}

await runBenchmark();
