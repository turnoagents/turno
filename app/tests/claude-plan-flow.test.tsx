import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClaudeCodeAccounts } from "@/components/accounts/claude-code-accounts";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = globalThis.fetch;
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  // One client is shared by every screen; a test must not read another's cached answer.
  queryClient.clear();
  // The suite's expectations are written in English (app/tests/preload.ts). Without this
  // the file leaves the shared i18n instance in pt-BR and every file after it in the
  // same shard fails on its English text.
  await i18n.changeLanguage("en");
});

/**
 * The Claude Plan screen, on the official Claude Code CLI's own sign-in (B4).
 *
 * No risk notice: this is the provider's own program signing in to the provider. The screen shows
 * the page the CLI printed, hands it the pasted code and reads the state back; it never builds an
 * authorization request of its own.
 */

const ACCOUNT = {
  id: "11111111-1111-4111-8111-111111111111",
  label: "Claude Pessoal",
  email: null,
  organization: null,
  authMethod: null,
  plan: null,
  connected: false,
};

function installation(overrides: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost:3010").pathname;
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body });
      const answer = overrides[`${method} ${path}`];
      if (answer !== undefined) return Response.json(answer, { status: 200 });
      if (method === "GET" && path === "/api/me/claude-code")
        return Response.json({
          accounts: [ACCOUNT],
          installed: true,
          executable: "/usr/local/bin/claude",
        });
      if (method === "GET" && path.endsWith("/usage"))
        return Response.json({
          usage: {
            plan: "max",
            windows: [
              {
                key: "session",
                usedPercent: 9,
                resetAt: null,
                scope: "account",
              },
              { key: "week", usedPercent: 29, resetAt: null, scope: "account" },
            ],
            details: [],
            unavailableReason: null,
          },
        });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  return calls;
}

test("the Claude line has no risk notice and shows the account's own state", async () => {
  await i18n.changeLanguage("pt-BR");
  installation();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  await view.findByText("Claude Pessoal");
  // CEO, 14/11: this is Claude Code's own sign-in, so there is no warning and no checkbox.
  expect(view.container.textContent).not.toMatch(/risco|termos|suspens/i);
  expect(view.queryByRole("checkbox")).toBeNull();
  await view.findByText("Precisa reconectar");
});

