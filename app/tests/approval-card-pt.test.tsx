import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { BotNeedsYou } from "@/components/needs-you/board";
import i18n from "@/i18n";

const originalFetch = globalThis.fetch;
const CALL = "call-gmail-207";

const gmailRequest = {
  id: "gmail-207",
  status: "pending",
  createdAt: "2026-11-17T10:00:00.000Z",
  action: {
    botId: "researcher",
    toolRef: "mcp/gmail/GMAIL_SEND_EMAIL",
    effect: "write",
    scope: "marina.algumacoisa@exemplo.com.br",
    threadId: "thread-207",
    toolCallId: CALL,
    args: {
      recipient_email: "marina.algumacoisa@exemplo.com.br",
      subject: "Proposta comercial para a Marina",
      body: "Olá, Marina. Segue a proposta.",
    },
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
    },
  },
};

const shellRequest = {
  id: "shell-207",
  status: "pending",
  createdAt: "2026-11-17T10:01:00.000Z",
  action: {
    botId: "researcher",
    toolRef: "computer_run_command",
    effect: "write",
    scope: "workspace",
    threadId: "thread-207",
    toolCallId: "call-shell-207",
    args: { command: "rm -rf build && bun run build" },
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Running a command asks you first.",
    },
  },
};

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
          requests: [gmailRequest, shellRequest],
          rules: [],
          teamRules: [],
          questions: [],
        });
      if (url.pathname === "/api/proactive/suggestions")
        return Response.json({ suggestions: [] });
      if (url.pathname === "/api/tasks") return Response.json({ tasks: [] });
      if (url.pathname.startsWith("/api/channels"))
        return Response.json({ channels: [], nextCursor: null });
      return Response.json({
        agents: [{ id: "researcher", name: "Researcher" }],
      });
    },
    { preconnect: originalFetch.preconnect },
  );
});

beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
});

afterEach(cleanup);

afterAll(async () => {
  await i18n.changeLanguage("en");
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function draw(node: React.ReactNode) {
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

test("the conversation card names Gmail's send in Portuguese, with its mark and readable fields", async () => {
  const view = draw(<InlineApproval toolCallId={CALL} fallback={null} />);
  expect(await view.findByText("Enviar e-mail · Gmail")).toBeTruthy();
  expect(view.queryByText(/Mcp\/gmail|GMAIL SEND EMAIL/)).toBeNull();
  // "Recusar" is one click, a button beside the sending one, not a row to pick first (#383 N10).
  expect(view.getByRole("button", { name: "Recusar" })).toBeTruthy();
  expect(view.queryByRole("radio", { name: "Recusar" })).toBeNull();
  expect(view.getByRole("radio", { name: "Permitir uma vez" })).toBeTruthy();
  expect(
    view.container.querySelector('[data-approval-mark="gmail"]'),
  ).toBeTruthy();
  expect(view.getByText("Para")).toBeTruthy();
  expect(view.getByText("Assunto")).toBeTruthy();
  expect(view.getByText("Mensagem")).toBeTruthy();
  const email = view.getByText("marina.algumacoisa@exemplo.com.br");
  expect(email.className).toContain("truncate");
  expect(email.getAttribute("title")).toBe("marina.algumacoisa@exemplo.com.br");
});

test("the approvals queue names both actions in Portuguese, marks Gmail, and keeps the menu", async () => {
  const view = draw(<BotNeedsYou agentId="researcher" />);
  expect(await view.findByText("Enviar e-mail · Gmail")).toBeTruthy();
  expect(view.getByText("Executar um comando · Computador")).toBeTruthy();
  expect(view.getAllByRole("button", { name: "Negar" })).toHaveLength(2);
  expect(view.getAllByRole("button", { name: "Permitir" })).toHaveLength(2);
  expect(
    view.container.querySelector('[data-approval-mark="gmail"]'),
  ).toBeTruthy();
  expect(view.getByText("Para")).toBeTruthy();
  expect(view.getByText("Assunto")).toBeTruthy();
  expect(view.getByText("Comando")).toBeTruthy();
  const email = view.getByText("marina.algumacoisa@exemplo.com.br");
  expect(email.className).toContain("truncate");

  await view.getByRole("button", { name: "Mais para Enviar e-mail" }).click();
  expect(await view.findByText("Permitir nesta conversa")).toBeTruthy();
  expect(view.getByText("Sempre permitir para Researcher")).toBeTruthy();
  const menu = document.querySelector('[data-slot="dropdown-menu-content"]');
  expect(menu?.className).toContain("min-w-56");
  const conversation = view
    .getByText("Permitir nesta conversa")
    .closest('[data-slot="dropdown-menu-item"]');
  expect(conversation?.className).toContain("whitespace-nowrap");
  expect(conversation?.className).toContain("text-foreground");
  expect(conversation?.querySelector("svg")).toBeTruthy();
  const always = view
    .getByText("Sempre permitir para Researcher")
    .closest('[data-slot="dropdown-menu-item"]');
  expect(always?.querySelector("svg")).toBeTruthy();
});
