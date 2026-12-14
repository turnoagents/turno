import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, ToolCall } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { WorkBlock } from "@/components/channels/work-block";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { workingStep } from "@/lib/channels/working-step";
import { turnAnswered } from "@/lib/copilot/carried-turn";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

const user = (text: string, id = "u1"): Message =>
  ({ id, role: "user", content: text }) as Message;

const assistant = (
  content: string,
  extra?: { toolCalls?: ToolCall[]; phase?: "commentary" | "final_answer" },
  id = "a1",
): Message =>
  ({
    id,
    role: "assistant",
    content,
    ...(extra?.toolCalls ? { toolCalls: extra.toolCalls } : {}),
    ...(extra?.phase ? { phase: extra.phase } : {}),
  }) as Message;

const call = (name: string, id = "call-1", args = "{}"): ToolCall =>
  ({
    id,
    type: "function",
    function: { name, arguments: args },
  }) as ToolCall;

const result = (toolCallId: string, content = "ok"): Message =>
  ({ id: `r-${toolCallId}`, role: "tool", toolCallId, content }) as Message;

test("turnAnswered returns false for commentary even without toolCalls, and true for final_answer or legacy", () => {
  expect(
    turnAnswered([
      user("verifique"),
      assistant("Entendi, vou checar os arquivos.", { phase: "commentary" }),
    ]),
  ).toBe(false);

  expect(
    turnAnswered([
      user("verifique"),
      assistant("Tudo certo, corrigido.", { phase: "final_answer" }),
    ]),
  ).toBe(true);

  expect(turnAnswered([user("oi"), assistant("Olá!")])).toBe(true);
});

test("workingStep does not fall back to Writing… for commentary or toolCalls messages", () => {
  const stepAfterCommentary = workingStep([
    user("analise o erro"),
    assistant("Vou ler os logs primeiro.", { phase: "commentary" }, "a1"),
  ]);
  expect(stepAfterCommentary).toEqual({
    label: "Thinking…",
    labelIsKey: true,
    actions: 0,
    kind: "thinking",
  });

  const stepAfterToolCommentary = workingStep([
    user("analise o erro"),
    assistant(
      "Vou abrir o arquivo.",
      { toolCalls: [call("host_read_file")], phase: "commentary" },
      "a1",
    ),
    result("call-1"),
  ]);
  expect(stepAfterToolCommentary).toEqual({
    label: "Thinking…",
    labelIsKey: true,
    actions: 1,
    kind: "thinking",
  });

  const stepFinalWriting = workingStep([
    user("analise o erro"),
    assistant("", { toolCalls: [call("host_read_file")] }, "a1"),
    result("call-1"),
    assistant("Aqui está a resposta final.", { phase: "final_answer" }, "a2"),
  ]);
  expect(stepFinalWriting).toEqual({
    label: "Writing…",
    labelIsKey: true,
    actions: 1,
    kind: "writing",
  });
});

test("ChatTranscript renders interim progress open above WorkBlock with subtle style and without final-delivery actions", async () => {
  await i18n.changeLanguage("pt-BR");
  const messages: Message[] = [
    user("Investigue o erro de build"),
    assistant(
      "Entendi, vou checar o arquivo de configuração primeiro.",
      {
        phase: "commentary",
        toolCalls: [
          call(
            "host_read_file",
            "c1",
            JSON.stringify({ relativePath: "package.json" }),
          ),
        ],
      },
      "a-interim",
    ),
    result("c1", "{}"),
    {
      id: "rs1",
      role: "reasoning",
      content: "Conferindo scripts\nTudo certo.",
    } as Message,
    assistant(
      "Tudo certo, o script de build está funcionando.",
      { phase: "final_answer" },
      "a-final",
    ),
  ];

  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <ChatTranscript
          agent={{ id: "agent-atlas", name: "Atlas" }}
          messages={messages}
          onReact={() => {}}
          onReplyTo={() => {}}
          threadId="t-144"
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  // Interim message is rendered open in the transcript (not trapped inside the collapsed WorkBlock).
  const interimNode = view.getByText(
    "Entendi, vou checar o arquivo de configuração primeiro.",
  );
  expect(interimNode).toBeTruthy();
  const interimWrapper = interimNode.closest("[data-interim='true']");
  expect(interimWrapper).toBeTruthy();
  expect(interimWrapper?.className).toContain("text-sm");
  expect(interimWrapper?.className).toContain("text-muted-foreground");

  // WorkBlock sits below the interim text.
  const workBlock = view.container.querySelector('[data-slot="work-block"]');
  expect(workBlock).toBeTruthy();
  expect(
    interimNode.compareDocumentPosition(workBlock!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  // Final answer does NOT have data-interim.
  const finalNode = view.getByText(
    "Tudo certo, o script de build está funcionando.",
  );
  expect(finalNode.closest("[data-interim='true']")).toBeNull();

  // Touch menu for interim message hides Save as Page / Export Markdown / Export PDF.
  const interimRow = interimNode.closest("[data-message-id='a-interim']");
  expect(interimRow).toBeTruthy();
  const interimMore = interimRow?.querySelector(
    'button[aria-label="Mais ações"], button[aria-label="More actions"]',
  );
  if (interimMore) {
    fireEvent.click(interimMore);
    expect(view.queryByText("Salvar como Página")).toBeNull();
    expect(view.queryByText("Exportar Markdown (.md)")).toBeNull();
    expect(view.queryByText("Exportar PDF")).toBeNull();
  }
});

test("WorkBlock header shows human-readable label in pt-BR and en plus tabular-nums timer even at step 0", async () => {
  const startedAt = new Date(Date.now() - 65_000).toISOString();
  const group = {
    kind: "work" as const,
    id: "work:1",
    startedAt,
    entries: [
      {
        kind: "tool" as const,
        id: "t1",
        toolCall: call(
          "host_run_command",
          "c1",
          JSON.stringify({ command: "bun test" }),
        ),
      },
    ],
  };

  await i18n.changeLanguage("pt-BR");
  const ptView = render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkBlock
        active
        group={group}
        liveStartedAt={Date.now() - 65_000}
        liveStep={{
          label: "Thinking…",
          labelIsKey: true,
          actions: 0,
          kind: "thinking",
        }}
      />
    </QueryClientProvider>,
  );
  const ptHeader = ptView.getByRole("button", { expanded: false });
  expect(ptHeader.textContent).toContain("Pensando…");
  expect(ptHeader.textContent).toContain("1:05");
  expect(ptHeader.querySelector(".tabular-nums")).toBeTruthy();
  cleanup();

  await i18n.changeLanguage("en");
  const enView = render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkBlock
        active
        group={group}
        liveStartedAt={Date.now() - 65_000}
        liveStep={{
          label: "Thinking…",
          labelIsKey: true,
          actions: 0,
          kind: "thinking",
        }}
      />
    </QueryClientProvider>,
  );
  const enHeader = enView.getByRole("button", { expanded: false });
  expect(enHeader.textContent).toContain("Thinking…");
  expect(enHeader.textContent).toContain("1:05");
  expect(enHeader.querySelector(".tabular-nums")).toBeTruthy();
});
