import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { readOpeningThread } from "@/lib/copilot/thread-messages";

/**
 * #670 item 7: the page the real done run leaves behind — the last 50 messages are 25 tool results
 * and 25 reasoning messages, with the assistant that defines the calls before the cut. The old
 * opening drew only that page, so the tool results had no call and the conversation looked empty.
 */
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const calls = Array.from({ length: 25 }, (_, index) => ({
  id: `call-${index}`,
  type: "function" as const,
  function: {
    name: "host_run_command",
    arguments: JSON.stringify({ command: "echo ok" }),
  },
}));
const windowMessages = [
  ...calls.map((call, index) => ({
    id: `tool-${index}`,
    role: "tool" as const,
    toolCallId: call.id,
    content: "ok",
  })),
  ...Array.from({ length: 25 }, (_, index) => ({
    id: `reasoning-${index}`,
    role: "reasoning" as const,
    content: `Conferindo o passo ${index + 1}.`,
  })),
];
const prefix = [
  { id: "u1", role: "user" as const, content: "Pergunta da pessoa" },
  {
    id: "a1",
    role: "assistant" as const,
    content: "Vou conferir o scroller.",
    toolCalls: calls,
  },
];

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("the done-run page is walked back and the transcript draws the person and the block", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://openbot.test");
    if (!url.searchParams.has("cursor"))
      return Response.json({
        messages: windowMessages,
        messageTimes: {},
        nextCursor: "tool-0",
      });
    return Response.json({
      messages: prefix,
      messageTimes: { u1: "2026-12-02T10:00:00.000Z" },
      nextCursor: null,
    });
  }) as unknown as typeof fetch;

  const stored = await readOpeningThread("thread-670", "bot-670", {
    limit: 50,
    deadlineMs: 1_000,
  });
  expect(stored.messages[0]).toMatchObject({
    id: "u1",
    role: "user",
  });

  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <TurnoChatProvider runtimeUrl="/api/runtime">
        <TooltipProvider>
          <ChatTranscript
            agent={{ id: "bot-670", name: "Marta" }}
            messages={stored.messages}
            restoring={false}
            threadId="thread-670"
          />
        </TooltipProvider>
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(view.getByText("Pergunta da pessoa")).toBeTruthy(),
  );
  expect(
    view.container.querySelector('[data-slot="work-block"]'),
  ).not.toBeNull();
});
