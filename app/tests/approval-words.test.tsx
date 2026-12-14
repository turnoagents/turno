import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { WaitingForYou } from "@/components/approvals/waiting";
import { settleReactWork } from "./settle-react-work";

/*
 * What an approval says it is waiting on. An app's tool is asked about as `<app>/<tool>` on the app,
 * and the card in the conversation once read "Waiting for your approval: requests/get request on
 * requests", the app's key twice and the tool's raw name, where a computer action reads "click on
 * example.com". Both places a person decides one in the browser: the card in the conversation, and
 * the row on the Bot's page.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/** A pending request as `GET /api/approvals` returns it. */
const request = (
  id: string,
  toolRef: string,
  scope: string,
  args: Record<string, unknown>,
  target: Record<string, unknown> | null = null,
) => ({
  id,
  status: "pending",
  createdAt: "2026-10-30T22:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef,
    effect: "write",
    scope,
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `call-${id}`,
    actionDigest: `digest-${id}`,
    args,
    target,
    policy: {
      behaviour: "ask",
      source: "task",
      reason: "Tasks started from a check-in ask before every change.",
    },
  },
});

function serving() {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/approvals")
      return Response.json({
        enabled: false,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [
          // An MCP server the admin added, and an app through a broker.
          request("mcp", "requests/get_request", "requests", {
            id: "r-expense",
          }),
          request(
            "brokered",
            "composio-gmail/GMAIL_SEND_EMAIL",
            "composio-gmail",
            { to: "sam@example.test" },
          ),
          // A brokered call whose scope is the person's account, as Gmail's approval arrives.
          request(
            "account-scope",
            "mcp/gmail/GMAIL_SEND_EMAIL",
            "marina@example.test",
            { recipient_email: "marina@example.test" },
          ),
          // An app tool the action table does not name: the words come from the tool, not its id.
          request("fallback", "mcp/acme/ROLL_OUT_THING", "acme-account", {}),
          request("computer", "computer_click", "example.com", {
            ref: "e12",
          }),
          // A file in a folder on the person's computer, and one on the Bot's own computer.
          request(
            "folder-file",
            "host/write_file",
            "host-grant-1",
            { path: "todo.txt" },
            { displayName: "share", relativePath: "todo.txt" },
          ),
          request(
            "computer-file",
            "computer_write_file",
            "workspace",
            { path: "notes.txt" },
            { pageUrl: "", filePath: "notes.txt" },
          ),
          // Named the way Gmail's page names it, not "settings get imap".
          request(
            "settings",
            "composio-gmail/GMAIL_SETTINGS_GET_IMAP",
            "composio-gmail",
            {},
          ),
        ],
      });
    if (path.startsWith("/api/agents"))
      return Response.json({
        agents: [{ id: "assistant", name: "General Assistant" }],
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  );
}

test("in the conversation, an app's approval names the action in words and the app by its name", async () => {
  serving();
  const view = draw(
    <>
      <InlineApproval toolCallId="call-mcp" fallback={null} />
      <InlineApproval toolCallId="call-brokered" fallback={null} />
      <InlineApproval toolCallId="call-computer" fallback={null} />
    </>,
  );
  const cards = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  expect(cards.map((card) => card.querySelector("p")?.textContent)).toEqual([
    "Get request · Requests",
    "Send email · Gmail",
    "Click on example.com",
  ]);
});

test("the account a brokered call acts on does not hide the app or its mark", async () => {
  serving();
  const view = draw(
    <InlineApproval toolCallId="call-account-scope" fallback={null} />,
  );
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(card.querySelector("p")?.textContent).toBe("Send email · Gmail");
  expect(card.querySelector('[data-approval-mark="gmail"]')).toBeTruthy();
});

test("an action with no catalogue label is read from its tool name, in words", async () => {
  serving();
  const view = draw(
    <InlineApproval toolCallId="call-fallback" fallback={null} />,
  );
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(card.querySelector("p")?.textContent).toBe("Roll out thing · Acme");
  expect(card.textContent).not.toContain("ROLL_OUT_THING");
});

/*
 * FOUND ON WINDOWS (0.3.4 release candidates): one file save had three names. The card read "Write
 * file on todo.txt in share" and "Write file on workspace", the step "Save a file todo.txt in share"
 * and "Save file", and Activity "Save a file". The card says it the way the step and Activity do.
 */
test("a file save's card names it as its step and its Activity row do", async () => {
  serving();
  const view = draw(
    <>
      <InlineApproval toolCallId="call-folder-file" fallback={null} />
      <InlineApproval toolCallId="call-computer-file" fallback={null} />
    </>,
  );
  const cards = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  /*
   * #579 split the title from the object: the folder card says who is saving and what kind of
   * thing, then names the file and the folder in its own block. The Bot's own computer keeps the
   * generic card, which still names the file in its title.
   */
  expect(cards[0]?.textContent).toContain(
    "General Assistant wants to save a file",
  );
  expect(cards[0]?.textContent).toContain("todo.txt");
  expect(cards[0]?.textContent).toContain("share");
  expect(cards[1]?.querySelector("p")?.textContent).toBe(
    "Save a file notes.txt",
  );
  expect(view.container.textContent).not.toMatch(/write file|workspace/i);
});

test("a cancelled approval leaves the inbox and the card, and is not drawn as Done", async () => {
  const cancelled = {
    ...request("cancelled", "mcp/tool", "schema", {}),
    status: "completed",
    result: {
      error: "The model account was disconnected; the action was cancelled.",
    },
    completedAt: "2026-10-30T22:01:00Z",
  };
  global.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === "/api/approvals")
      return Response.json({
        enabled: false,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [cancelled],
      });
    throw new Error(String(input));
  }) as typeof fetch;
  const view = draw(
    <>
      <InlineApproval
        toolCallId="call-cancelled"
        fallback={<p>Action cancelled by the disconnect</p>}
      />
      <WaitingForYou agentId="assistant" />
    </>,
  );
  await view.findByText("Action cancelled by the disconnect");
  expect(
    view.queryByRole("region", { name: "Waiting for your approval" }),
  ).toBeNull();
  expect(view.queryByText(/wants to/i)).toBeNull();
  expect(view.container.textContent).not.toMatch(/\bDone\b/);
});

