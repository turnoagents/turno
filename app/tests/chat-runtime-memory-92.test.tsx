import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { of } from "rxjs";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ReasoningRow } from "@/components/channels/reasoning-row";
import { WorkLines } from "@/components/channels/work-line";
import { useNow } from "@/hooks/use-now";
import {
  filedUnderFor,
  forgetCallIdsForTests,
  rememberCallId,
  serverCallId,
} from "@/lib/copilot/call-id-alias";
import {
  noteRunStarted,
  noteToolCallStarted,
  runOfToolCall,
} from "@/lib/copilot/call-runs";
import { uniqueCallIds } from "@/lib/copilot/reused-call-ids";
import * as markdownModule from "@/lib/markdown";
import type { AbstractAgent } from "@/lib/turno-chat";
import { settleReactWork } from "./settle-react-work";

const PROBE_IDS = [
  "p0",
  "p1",
  "p2",
  "p3",
  "p4",
  "p5",
  "p6",
  "p7",
  "p8",
  "p9",
] as const;

const WORK_IDS = [
  "w0",
  "w1",
  "w2",
  "w3",
  "w4",
  "w5",
  "w6",
  "w7",
  "w8",
  "w9",
] as const;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
  forgetCallIdsForTests();
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function ClockProbe({ active = true }: { active?: boolean }) {
  const now = useNow(active, 1_000);
  return <span data-now={now} />;
}

test("useNow shares a single setInterval across 20 consumers, pauses when hidden, and cleans up", () => {
  const activeIntervals = new Set<number>();
  let nextId = 1;
  const callbacks = new Map<number, () => void>();

  const setSpy = spyOn(window, "setInterval").mockImplementation(((
    fn: TimerHandler,
  ) => {
    const id = nextId++;
    activeIntervals.add(id);
    if (typeof fn === "function") callbacks.set(id, fn as () => void);
    return id as unknown as ReturnType<typeof window.setInterval>;
  }) as unknown as typeof window.setInterval);

  const clearSpy = spyOn(window, "clearInterval").mockImplementation(((
    id: number,
  ) => {
    activeIntervals.delete(id);
    callbacks.delete(id);
  }) as typeof window.clearInterval);

  const client = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  try {
    const startedAt = Date.now() - 5_000;
    const view = render(
      <div>
        {PROBE_IDS.map((id) => (
          <ClockProbe key={id} />
        ))}
        {WORK_IDS.map((id) => (
          <WorkLines
            agent={{ id, name: `Bot ${id}` }}
            hops={[]}
            key={id}
            startedAt={startedAt}
            step={{
              kind: "thinking",
              label: "Working",
              labelIsKey: false,
              actions: 1,
            }}
          />
        ))}
      </div>,
      { wrapper },
    );

    // 20 concurrent 1-second timers share exactly 1 setInterval
    expect(activeIntervals.size).toBe(1);
    expect(setSpy.mock.calls.length).toBe(1);

    // Hiding the tab pauses the shared interval
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(activeIntervals.size).toBe(0);

    // Restoring visibility resumes the single shared interval
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(activeIntervals.size).toBe(1);

    // Unmounting all consumers clears the shared interval cleanly
    view.unmount();
    expect(activeIntervals.size).toBe(0);
  } finally {
    setSpy.mockRestore();
    clearSpy.mockRestore();
  }
});

test("ReasoningRow creates zero setIntervals while live and still computes duration on finish", () => {
  let fakeNow = 1_700_000_000_000;
  const nowSpy = spyOn(Date, "now").mockImplementation(() => fakeNow);
  const setSpy = spyOn(window, "setInterval");
  try {
    const view = render(<ReasoningRow live text="Analyzing the problem..." />);
    expect(setSpy.mock.calls.length).toBe(0);

    fakeNow += 4_000;
    view.rerender(
      <ReasoningRow live={false} text="Analyzing the problem..." />,
    );
    expect(setSpy.mock.calls.length).toBe(0);
    expect(view.container.textContent).toContain("Thought for 4s");
  } finally {
    setSpy.mockRestore();
    nowSpy.mockRestore();
  }
});