test("choosing the plan goes straight to Claude's page, with no click, and hands it a pasted code", async () => {
  await i18n.changeLanguage("pt-BR");
  const calls = installation({
    [`POST /api/me/claude-code/${ACCOUNT.id}/login`]: {
      login: {
        id: "22222222-2222-4222-8222-222222222222",
        accountId: ACCOUNT.id,
        url: "https://claude.ai/oauth/authorize?state=from-the-cli",
        status: "authorize",
        expiresAt: "2099-01-01T00:00:00.000Z",
        error: null,
      },
    },
    [`POST /api/me/claude-code/${ACCOUNT.id}/login/22222222-2222-4222-8222-222222222222/code`]:
      { submitted: true },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  // CEO, 14/11: connecting a plan is only authorizing it. The account waiting to be connected is
  // signed in as the screen opens: no name, no Add, no Connect.
  const link = await view.findByRole("link", {
    name: /Autorizar no Claude/,
  });
  expect(calls.some((call) => call.path.endsWith(`/${ACCOUNT.id}/login`))).toBe(
    true,
  );
  expect(link.getAttribute("href")).toBe(
    "https://claude.ai/oauth/authorize?state=from-the-cli",
  );
  await userEvent.type(
    view.getByLabelText("Cole o código que apareceu"),
    "alice-code#state",
  );
  fireEvent.click(view.getByRole("button", { name: "Enviar código" }));
  await waitFor(() =>
    expect(calls.find((call) => call.path.endsWith("/code"))?.body).toEqual({
      code: "alice-code#state",
    }),
  );
  expect(view.container.textContent).not.toContain("alice-code#state");
});

test("a connected account shows its plan usage, and disconnecting keeps it listed", async () => {
  await i18n.changeLanguage("pt-BR");
  const calls = installation({
    "GET /api/me/claude-code": {
      accounts: [{ ...ACCOUNT, connected: true, email: "claude@example.com" }],
      installed: true,
      executable: "/usr/local/bin/claude",
    },
    [`POST /api/me/claude-code/${ACCOUNT.id}/logout`]: { connected: false },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  await view.findByText("Funcionando");
  await view.findByText("claude@example.com");
  // The usage the screen used to say it could not read is read through the CLI's own folder. The
  // label may repeat across accounts; the percentage is what matters. USAGE-UI: the drawing says
  // what is LEFT, and the server sent 9 % and 29 % used.
  await waitFor(() =>
    expect(view.container.textContent).toContain("91% restante"),
  );
  expect(view.container.textContent).toContain("71% restante");
  fireEvent.click(
    view.getByRole("button", {
      name: /More actions for|Mais ações de/,
    }),
  );
  fireEvent.click(await view.findByRole("menuitem", { name: "Desconectar" }));
  await waitFor(() =>
    expect(
      calls.some(
        (call) => call.method === "POST" && call.path.endsWith("/logout"),
      ),
    ).toBe(true),
  );
});

test("without the CLI the screen says the installation lacks it, and sends nobody to a website", async () => {
  /*
   * THE INSTRUCTION THE CEO REMOVED (#129, 15/11). The old screen said "install it from Anthropic's
   * site and come back" and drew a link. In the product the server runs in a container that installs
   * the CLI itself during the image build (Dockerfile, claude-code-install.sh), and nobody using it
   * has a shell there — so the instruction could not be followed. What remains is the truth about
   * this installation plus the operator's action, and NO external link.
   */
  await i18n.changeLanguage("pt-BR");
  installation({
    "GET /api/me/claude-code": {
      accounts: [],
      installed: false,
      executable: "",
    },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  await view.findByText(/ainda não está pronto neste Turno/);
  // One plain sentence and a retry: nothing about images, servers or who runs them (CEO, 15/11).
  expect(view.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
  expect(view.container.textContent).not.toContain("imagem do servidor");
  // No link, and no word telling the person to install anything themselves.
  expect(view.queryByRole("link")).toBeNull();
  expect(view.container.textContent).not.toContain("Instale pelo site oficial");
});

test("a failed read is its own error, not the 'not installed' state", async () => {
  await i18n.changeLanguage("pt-BR");
  /*
   * #253: the route was missing and answered 404, and the screen said Claude was "not ready" —
   * sending nobody to a fix. A failed read now says what failed and offers the retry, and never
   * claims the CLI is missing.
   */
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "route not mounted" }, { status: 500 }),
    { preconnect: originalFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  await view.findByText(
    "Não foi possível carregar as contas do Claude Code. Tente de novo.",
  );
  expect(view.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
  expect(view.queryByText(/ainda não está pronto neste Turno/)).toBeNull();
});

/** #467: the dialog's rows, the account that was pressed, and the sentence that must not lie. */
const SECOND = {
  ...ACCOUNT,
  id: "33333333-3333-4333-8333-333333333333",
  label: "Claude 2",
};

function listOf(accounts: Record<string, unknown>[]) {
  return { accounts, installed: true, executable: "/usr/local/bin/claude" };
}

test("a row shows the e-mail, one state, and no usage placeholder next to it (#467)", async () => {
  await i18n.changeLanguage("pt-BR");
  installation({
    "GET /api/me/claude-code": listOf([
      { ...ACCOUNT, email: "um@example.com", needsReconnect: true },
      { ...SECOND, email: "dois@example.com", connected: true },
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  await view.findByText("um@example.com");
  await view.findByText("dois@example.com");
  // The label rides on the second line when the e-mail is the name.
  expect(view.container.textContent).toContain("Assinatura · Claude Pessoal");
  expect(view.getAllByText("Precisa reconectar")).toHaveLength(1);
  await view.findByText("Funcionando");
  expect(view.queryByText("Não conectada")).toBeNull();
  // The account that needs reconnecting has no "usage unavailable" beside its state.
  const rows = view.container.querySelectorAll("[data-account-row]");
  expect(rows[0]?.textContent).not.toContain("Uso indisponível");
});

test("an account with no e-mail is named by its label (#467)", async () => {
  installation({ "GET /api/me/claude-code": listOf([ACCOUNT]) });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  await view.findByText("Claude Pessoal");
});

test("Reconnect opens the sign-in of the account that was pressed, not the first one waiting (#467)", async () => {
  const calls = installation({
    "GET /api/me/claude-code": listOf([ACCOUNT, SECOND]),
    [`POST /api/me/claude-code/${SECOND.id}/login`]: {
      login: {
        id: "44444444-4444-4444-8444-444444444444",
        accountId: SECOND.id,
        url: "https://claude.ai/oauth/authorize?state=second",
        status: "authorize",
        expiresAt: "2099-01-01T00:00:00.000Z",
        error: null,
      },
    },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts
        accountId={`claude-code:${SECOND.id}`}
        onAdded={() => {}}
      />
    </QueryClientProvider>,
  );
  await view.findByText(/Autorizar no Claude|Authorize in Claude/);
  const logins = calls.filter(
    (call) => call.method === "POST" && call.path.endsWith("/login"),
  );
  expect(logins.map((call) => call.path)).toEqual([
    `/api/me/claude-code/${SECOND.id}/login`,
  ]);
});

test("'already connected' is never said about an account that needs reconnecting (#467)", async () => {
  await i18n.changeLanguage("pt-BR");
  installation({
    "GET /api/me/claude-code": listOf([ACCOUNT]),
    [`POST /api/me/claude-code/${ACCOUNT.id}/login`]: {
      connected: true,
      login: {
        id: "55555555-5555-4555-8555-555555555555",
        accountId: ACCOUNT.id,
        url: null,
        status: "done",
        expiresAt: "2099-01-01T00:00:00.000Z",
        error: null,
      },
    },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts
        accountId={`claude-code:${ACCOUNT.id}`}
        onAdded={() => {}}
      />
    </QueryClientProvider>,
  );
  await view.findByText(/O Claude não confirmou esta conta/);
  expect(view.queryByText("Esta conta já está conectada.")).toBeNull();
});

test("Refresh usage on a dialog row shows the result or the error as text (#467)", async () => {
  await i18n.changeLanguage("pt-BR");
  installation({
    "GET /api/me/claude-code": listOf([
      { ...ACCOUNT, connected: true, email: "claude@example.com" },
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  await view.findByText("claude@example.com");
  await waitFor(() =>
    expect(view.container.textContent).toContain("91% restante"),
  );
  // Now the read fails: the answer has to appear under the row.
  const before = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/usage")
        ? Response.json(
            { error: "usage_failed", message: "Não foi possível ler o uso." },
            { status: 502 },
          )
        : before(input, init),
    { preconnect: before.preconnect },
  ) as typeof globalThis.fetch;
  fireEvent.click(
    view.getByRole("button", { name: /More actions for|Mais ações de/ }),
  );
  fireEvent.click(await view.findByRole("menuitem", { name: "Atualizar uso" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe("Não foi possível ler o uso.");
});

test("the reason the server sends as a code is said in the screen's language (#467)", async () => {
  for (const [language, sentence] of [
    [
      "en",
      "This account's sign-in is empty. Use Reconnect to sign in to Claude again.",
    ],
    [
      "pt-BR",
      "O login desta conta ficou vazio. Use Reconectar para entrar de novo no Claude.",
    ],
  ] as const) {
    await i18n.changeLanguage(language);
    installation({
      "GET /api/me/claude-code": listOf([
        {
          ...ACCOUNT,
          email: "um@example.com",
          needsReconnect: true,
          reconnectReason: "credentials_empty",
        },
      ]),
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ClaudeCodeAccounts onAdded={() => {}} />
      </QueryClientProvider>,
    );
    await view.findByText(sentence);
    // The code itself is never on screen.
    expect(view.container.textContent).not.toContain("credentials_empty");
    cleanup();
    queryClient.clear();
  }
});

test("Refresh usage with a reading code says try again and does not ask to reconnect (#467)", async () => {
  await i18n.changeLanguage("en");
  installation({
    "GET /api/me/claude-code": listOf([
      { ...ACCOUNT, connected: true, email: "claude@example.com" },
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={() => {}} />
    </QueryClientProvider>,
  );
  await view.findByText("claude@example.com");
  await waitFor(() => expect(view.container.textContent).toContain("91% left"));
  const before = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/usage")
        ? Response.json({
            usage: {
              plan: null,
              windows: [],
              details: [],
              unavailableReason: "read_timeout",
            },
          })
        : before(input, init),
    { preconnect: before.preconnect },
  ) as typeof globalThis.fetch;
  fireEvent.click(
    view.getByRole("button", { name: /More actions for|Mais ações de/ }),
  );
  fireEvent.click(await view.findByRole("menuitem", { name: "Refresh usage" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    "Claude took too long to answer. Try Refresh usage again.",
  );
  expect(alert.textContent).not.toContain("Reconnect");
});

test("no name to type: the fallback is one sign-in button, and nothing is 'added' before Claude confirms (CEO, 13/12)", async () => {
  await i18n.changeLanguage("pt-BR");
  const calls = installation();
  const added: string[] = [];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts onAdded={(label) => added.push(label)} />
    </QueryClientProvider>,
  );
  await view.findByText("Claude Pessoal");
  expect(view.queryByLabelText("Nome da conta")).toBeNull();
  expect(view.queryByRole("textbox")).toBeNull();
  const button = await view.findByRole("button", {
    name: "Entrar com outra conta do Claude",
  });
  const before = calls.filter((call) => call.path.endsWith("/login")).length;
  fireEvent.click(button);
  await waitFor(() =>
    expect(
      calls.filter((call) => call.path.endsWith("/login")).length,
    ).toBeGreaterThan(before),
  );
  // The waiting account is signed in, not a second empty one made.
  expect(
    calls.some(
      (call) => call.method === "POST" && call.path === "/api/me/claude-code",
    ),
  ).toBe(false);
  expect(added).toEqual([]);
});