test("on the agent's page, the row says what the agent wants to do, over the app's name", async () => {
  serving();
  const view = draw(<WaitingForYou agentId="assistant" />);
  const row = (await view.findByText("General Assistant wants to get request"))
    .parentElement as HTMLElement;
  expect(row.textContent).toContain("Requests");
  expect(row.textContent).not.toContain("requests/");
  expect(
    view.getAllByText("General Assistant wants to send email")[0]?.parentElement
      ?.textContent,
  ).toContain("Gmail");
  expect(view.getByText("General Assistant wants to click")).toBeTruthy();
  expect(
    view.getByText("General Assistant wants to get IMAP settings"),
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain("composio");
});

test("a delegated routine approval is readable in Portuguese", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  const sample = request("routine", "routines/create_routine", "routines", {
    assigneeBotId: "member-test",
    instruction: "Preparar relatório",
    cron: "0 9 * * *",
    timezone: "UTC",
  });
  sample.action.policy.reason =
    "This action always asks before it is recorded.";
  global.fetch = (async (input: RequestInfo | URL) =>
    String(input).includes("/api/agents")
      ? Response.json({ agents: [{ id: "member-test", name: "Membro Teste" }] })
      : Response.json({
          enabled: false,
          rules: [],
          teamRules: [],
          questions: [],
          requests: [sample],
        })) as unknown as typeof fetch;
  try {
    const view = draw(
      <InlineApproval toolCallId="call-routine" fallback={null} />,
    );
    await view.findByRole("button", { name: "Permitir uma vez" });
    expect(view.container.textContent).toContain("Criar rotina · Rotinas");
    expect(view.container.textContent).toContain(
      "Esta ação sempre pede aprovação antes de ser registrada.",
    );
    // Who runs it, by name; never the Bot's ID (CEO, 15/11).
    await view.findByText("Membro Teste");
    expect(view.container.textContent).toContain("Responsável");
    expect(view.container.textContent).toContain("Todos os dias às 09:00");
    expect(view.container.textContent).not.toContain("member-test");
    expect(view.container.textContent).not.toContain("ID do agente");
    expect(view.container.textContent).not.toContain("Allow once");
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});
