import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import i18n from "@/i18n";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #293, lote 7. A call with no result is "working" only while its turn is.
 *
 * A run that was stopped or dropped leaves the call with no result, and the line pulsed as if the
 * Bot were still on it until the next message repaired the history. Now it stands still and says it
 * did not finish. While the turn runs it keeps pulsing, and while OpenBot asks about it the
 * approval card takes the line.
 */

const originalFetch = globalThis.fetch;
const CALL = "call-send";
let inbox: unknown[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === "/api/approvals")
        return Response.json({
          enabled: true,
          requests: inbox,
          rules: [],
          teamRules: [],
          questions: [],
        });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(async () => {
  cleanup();
  queryClient.clear();
  inbox = [];
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const SEND = {
  to: "marina@example.com",
  subject: "Re: Proposal",
  body: "Thursday at 10 or 15:30?",
};

/** A turn that called Gmail to send a mail, and has no answer. */
const sent: Message[] = [
  { id: "u1", role: "user", content: "Answer Marina." },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CALL,
        type: "function",
        function: {
          name: "mcp__composio-gmail__GMAIL_SEND_EMAIL",
          arguments: JSON.stringify(SEND),
        },
      },
    ],
  },
];

function draw(busy: boolean) {
  return render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider>
        <ChatTranscript busy={busy} messages={sent} restoring={false} />
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}

test("a stopped run's call with no result stands still and says it did not finish", async () => {
  const view = draw(false);
  expect(await view.findByText(/Send email, not completed/)).toBeTruthy();
  expect(view.container.querySelector(".tool-line-running")).toBeNull();
});

test("the same words in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = draw(false);
  expect(await view.findByText(/Enviar e-mail, não concluído/)).toBeTruthy();
  expect(view.container.querySelector(".tool-line-running")).toBeNull();
});

test("while the turn is running, the call keeps pulsing and does not say it stopped", async () => {
  const view = draw(true);
  await view.findByText(/Send email/);
  expect(view.container.querySelector(".tool-line-running")).not.toBeNull();
  expect(view.container.textContent).not.toContain("not completed");
});

test("while OpenBot asks about it, the approval card takes the line", async () => {
  inbox = [
    {
      id: "approval-send",
      status: "pending",
      createdAt: "2026-11-18T10:00:00.000Z",
      action: {
        botId: "agent-1",
        toolRef: "mcp/gmail/GMAIL_SEND_EMAIL",
        effect: "send",
        scope: "marina@example.com",
        threadId: "thread-1",
        runId: "run-1",
        toolCallId: CALL,
        args: SEND,
        target: {},
        policy: {
          behaviour: "ask",
          source: "safety",
          reason: "Sending an email asks first.",
          kind: "sending",
        },
      },
    },
  ];
  const view = draw(false);
  expect(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain("not completed");
  expect(view.container.querySelector(".tool-line-running")).toBeNull();
});
