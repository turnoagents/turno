import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * An app's tool that OpenBot asks about is decided in the conversation, where the person is.
 *
 * An app's tool runs on the server, and the server stops the turn and opens a request for the
 * person (`HeadlessToolSuspension`, server/src/approvals/service.ts). The conversation drew that
 * call as a line still running, with no card, so the only place to answer was the Bots page. A
 * browser step's card was drawn in the conversation all along.
 */

const originalFetch = globalThis.fetch;
const CALL = "call-invite";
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
          enabled: false,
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

afterEach(() => {
  cleanup();
  queryClient.clear();
  inbox = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A turn that called Arcade's Google Calendar to invite somebody, and has no answer yet. */
const invited: Message[] = [
  {
    id: "u1",
    role: "user",
    content: "Invite sam@example.com to Spec review on Friday at 10.",
  },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CALL,
        type: "function",
        function: {
          name: "mcp__arcade-GoogleCalendar__CreateEvent",
          arguments: JSON.stringify({
            summary: "Spec review",
            attendee_emails: ["sam@example.com"],
          }),
        },
      },
    ],
  },
];

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider>
        <ChatTranscript busy={false} messages={invited} restoring={false} />
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}

test("an app's call OpenBot asks about draws its card in the conversation", async () => {
  inbox = [
    {
      id: "approval-1",
      status: "pending",
      createdAt: "2026-11-05T10:00:00.000Z",
      action: {
        botId: "personal-assistant",
        toolRef: "arcade-GoogleCalendar/CreateEvent",
        effect: "write",
        scope: "arcade-GoogleCalendar",
        threadId: "thread-1",
        toolCallId: CALL,
        args: { summary: "Spec review" },
        target: {},
        policy: {
          behaviour: "ask",
          source: "safety",
          reason: "Sending something to other people asks you first.",
          kind: "sending",
          conversationGrant: true,
        },
      },
    },
  ];
  const view = draw();
  const card = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(
    card.getByText("Sending something to other people asks you first."),
  ).toBeTruthy();
  // Open by default: a send offers every answer, the conversation's among them.
  for (const name of ["Allow once", "Allow for this conversation"])
    expect(card.getByRole("radio", { name })).toBeTruthy();
  // No is a button of its own, one click like the first yes (#383 N10).
  expect(card.getByRole("button", { name: "Decline" })).toBeTruthy();
});

test("a send the admin set to ask every time offers Allow once and Deny only", async () => {
  inbox = [
    {
      id: "approval-2",
      status: "pending",
      createdAt: "2026-11-05T10:00:00.000Z",
      action: {
        botId: "personal-assistant",
        toolRef: "arcade-GoogleCalendar/CreateEvent",
        effect: "write",
        scope: "arcade-GoogleCalendar",
        threadId: "thread-1",
        toolCallId: CALL,
        args: { summary: "Spec review" },
        target: {},
        policy: {
          behaviour: "ask",
          source: "safety",
          reason:
            "Sending something to other people asks you every time. Your admin set this.",
          kind: "sending",
          closed: true,
        },
      },
    },
  ];
  const view = draw();
  const card = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(card.getByRole("radio", { name: "Allow once" })).toBeTruthy();
  expect(card.getByRole("button", { name: "Decline" })).toBeTruthy();
  expect(
    card.queryByRole("radio", { name: "Allow for this conversation" }),
  ).toBeNull();
  expect(card.queryByRole("radio", { name: "Always allow here" })).toBeNull();
});

test("with nothing waiting, the call is a line that says it did not finish", async () => {
  const view = draw();
  expect(await view.findByText("Create event, not completed")).toBeTruthy();
  expect(
    view.queryByRole("region", { name: "Waiting for your approval" }),
  ).toBeNull();
});

test("a follow-up that always asks shows the lead, the vehicle and the whole message, without a standing answer", async () => {
  const message =
    "Olá, Ana! Passando para retomar seu interesse no Hatch compacto 2021. Podemos conversar esta semana para agendar uma visita?";
  const called: Message[] = [
    {
      id: "u2",
      role: "user",
      content: "Prepare um follow-up para o lead L-001",
    },
    {
      id: "a2",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: CALL,
          type: "function",
          function: {
            name: "register_followup",
            arguments: JSON.stringify({ leadId: "L-001", message }),
          },
        },
      ],
    },
  ];
  inbox = [
    {
      id: "approval-followup",
      status: "pending",
      createdAt: "2026-11-11T12:00:00.000Z",
      action: {
        botId: "revenda-followup",
        toolRef: "revenda/register_followup",
        effect: "send",
        scope: "Ana Ribeiro",
        threadId: "thread-1",
        toolCallId: CALL,
        args: { leadId: "L-001", message },
        target: {
          leadId: "L-001",
          leadName: "Ana Ribeiro",
          vehicle: "Hatch compacto 2021",
        },
        policy: {
          behaviour: "ask",
          source: "safety",
          reason: "This action always asks before it is recorded.",
          kind: "sending",
        },
      },
    },
  ];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider>
        <ChatTranscript busy={false} messages={called} restoring={false} />
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
  const card = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  // The card's title is the action and the app ("Gmail", "Revenda"), not "… on <lead>" any more.
  expect(card.getByText("Record a follow-up · Revenda")).toBeTruthy();
  // Who it is for is a line of its own, since the title no longer carries the name.
  expect(card.getByText("Lead")).toBeTruthy();
  expect(card.getByText("Ana Ribeiro")).toBeTruthy();
  expect(card.getByText("Lead ID")).toBeTruthy();
  expect(card.getByText("L-001")).toBeTruthy();
  expect(card.getByText(message)).toBeTruthy();
  expect(card.getByText("Vehicle")).toBeTruthy();
  expect(card.getByText("Hatch compacto 2021")).toBeTruthy();

  // The tool asks on every call on the server, so a saved standing answer would be ignored.
  expect(card.getByRole("radio", { name: "Allow once" })).toBeTruthy();
  expect(card.getByRole("button", { name: "Decline" })).toBeTruthy();
  expect(
    card.queryByRole("radio", { name: "Allow for this conversation" }),
  ).toBeNull();
  expect(card.queryByRole("radio", { name: "Always allow here" })).toBeNull();
});
