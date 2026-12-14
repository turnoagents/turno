import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InlineApproval } from "@/components/approvals/inline-approval";
import i18n from "@/i18n";
import { forgetCallIdsForTests } from "@/lib/copilot/call-id-alias";
import { settleReactWork } from "./settle-react-work";

/*
 * #800 #634 (Figma 518:530353): an email or message the agent wrote opens whole on the card, and
 * the person may change the text and the subject before it is sent once. Who it goes to never
 * changes here. A draft the server will not open falls back to the ordinary card.
 */

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  forgetCallIdsForTests();
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const AGENT = {
  id: "atlas",
  name: "Atlas",
  title: "CTO",
  roleDescription: "",
  avatarSeed: "atlas",
  avatarImageUrl: null,
  visibility: "private",
  endpoint: null,
  builtIn: false,
  hasAuth: true,
  hasCallbackToken: false,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

const EMAIL = {
  kind: "email",
  recipient: "marina@clientealfa.com.br",
  subject: "Proposta de renovação 2027",
  body: "Prezada Marina,\n\nSegue a proposta.",
  revision: "digest-1",
};

const pendingEmail = (toolRef = "mcp/gmail/GMAIL_SEND_EMAIL") => ({
  id: "req-1",
  status: "pending",
  createdAt: "2026-12-12T10:00:00Z",
  decidedAt: null,
  editableDraft: true,
  action: {
    botId: "atlas",
    toolRef,
    effect: "external",
    scope: "s",
    threadId: "t1",
    runId: "r1",
    toolCallId: "call_1",
    account: "eu@minhaempresa.com.br",
    args: {},
    target: null,
    policy: { behaviour: "ask", source: "kind", reason: "" },
  },
});

function serve({
  draft = EMAIL as Record<string, unknown> | null,
  decisions = [] as Record<string, unknown>[],
  conflict = false,
} = {}) {
  forgetCallIdsForTests();
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/api/approvals")
      return Response.json({
        enabled: true,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [pendingEmail()],
      });
    if (path === "/api/agents") return Response.json({ agents: [AGENT] });
    if (path === "/api/approvals/req-1/draft")
      return draft
        ? Response.json(draft)
        : Response.json(
            { error: "This draft contains a private value.", reason: "x" },
            { status: 409 },
          );
    if (path === "/api/approvals/req-1/decision") {
      decisions.push(JSON.parse(String(init?.body)));
      return conflict
        ? Response.json({ error: "changed" }, { status: 409 })
        : Response.json({ ok: true });
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  return decisions;
}

/** Typing needs the registered document (happy-dom is registered after the imports). */
const user = () => userEvent.setup({ document });

const draw = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <InlineApproval fallback={null} toolCallId="call_1" />
    </QueryClientProvider>,
  );

test("a: the whole email is on the card, with who it goes to and from which account", async () => {
  serve();
  const view = draw();
  expect(await view.findByText("Atlas wants to send an email")).toBeTruthy();
  expect(await view.findByText("marina@clientealfa.com.br")).toBeTruthy();
  expect(
    view.getByText("Sent from your Gmail, eu@minhaempresa.com.br"),
  ).toBeTruthy();
  expect(view.getByText("Proposta de renovação 2027")).toBeTruthy();
  expect(view.getByText(/Segue a proposta\./)).toBeTruthy();
  expect(view.getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(view.queryByRole("button", { name: /this conversation/ })).toBeNull();
});

test("Send without changes sends it once, with no edit attached", async () => {
  const decisions = serve();
  const view = draw();
  await userEvent.click(await view.findByRole("button", { name: "Send" }));
  await view.findByText(/^Sent ·/);
  expect(decisions).toEqual([{ decision: "allow_once" }]);
});

test("b: editing the subject and the text sends both with the revision they came from", async () => {
  const decisions = serve();
  const view = draw();
  await userEvent.click(await view.findByRole("button", { name: "Edit" }));
  expect(view.getByText("Editing the email")).toBeTruthy();
  expect(
    view.getByText(
      "Atlas learns from what you change. See and delete it in Knowledge › Memory.",
    ),
  ).toBeTruthy();
  const subject = view.getByRole("textbox", { name: "Email subject" });
  await user().clear(subject);
  await user().type(subject, "Renovação 2027");
  const text = view.getByRole("textbox", { name: "Email text" });
  await user().clear(text);
  await user().type(text, "Oi, Marina!");
  await userEvent.click(
    view.getByRole("button", { name: "Send with your edits" }),
  );
  await view.findByText(/^Sent with your edits ·/);
  expect(decisions).toEqual([
    {
      decision: "allow_once",
      edited: { subject: "Renovação 2027", body: "Oi, Marina!" },
      revision: "digest-1",
    },
  ]);
});

test("Back to the original and Cancel editing put the agent's text back", async () => {
  serve();
  const view = draw();
  await userEvent.click(await view.findByRole("button", { name: "Edit" }));
  const back = view.getByRole("button", { name: "Back to the original" });
  expect((back as HTMLButtonElement).disabled).toBe(true);
  const text = view.getByRole("textbox", { name: "Email text" });
  await user().type(text, " PS");
  expect((back as HTMLButtonElement).disabled).toBe(false);
  await userEvent.click(back);
  expect((text as HTMLTextAreaElement).value).toBe(EMAIL.body);
  await user().type(text, " PS");
  await userEvent.click(view.getByRole("button", { name: "Cancel editing" }));
  expect(view.getByRole("button", { name: "Send" })).toBeTruthy();
  expect(view.getByText(/Segue a proposta\.$/)).toBeTruthy();
});

test("an empty text cannot be sent", async () => {
  serve();
  const view = draw();
  await userEvent.click(await view.findByRole("button", { name: "Edit" }));
  const text = view.getByRole("textbox", { name: "Email text" });
  await user().clear(text);
  // Only spaces is still nothing to send.
  await user().type(text, "   ");
  expect(
    (view.getByRole("button", { name: /^Send/ }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("a text changed elsewhere says so instead of sending the old one", async () => {
  serve({ conflict: true });
  const view = draw();
  await userEvent.click(await view.findByRole("button", { name: "Edit" }));
  await user().type(view.getByRole("textbox", { name: "Email text" }), "!");
  await userEvent.click(
    view.getByRole("button", { name: "Send with your edits" }),
  );
  expect(
    await view.findByText(
      "This text changed while you were looking at it. Check it again before sending.",
    ),
  ).toBeTruthy();
});

test("a draft the server will not open falls back to the ordinary card", async () => {
  serve({ draft: null });
  const view = draw();
  expect(await view.findByRole("button", { name: "Allow once" })).toBeTruthy();
  expect(view.queryByText("Atlas wants to send an email")).toBeNull();
});

test("c: a message reads as a message, in Portuguese too", async () => {
  await i18n.changeLanguage("pt-BR");
  serve({
    draft: {
      kind: "message",
      recipient: "+55 11 98765-4321",
      body: "Oi, Marina!",
      revision: "d2",
    },
  });
  const view = draw();
  expect(await view.findByText("Atlas quer enviar uma mensagem")).toBeTruthy();
  expect(view.getByText("Mensagem completa")).toBeTruthy();
  expect(view.queryByText("Assunto:")).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Editar" }));
  expect(view.getByText("Editando a mensagem")).toBeTruthy();
  expect(view.getByRole("button", { name: "Cancelar edição" })).toBeTruthy();
  await i18n.changeLanguage("en");
});
