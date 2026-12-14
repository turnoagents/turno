import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  ReasoningBody,
  ReasoningRow,
} from "@/components/channels/reasoning-row";
import type { WorkGroup } from "@/components/channels/tool-activity";
import { WorkBlock } from "@/components/channels/work-block";
import { WorkLines } from "@/components/channels/work-line";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Mandatory tests for #839 (Thinking UI):
 * 1. Lifted expansion continuity across WorkLine -> WorkBlock -> ReasoningRow (and manual close)
 * 2. 1-click reading of ReasoningLine inside WorkBlock (expanded by default, collapsible)
 * 3. Lightweight Markdown + stable keys + live auto-scroll pause/resume in ReasoningBody
 * 4. Historical duration in ReasoningRow from server timestamps (`startedAt`/`endedAt`)
 * 5. Fast path for `role === "reasoning"` chunks + clean transition to `assistant`
 * 6. Agent face (`ChannelAvatar`) preserved on WorkLine, WorkBlock, and ReasoningRow
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

test("1. lifted expansion continuity preserves user choice across WorkLine -> WorkBlock -> ReasoningRow", () => {
  const client = makeQueryClient();
  const agent = { id: "agent-1", name: "Marta" };
  const userMsg: Message = {
    id: "u-1",
    role: "user",
    content: "Analise o mês",
  };
  const reasoningMsg: Message = {
    id: "r-1",
    role: "reasoning",
    content: "Conferindo vendas e despesas do mês.",
  };
  const toolAssistantMsg: Message = {
    id: "a-tool",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "tc-1",
        type: "function",
        function: {
          name: "host_read_file",
          arguments: JSON.stringify({ relativePath: "vendas.csv" }),
        },
      },
    ],
  };
  const toolResultMsg: Message = {
    id: "tr-1",
    role: "tool",
    toolCallId: "tc-1",
    content: "ok",
  };
  const answerMsg: Message = {
    id: "a-final",
    role: "assistant",
    content: "Fechamento pronto.",
  };

  // Phase 1: live reasoning shown in WorkLine (blocks off / before WorkBlock) -> user clicks to open
  const view = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        agent={null}
        busy
        messages={[userMsg, reasoningMsg]}
        work={{
          agent,
          startedAt: Date.now() - 2_000,
          step: {
            kind: "reasoning",
            label: "Thinking…",
            labelIsKey: true,
            actions: 0,
          },
          hops: [],
        }}
      />
    </QueryClientProvider>,
  );

  const workLineBtn = view.container.querySelector(
    '[data-slot="work-line"] button[aria-expanded]',
  ) as HTMLButtonElement | null;
  expect(workLineBtn).not.toBeNull();
  expect(workLineBtn?.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(workLineBtn as HTMLButtonElement);
  expect(workLineBtn?.getAttribute("aria-expanded")).toBe("true");

  // Phase 2: transitions into WorkBlock (entries[0].id === "r-1") -> stays OPEN without closing
  view.rerender(
    <QueryClientProvider client={client}>
      <ChatTranscript
        agent={agent}
        busy
        messages={[userMsg, reasoningMsg, toolAssistantMsg]}
        work={{
          agent,
          startedAt: Date.now() - 4_000,
          step: {
            kind: "tool",
            label: "Reading vendas.csv",
            labelIsKey: false,
            actions: 1,
          },
          hops: [],
        }}
      />
    </QueryClientProvider>,
  );

  const workBlockBtn = view.container.querySelector(
    '[data-slot="work-block"] > button[aria-expanded]',
  ) as HTMLButtonElement | null;
  expect(workBlockBtn).not.toBeNull();
  expect(workBlockBtn?.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByText("Conferindo vendas e despesas do mês.")).toBeTruthy();

  // Phase 3: turn finishes -> WorkBlock stays open; manual close is respected
  view.rerender(
    <QueryClientProvider client={client}>
      <ChatTranscript
        agent={agent}
        busy={false}
        messages={[
          userMsg,
          reasoningMsg,
          toolAssistantMsg,
          toolResultMsg,
          answerMsg,
        ]}
      />
    </QueryClientProvider>,
  );
  const finishedBlockBtn = view.container.querySelector(
    '[data-slot="work-block"] > button[aria-expanded]',
  ) as HTMLButtonElement | null;
  expect(finishedBlockBtn?.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(finishedBlockBtn as HTMLButtonElement);
  expect(finishedBlockBtn?.getAttribute("aria-expanded")).toBe("false");

  // Phase 4: WorkLine -> ReasoningRow transition (when writing starts / turn ends without WorkBlock)
  const r2: Message = {
    id: "r-2",
    role: "reasoning",
    content: "Pensamento direto sem ferramentas.",
  };
  view.rerender(
    <QueryClientProvider client={client}>
      <ChatTranscript
        agent={null}
        busy
        messages={[userMsg, r2]}
        work={{
          agent,
          startedAt: Date.now() - 1_000,
          step: {
            kind: "reasoning",
            label: "Thinking…",
            labelIsKey: true,
            actions: 0,
          },
          hops: [],
        }}
      />
    </QueryClientProvider>,
  );
  const wl2 = view.container.querySelector(
    '[data-slot="work-line"] button[aria-expanded]',
  ) as HTMLButtonElement | null;
  expect(wl2?.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(wl2 as HTMLButtonElement);
  expect(wl2?.getAttribute("aria-expanded")).toBe("true");

  // Writing starts -> WorkLine unmounts, ReasoningRow mounts visible and STAYS OPEN
  view.rerender(
    <QueryClientProvider client={client}>
      <ChatTranscript
        agent={null}
        busy={false}
        messages={[
          userMsg,
          r2,
          { id: "a-2", role: "assistant", content: "Resposta final." },
        ]}
      />
    </QueryClientProvider>,
  );
  const reasoningBtn = view.container.querySelector(
    '[data-testid="reasoning-card"] > button[aria-expanded]',
  ) as HTMLButtonElement | null;
  expect(reasoningBtn).not.toBeNull();
  expect(reasoningBtn?.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(reasoningBtn as HTMLButtonElement);
  expect(reasoningBtn?.getAttribute("aria-expanded")).toBe("false");
});

test("2. WorkBlock shows ReasoningLine content in 1 click and allows collapsing individually", () => {
  const client = makeQueryClient();
  const group: WorkGroup = {
    kind: "work",
    id: "work:r1",
    startedAt: "2026-12-13T10:00:00.000Z",
    entries: [
      {
        kind: "reasoning",
        id: "r1",
        text: "Analisando **métricas** de conversão.",
        at: "2026-12-13T10:00:00.000Z",
      },
      {
        kind: "tool",
        id: "t1",
        at: "2026-12-13T10:00:03.000Z",
        toolCall: {
          id: "t1",
          type: "function",
          function: {
            name: "host_read_file",
            arguments: JSON.stringify({ relativePath: "metrics.json" }),
          },
        },
        result: "ok",
      },
    ],
  };

  const view = render(
    <QueryClientProvider client={client}>
      <WorkBlock
        active={false}
        agentId="agent-1"
        endedAt="2026-12-13T10:00:05.000Z"
        group={group}
      />
    </QueryClientProvider>,
  );

  // 1 click on WorkBlock header opens the block AND ReasoningLine is already expanded
  const blockHeader = view.container.querySelector(
    '[data-slot="work-block"] > button[aria-expanded]',
  ) as HTMLButtonElement;
  fireEvent.click(blockHeader);

  const reasoningToggle = view.getByRole("button", {
    name: /Thought for 3\s*s/i,
  });
  expect(reasoningToggle.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByText("métricas").tagName).toBe("STRONG");

  // Individual collapse still works
  fireEvent.click(reasoningToggle);
  expect(reasoningToggle.getAttribute("aria-expanded")).toBe("false");
});

test("3. ReasoningBody renders lightweight Markdown safely, avoids duplicate key warnings, and auto-scrolls smoothly", () => {
  const errors: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };

  try {
    const markdown = [
      "Etapa repetida\nConferindo **receita**, *margem* e `calcTotal()` com <script>alert(1)</script>:\n- Item A\n- Item B\n1. Primeiro\n2. Segundo",
      "Etapa repetida\nConferindo **receita**, *margem* e `calcTotal()` com <script>alert(1)</script>:\n- Item A\n- Item B\n1. Primeiro\n2. Segundo",
    ].join("\n\n");

    const view = render(<ReasoningBody live text={markdown} />);
    const container = view.getByTestId("reasoning-steps");

    expect(container.querySelectorAll("strong").length).toBe(2);
    expect(container.querySelectorAll("em").length).toBe(2);
    expect(container.querySelectorAll("code").length).toBe(2);
    expect(container.querySelectorAll("ul li").length).toBe(4);
    expect(container.querySelectorAll("ol li").length).toBe(4);
    // No raw HTML execution/injection
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    // No duplicate key warnings from identical step title/summary
    expect(errors.some((line) => line.includes("same key"))).toBe(false);

    // Auto-scroll behavior while live: pinned -> follows scrollHeight; scrolled up -> pauses
    Object.defineProperty(container, "scrollHeight", {
      configurable: true,
      get: () => 600,
    });
    Object.defineProperty(container, "clientHeight", {
      configurable: true,
      get: () => 200,
    });

    // User scrolls up (far from bottom)
    container.scrollTop = 100;
    fireEvent.scroll(container);
    view.rerender(<ReasoningBody live text={`${markdown}\n\nNovo chunk 1`} />);
    expect(container.scrollTop).toBe(100);

    // User scrolls back near the bottom -> resumes auto-scroll
    container.scrollTop = 390;
    fireEvent.scroll(container);
    view.rerender(<ReasoningBody live text={`${markdown}\n\nNovo chunk 2`} />);
    expect(container.scrollTop).toBe(600);
  } finally {
    console.error = origError;
  }
});

test("4. ReasoningRow computes historical duration from server timestamps in EN and pt-BR", async () => {
  const client = makeQueryClient();
  const startedAt = "2026-12-13T12:00:00.000Z";
  const endedAt = "2026-12-13T12:00:04.000Z";

  const enView = render(
    <QueryClientProvider client={client}>
      <ReasoningRow
        agentId="agent-1"
        endedAt={endedAt}
        live={false}
        startedAt={startedAt}
        text="Passo concluído."
      />
    </QueryClientProvider>,
  );
  expect(enView.getByRole("button").textContent).toContain("Thought for 4s");
  enView.unmount();

  await i18n.changeLanguage("pt-BR");
  const ptView = render(
    <QueryClientProvider client={client}>
      <ReasoningRow
        agentId="agent-1"
        endedAt={endedAt}
        live={false}
        startedAt={startedAt}
        text="Passo concluído."
      />
    </QueryClientProvider>,
  );
  expect(ptView.getByRole("button").textContent).toContain("Pensou por 4s");
});

test("5. ChatTranscript fast path updates streaming role=reasoning tail and transitions cleanly to assistant", async () => {
  const client = makeQueryClient();
  const agent = { id: "agent-1", name: "Marta" };
  const userMsg: Message = { id: "u-1", role: "user", content: "Oi" };
  const chunk1: Message = {
    id: "r-stream",
    role: "reasoning",
    content: "Primeiro trecho",
  };
  const chunk2: Message = {
    id: "r-stream",
    role: "reasoning",
    content: "Primeiro trecho e segundo trecho",
  };

  // Single-agent mode (WorkBlock tail fast path)
  const view = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        agent={agent}
        busy
        messages={[userMsg, chunk1]}
        work={{
          agent,
          startedAt: Date.now(),
          step: {
            kind: "reasoning",
            label: "Thinking…",
            labelIsKey: true,
            actions: 0,
          },
          hops: [],
        }}
      />
    </QueryClientProvider>,
  );

  // Capture existing user bubble DOM node to verify it is NOT unmounted/rebuilt
  const userBubbleBefore = view.getByText("Oi");

  // Open WorkBlock so we can observe streaming reasoning text
  const wbBtn = view.container.querySelector(
    '[data-slot="work-block"] > button[aria-expanded]',
  ) as HTMLButtonElement;
  fireEvent.click(wbBtn);
  expect(view.getByText("Primeiro trecho")).toBeTruthy();

  // Stream second chunk on same reasoning id
  view.rerender(
    <QueryClientProvider client={client}>
      <ChatTranscript
        agent={agent}
        busy
        messages={[userMsg, chunk2]}
        work={{
          agent,
          startedAt: Date.now(),
          step: {
            kind: "reasoning",
            label: "Thinking…",
            labelIsKey: true,
            actions: 0,
          },
          hops: [],
        }}
      />
    </QueryClientProvider>,
  );
  expect(view.getByText("Oi")).toBe(userBubbleBefore);
  expect(view.getByText("Primeiro trecho e segundo trecho")).toBeTruthy();

  // Transition to assistant reply
  view.rerender(
    <QueryClientProvider client={client}>
      <ChatTranscript
        agent={agent}
        busy={false}
        messages={[
          userMsg,
          chunk2,
          { id: "a-1", role: "assistant", content: "Tudo pronto!" },
        ]}
      />
    </QueryClientProvider>,
  );
  expect(view.getByText("Oi")).toBe(userBubbleBefore);
  expect(
    view.container.querySelector('[data-message-id="a-1"]'),
  ).not.toBeNull();
  await waitFor(() => {
    expect(view.getByText("Tudo pronto!")).toBeTruthy();
  });
});

