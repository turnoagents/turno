import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { SharedUseRequests } from "@/components/approvals/shared-use-requests";
import { WaitingForYou } from "@/components/approvals/waiting";
import { ComputerPane } from "@/components/computer/computer-pane";
import { NoBotComputers } from "@/components/computer/computer-panel";
import { HelpRequestCard } from "@/components/computer/help-request-card";
import i18n from "@/i18n";
import ptBR from "@/i18n/locales/pt-BR.json";
import { settleReactWork } from "./settle-react-work";

const originalFetch = globalThis.fetch;

beforeAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderWithClient(client: QueryClient, ui: React.ReactNode) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </I18nextProvider>,
  );
}

test("ComputerPane shows skeleton while loading and LoadError with Retry instead of false empty state on error", async () => {
  let fail = true;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/agents") {
      if (fail) {
        return new Response(JSON.stringify({ error: "Server offline" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          agents: [
            {
              id: "bot-1",
              name: "Ada",
              avatarSeed: "ada",
              systemPrompt: "",
              createdAt: new Date().toISOString(),
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;

  const client = makeClient();
  const view = renderWithClient(
    client,
    <ComputerPane defaultBotId={undefined} onClose={() => {}} />,
  );

  expect(view.getByTestId("load-state-skeleton")).toBeTruthy();

  const error = await view.findByTestId("load-state-error");
  expect(error.textContent).toContain("Server offline");
  expect(view.queryByText("Create an agent to give it a computer.")).toBeNull();

  fail = false;
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByText("Ada's computer");
});

test("SharedUseRequests shows LoadError with Retry for admins when requests fail", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me") {
      return new Response(
        JSON.stringify({
          user: { id: "u-1", role: "admin", email: "a@b.com" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (path === "/api/approvals/shared-use") {
      return new Response(JSON.stringify({ error: "Cannot load requests" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;

  const client = makeClient();
  const view = renderWithClient(client, <SharedUseRequests />);
  const err = await view.findByTestId("load-state-error");
  expect(err.textContent).toContain("Cannot load requests");
  expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("WaitingForYou renders LoadError with Retry when approval inbox fails", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/approvals") {
      return new Response(JSON.stringify({ error: "Inbox unavailable" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;

  const client = makeClient();
  const view = renderWithClient(client, <WaitingForYou />);
  const err = await view.findByTestId("load-state-error");
  expect(err.textContent).toContain("Inbox unavailable");
  expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("NoBotComputers uses Turno instead of OpenBot in EN and pt-BR", async () => {
  const client = makeClient();
  const view = renderWithClient(
    client,
    <NoBotComputers label="Computer sidebar" />,
  );
  expect(view.getByText(/on this Turno\./)).toBeTruthy();
  expect(view.queryByText(/OpenBot/)).toBeNull();

  await i18n.changeLanguage("pt-BR");
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <NoBotComputers label="Computer sidebar" />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  expect(view.getByText(/neste Turno\./)).toBeTruthy();
  expect(view.queryByText(/OpenBot/)).toBeNull();
});

test("HelpRequestCard translates outcome and prompt in pt-BR", async () => {
  await i18n.changeLanguage("pt-BR");
  const client = makeClient();
  const view = renderWithClient(
    client,
    <HelpRequestCard
      botId="bot-1"
      reason="Faça login no painel"
      result={JSON.stringify({ handoffStatus: "completed" })}
      toolCallId="tc-1"
    />,
  );
  expect(view.getByText("Assumido e devolvido")).toBeTruthy();
  expect(view.getByText(/O agente pediu: “Faça login no painel”/)).toBeTruthy();
});

test("pt-BR.json contains all new Round 4 translations with non-empty strings", () => {
  const dict = ptBR as Record<string, string>;
  const expected = [
    "Couldn't copy diagnostics.",
    "Computer view",
    "Taken over and handed back",
    "Recording isn't available here",
    "The agent's screen, live",
    "Couldn't load the computers.",
    "Needs Turno Desktop",
    "Declining…",
    "Turno won't save this.",
  ];
  for (const key of expected) {
    expect(typeof dict[key]).toBe("string");
    expect(dict[key]?.trim().length).toBeGreaterThan(0);
  }
});