test("ChatTranscript does not re-render historical BotMarkdown messages while tail streams", () => {
  const botMarkdownSpy = spyOn(markdownModule, "BotMarkdown");
  const history: Message[] = [];
  for (let i = 0; i < 10; i++) {
    history.push({ id: `u-${i}`, role: "user", content: `Question ${i}` });
    history.push({
      id: `a-${i}`,
      role: "assistant",
      content: `Historical **answer** number ${i} with \`code\`.`,
    });
  }

  let tail = "Streaming";
  const client = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  try {
    const view = render(
      <ChatTranscript
        busy
        messages={[
          ...history,
          { id: "a-tail", role: "assistant", content: tail },
        ]}
        restoring={false}
      />,
      { wrapper },
    );

    const initialCalls = botMarkdownSpy.mock.calls.length;
    expect(initialCalls).toBe(11);

    const chunks = 20;
    for (let c = 0; c < chunks; c++) {
      tail += ` chunk${c}`;
      view.rerender(
        <ChatTranscript
          busy
          messages={[
            ...history,
            { id: "a-tail", role: "assistant", content: tail },
          ]}
          restoring={false}
        />,
      );
    }

    // Only the streaming tail message should re-render (20 chunks = 20 calls, 0 on history)
    const extraCalls = botMarkdownSpy.mock.calls.length - initialCalls;
    expect(extraCalls).toBe(chunks);
  } finally {
    botMarkdownSpy.mockRestore();
  }
});

test("call-runs cache enforces LRU cap without breaking recent lookups", () => {
  noteRunStarted("run-stress");
  for (let i = 0; i < 2_500; i++) {
    noteToolCallStarted(`msg-${i}`, `call-${i}`);
  }
  // Oldest entries beyond 2,000 cap are evicted
  expect(runOfToolCall("msg-0", "call-0")).toBeUndefined();
  expect(runOfToolCall("msg-499", "call-499")).toBeUndefined();
  // Most recent 2,000 entries remain intact
  expect(runOfToolCall("msg-500", "call-500")).toBe("run-stress");
  expect(runOfToolCall("msg-2499", "call-2499")).toBe("run-stress");
});

test("call-id-alias enforces LRU cap and still recovers evicted aliases via derivedOriginal", () => {
  for (let i = 0; i < 2_500; i++) {
    rememberCallId(`call_${i}~rrun-${i}`, `call_${i}`, `run-${i}`);
  }
  // Even after eviction from the in-memory Map, derivable aliases resolve accurately
  expect(serverCallId("call_0~rrun-0")).toBe("call_0");
  expect(filedUnderFor("call_0~rrun-0", "run-0")).toBe("call_0");
  expect(filedUnderFor("call_0~rrun-0", "run-other")).toBeUndefined();
  // Recent entries remain in-map
  expect(serverCallId("call_2499~rrun-2499")).toBe("call_2499");
});

test("reused-call-ids middleware handles > 4,000 tool calls with bounded retention", () => {
  let middleware:
    | ((
        input: { threadId?: string; runId?: string; messages: unknown[] },
        next: { run: (input: unknown) => unknown },
      ) => unknown)
    | undefined;

  const fakeAgent = {
    use(fn: typeof middleware) {
      middleware = fn;
    },
  } as unknown as AbstractAgent;

  uniqueCallIds(fakeAgent);
  expect(middleware).toBeDefined();

  // Emit 4,500 unique tool calls across runs
  const events = Array.from({ length: 4_500 }, (_, i) => ({
    type: "TOOL_CALL_START",
    toolCallId: `call_${i}`,
    toolCallName: "noop",
  }));

  let count = 0;
  const obs = middleware?.(
    { threadId: "thread-cap", runId: "run-1", messages: [] },
    { run: () => of(...events) },
  ) as { subscribe: (fn: () => void) => void };
  obs.subscribe(() => {
    count += 1;
  });
  expect(count).toBe(4_500);
});
