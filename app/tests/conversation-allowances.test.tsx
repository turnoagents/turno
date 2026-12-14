import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * What the person allowed for a conversation is shown in that conversation, with a way to turn it
 * off: "Send message on Slack is allowed in this conversation. Turn off".
 */

const originalFetch = globalThis.fetch;
let grants: { id: string; threadId: string; [key: string]: unknown }[] = [];
const revoked: string[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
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
          requests: [],
          rules: [],
          teamRules: [],
          conversationGrants: grants,
          questions: [],
        });
      const turnedOff = url.pathname.match(
        /^\/api\/approvals\/conversation-grants\/([^/]+)$/,
      );
      if (turnedOff && init?.method === "DELETE") {
        const id = decodeURIComponent(turnedOff[1] ?? "");
        revoked.push(id);
        grants = grants.filter((grant) => grant.id !== id);
        return Response.json({ revoked: true });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  grants = [];
  revoked.length = 0;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const draw = (threadId: string) =>
  render(
    <QueryClientProvider client={queryClient}>
      <ConversationAllowances threadId={threadId} />
    </QueryClientProvider>,
  );

const slackSend = {
  id: "grant-1",
  threadId: "thread-1",
  botId: "assistant",
  toolRef: "composio-slack/SLACK_SEND_MESSAGE",
  effect: "write",
  scope: "composio-slack",
  kind: "sending",
  createdAt: "2026-11-09T10:00:00.000Z",
};

test("a conversation shows what it allows, and Turn off turns it off", async () => {
  grants = [slackSend];
  const view = draw("thread-1");
  const line = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  expect(line.textContent).toContain(
    "Send message on Slack is allowed in this conversation.",
  );
  fireEvent.click(
    view.getByRole("button", { name: "Turn off: Send message on Slack" }),
  );
  await waitFor(() => expect(revoked).toEqual(["grant-1"]));
  await waitFor(() =>
    expect(
      view.queryByRole("region", { name: "Allowed in this conversation" }),
    ).toBeNull(),
  );
});

test("another conversation's answer isn't shown here", async () => {
  grants = [{ ...slackSend, threadId: "thread-2" }];
  const view = draw("thread-1");
  await settleReactWork();
  await waitFor(() =>
    expect(queryClient.getQueryData(["approvals"])).toBeTruthy(),
  );
  expect(
    view.queryByRole("region", { name: "Allowed in this conversation" }),
  ).toBeNull();
});

// Ported from CopilotKit/OpenBot, #2838 (MIT).
test("the X hides a line and keeps the action allowed", async () => {
  grants = [
    slackSend,
    {
      ...slackSend,
      id: "grant-3",
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      scope: "composio-gmail",
    },
  ];
  const view = draw("thread-1");
  const section = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  fireEvent.click(
    view.getByRole("button", { name: "Hide: Send message on Slack" }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Turn off: Send message on Slack" }),
    ).toBeNull(),
  );
  expect(section.textContent).not.toContain("Send message on Slack");
  // The other line stays, and the hidden one is counted on one quiet line.
  expect(section.textContent).toContain("Send email on Gmail");
  expect(section.textContent).toContain("1 more action is allowed here.");
  await settleReactWork();
  expect(revoked).toEqual([]);
  expect(grants.map((grant) => grant.id)).toEqual(["grant-1", "grant-3"]);
});

test("a hidden line stays hidden after a reload, and Show brings it back to turn off", async () => {
  grants = [slackSend];
  let view = draw("thread-1");
  fireEvent.click(
    await view.findByRole("button", { name: "Hide: Send message on Slack" }),
  );
  await view.findByRole("button", { name: "Show the hidden action" });

  // A reload: nothing held in the page, only what the browser kept.
  cleanup();
  queryClient.clear();
  view = draw("thread-1");
  const section = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  expect(section.textContent).toContain("1 action is allowed here.");
  expect(
    view.queryByRole("button", { name: "Turn off: Send message on Slack" }),
  ).toBeNull();
  expect(revoked).toEqual([]);

  // A new grant in the same conversation shows its own line.
  grants = [
    slackSend,
    {
      ...slackSend,
      id: "grant-4",
      toolRef: "composio-slack/SLACK_ADD_REACTION",
    },
  ];
  await queryClient.invalidateQueries();
  await view.findByRole("button", { name: /^Hide: / });
  expect(
    view.queryByRole("button", { name: "Hide: Send message on Slack" }),
  ).toBeNull();

  // Show brings the hidden line back, with Turn off.
  fireEvent.click(view.getByRole("button", { name: "Show the hidden action" }));
  fireEvent.click(
    await view.findByRole("button", {
      name: "Turn off: Send message on Slack",
    }),
  );
  await waitFor(() => expect(revoked).toEqual(["grant-1"]));
});

test("the compact shield line also hides without taking the permission", async () => {
  grants = [slackSend];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ConversationAllowances compact threadId="thread-1" />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await view.findByRole("button", { name: "Hide: Send message on Slack" }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Hide: Send message on Slack" }),
    ).toBeNull(),
  );
  expect(revoked).toEqual([]);
  expect(grants.map((grant) => grant.id)).toEqual(["grant-1"]);
  fireEvent.click(view.getByRole("button", { name: "Show the hidden action" }));
  expect(
    await view.findByRole("button", { name: "Hide: Send message on Slack" }),
  ).toBeDefined();
});

test("a step on a website says the kind it allows there, not every click", async () => {
  grants = [
    {
      ...slackSend,
      id: "grant-2",
      toolRef: "computer_click",
      scope: "chat.example.com",
    },
  ];
  const view = draw("thread-1");
  const line = await view.findByRole("region", {
    name: "Allowed in this conversation",
  });
  expect(line.textContent).toContain(
    "Sending to other people on chat.example.com is allowed in this conversation.",
  );
});

const gmailSend = {
  id: "grant-2",
  threadId: "thread-1",
  botId: "assistant",
  toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
  effect: "write",
  scope: "composio-gmail",
  kind: "sending",
  createdAt: "2026-11-09T10:00:00.000Z",
};

test("em português, o verbo e o app são traduzidos antes de montar a frase", async () => {
  await i18n.changeLanguage("pt-BR");
  grants = [slackSend, gmailSend];
  const view = draw("thread-1");
  const line = await view.findByRole("region", {
    name: "Permitido nesta conversa",
  });
  expect(line.textContent).toContain(
    "Enviar mensagem no Slack está liberado nesta conversa.",
  );
  expect(line.textContent).toContain(
    "Enviar e-mail no Gmail está liberado nesta conversa.",
  );
  await i18n.changeLanguage("en");
});

const githubCreate = {
  id: "grant-3",
  threadId: "thread-1",
  botId: "assistant",
  toolRef: "github/CREATE_ISSUE",
  effect: "write",
  scope: "github",
  kind: "sending",
  createdAt: "2026-11-09T10:00:00.000Z",
};

test("a verb without a Portuguese key keeps the whole English phrase", async () => {
  await i18n.changeLanguage("pt-BR");
  grants = [githubCreate];
  const view = draw("thread-1");
  const line = await view.findByRole("region", {
    name: "Permitido nesta conversa",
  });
  expect(line.textContent).toContain(
    "Create issue on GitHub está liberado nesta conversa.",
  );
  expect(line.textContent).not.toContain("Create issue no GitHub");
  await i18n.changeLanguage("en");
});