test("6. ChannelAvatar face is preserved on WorkLine, WorkBlock, and ReasoningRow when agentId is provided", () => {
  const client = makeQueryClient();

  const wl = render(
    <QueryClientProvider client={client}>
      <WorkLines
        agent={{ id: "agent-face", name: "Marta" }}
        reasoning="Pensando…"
        startedAt={Date.now()}
        step={{
          kind: "reasoning",
          label: "Thinking…",
          labelIsKey: true,
          actions: 0,
        }}
      />
    </QueryClientProvider>,
  );
  expect(
    wl.container.querySelector('[data-slot="channel-avatar"], img, svg'),
  ).not.toBeNull();
  expect(
    wl.container.querySelector('[data-slot="work-line"]')?.innerHTML,
  ).not.toBe("");
  wl.unmount();

  const wb = render(
    <QueryClientProvider client={client}>
      <WorkBlock
        active={false}
        agentId="agent-face"
        group={{
          kind: "work",
          id: "work:face",
          entries: [{ kind: "reasoning", id: "r-face", text: "Ok" }],
        }}
      />
    </QueryClientProvider>,
  );
  expect(wb.container.querySelector('[data-slot="work-block"]')).not.toBeNull();
  expect(
    wb.container.querySelector("span.size-6.shrink-0[aria-hidden]"),
  ).toBeNull();
  wb.unmount();

  const rr = render(
    <QueryClientProvider client={client}>
      <ReasoningRow agentId="agent-face" live={false} text="Ok" />
    </QueryClientProvider>,
  );
  // With agentId, ReasoningRow renders ChannelAvatar wrapper (size-5) rather than the sparkles fallback icon
  expect(rr.container.querySelector("span.size-5")).not.toBeNull();
});
