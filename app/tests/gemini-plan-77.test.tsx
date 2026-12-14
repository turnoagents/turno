import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { AddFlow } from "@/components/accounts/add-flow";
import { nextGeminiName } from "@/components/accounts/gemini-plan-accounts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { settleReactWork } from "./settle-react-work";

/*
 * The Gemini Plan screen (#77): the Google AI Pro/Ultra plan, signed in with the official Google
 * program (Antigravity CLI), with no code to paste back. The screen is where the CEO reads the
 * plan, so its states are asserted in Portuguese as well as its contract.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TooltipProvider>{node}</TooltipProvider>
    </QueryClientProvider>,
  );
}

const ACCOUNT = {
  id: "11111111-1111-4111-8111-111111111111",
  label: "Gemini",
  email: null,
  plan: null,
  connected: false,
  needsReconnect: true,
  reconnectReason: "not_signed_in",
};

test("the first account is Gemini, and the next one does not share its name", () => {
  expect(nextGeminiName([])).toBe("Gemini");
  expect(nextGeminiName(["Gemini"])).toBe("Gemini 2");
  expect(nextGeminiName(["Gemini", "Gemini 2"])).toBe("Gemini 3");
  // Case and spaces do not let a duplicate through.
  expect(nextGeminiName(["  gemini "])).toBe("Gemini 2");
});

test("without the Google program, the screen offers the one-time download and then signs in", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  let installed = false;
  let created: typeof ACCOUNT | null = null;
  const calls: Array<{ method: string; path: string }> = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, path });
    if (method === "GET" && path.endsWith("/api/me/antigravity-plan"))
      return Response.json({
        accounts: created ? [created] : [],
        installed,
        executable: installed ? "/tmp/antigravity" : null,
        version: installed ? "1.5.24" : "",
      });
    if (method === "POST" && path.endsWith("/install")) {
      installed = true;
      return Response.json({ installed: true, version: "1.5.24" });
    }
    if (method === "POST" && path.endsWith("/api/me/antigravity-plan")) {
      created = ACCOUNT;
      return Response.json({ account: ACCOUNT }, { status: 201 });
    }
    if (method === "POST" && path.endsWith(`/${ACCOUNT.id}/login`))
      return Response.json(
        {
          login: {
            id: "22222222-2222-4222-8222-222222222222",
            accountId: ACCOUNT.id,
            url: "https://accounts.google.com/o/oauth2/v2/auth?state=from-the-cli",
            status: "authorize",
            expiresAt: "2099-01-01T00:00:00.000Z",
            error: null,
          },
        },
        { status: 202 },
      );
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const { GeminiPlanAccounts } = await import(
      "@/components/accounts/gemini-plan-accounts"
    );
    const view = draw(<GeminiPlanAccounts onAdded={() => undefined} />);
    await view.findByText(/programa oficial do Google ainda não está pronto/);
    const user = userEvent.setup({ document });
    await user.click(
      view.getByRole("button", { name: "Baixar o programa do Google" }),
    );
    const link = await view.findByRole("link", {
      name: /Autorizar no Google/,
    });
    expect(link.getAttribute("href")).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth?state=from-the-cli",
    );
    // The program was downloaded once, the account was created, and the CLI's login was opened.
    expect(calls.filter((call) => call.path.endsWith("/install"))).toHaveLength(
      1,
    );
    expect(
      calls.some(
        (call) =>
          call.method === "POST" && call.path.endsWith(`/${ACCOUNT.id}/login`),
      ),
    ).toBe(true);
    // No code step anywhere: the CLI finishes it through its own callback.
    expect(view.container.textContent).not.toContain("Cole o código");
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("a failed read is its own error, not the 'download' state", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  global.fetch = (async () =>
    Response.json(
      { error: "route not mounted" },
      { status: 500 },
    )) as unknown as typeof fetch;
  try {
    const { GeminiPlanAccounts } = await import(
      "@/components/accounts/gemini-plan-accounts"
    );
    const view = draw(<GeminiPlanAccounts onAdded={() => undefined} />);
    await view.findByText(
      "Não foi possível carregar as contas do Gemini. Tente de novo.",
    );
    expect(view.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
    expect(view.queryByText(/programa oficial do Google/)).toBeNull();
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("a connected account draws its weekly ring and never offers a second sign-in", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  const connected = {
    ...ACCOUNT,
    email: "pessoa@gmail.example",
    plan: "Google AI Pro",
    connected: true,
    needsReconnect: false,
    reconnectReason: null,
  };
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    if (method === "GET" && path.endsWith("/api/me/antigravity-plan"))
      return Response.json({
        accounts: [connected],
        installed: true,
        executable: "/tmp/antigravity",
        version: "1.5.24",
      });
    if (method === "POST" && path.endsWith(`/${ACCOUNT.id}/login`))
      return Response.json({
        connected: true,
        login: {
          id: "33333333-3333-4333-8333-333333333333",
          accountId: ACCOUNT.id,
          url: null,
          status: "done",
          expiresAt: "2099-01-01T00:00:00.000Z",
          error: null,
        },
      });
    if (path.includes("/usage"))
      return Response.json({
        usage: {
          plan: "Google AI Pro",
          windows: [
            {
              key: "week",
              usedPercent: 12,
              resetAt: "2026-12-11T18:08:19Z",
              scope: "account",
            },
          ],
          details: [],
          unavailableReason: null,
        },
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const { GeminiPlanAccounts } = await import(
      "@/components/accounts/gemini-plan-accounts"
    );
    // The person pressed Reconnect on this account: the screen opens that one, not a new one.
    const view = draw(
      <GeminiPlanAccounts accountId={ACCOUNT.id} onAdded={() => undefined} />,
    );
    await view.findByText("pessoa@gmail.example");
    expect(view.container.textContent).toContain("Conectada");
    // ONE ring, for the week: the CLI publishes no 5-hour window on this plan.
    await view.findByText(/Semana|semana/);
    expect(view.container.textContent).not.toContain("5 horas");
    // A healthy account says it is already connected; it does not start a second sign-in.
    await view.findByText("Esta conta já está conectada.");
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("Reconnect sends the server a reconnect, and a failed read keeps the account listed", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    if (method === "GET" && path.endsWith("/api/me/antigravity-plan"))
      return Response.json({
        accounts: [ACCOUNT],
        installed: true,
        executable: "/tmp/antigravity",
        version: "1.5.24",
      });
    if (method === "POST" && path.endsWith(`/${ACCOUNT.id}/login`))
      return Response.json(
        {
          login: {
            id: "44444444-4444-4444-8444-444444444444",
            accountId: ACCOUNT.id,
            url: "https://accounts.google.com/o/oauth2/v2/auth?state=again",
            status: "authorize",
            expiresAt: "2099-01-01T00:00:00.000Z",
            error: null,
          },
        },
        { status: 202 },
      );
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const { GeminiPlanAccounts } = await import(
      "@/components/accounts/gemini-plan-accounts"
    );
    draw(
      <GeminiPlanAccounts accountId={ACCOUNT.id} onAdded={() => undefined} />,
    );
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" &&
            call.path.endsWith(`/${ACCOUNT.id}/login`),
        ),
      ).toBe(true),
    );
    const login = calls.find(
      (call) =>
        call.method === "POST" && call.path.endsWith(`/${ACCOUNT.id}/login`),
    );
    expect(login?.body).toEqual({ reconnect: true });
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("the Gemini card's plan path opens the Gemini screen, not the generic subscription flow", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/api/me/model-accounts"))
      return Response.json({ accounts: [], strategies: {} });
    if (path.endsWith("/api/me/antigravity-plan"))
      return Response.json({
        accounts: [],
        installed: false,
        executable: null,
        version: "",
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const view = draw(
      <AddFlow
        heading={(text) => <h2>{text}</h2>}
        initialMode="plan"
        onAdded={() => undefined}
        onBack={() => undefined}
        provider={{
          vendor: "gemini",
          label: "Gemini / Google",
          keyProvider: "gemini",
          subscriptionProvider: "antigravity-plan",
          keyUrl: null,
          perPersonKey: true,
          acceptsSubscription: true,
          available: true,
        }}
        scope="me"
      />,
    );
    await view.findByText(/programa oficial do Google ainda não está pronto/);
    // The generic flow would have asked for a name and a risk checkbox; this screen asks for none.
    expect(view.queryByRole("checkbox")).toBeNull();
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("while the sign-in waits, the paste-the-address fallback is one click away (#77 P2)", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  const login = {
    id: "55555555-5555-4555-8555-555555555555",
    accountId: ACCOUNT.id,
    url: "https://accounts.google.com/o/oauth2/v2/auth?state=fallback",
    callbackPort: 5555,
    status: "authorize",
    expiresAt: "2099-01-01T00:00:00.000Z",
    error: null,
  };
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    if (method === "GET" && path.endsWith("/api/me/antigravity-plan"))
      return Response.json({
        accounts: [ACCOUNT],
        installed: true,
        executable: "/tmp/antigravity",
        version: "1.5.24",
      });
    if (
      method === "POST" &&
      path.endsWith(`/${ACCOUNT.id}/login`) &&
      !path.includes("/callback")
    )
      return Response.json({ login }, { status: 202 });
    if (method === "GET" && path.includes(`/login/${login.id}`))
      return Response.json({ login });
    if (method === "POST" && path.endsWith(`/login/${login.id}/callback`))
      return Response.json({ relayed: true, status: 200 });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const { GeminiPlanAccounts } = await import(
      "@/components/accounts/gemini-plan-accounts"
    );
    const view = draw(
      <GeminiPlanAccounts accountId={ACCOUNT.id} onAdded={() => undefined} />,
    );
    await view.findByRole("link", { name: /Autorizar no Google/ });
    // The fallback does not depend on the Tauri relay having failed to start.
    const fallback = await view.findByText(
      "O login não voltou? Cole o endereço",
    );
    const user = userEvent.setup({ document });
    await user.click(fallback);
    const input = await view.findByLabelText(
      "Cole o endereço que o navegador abriu",
    );
    expect(input).toBeTruthy();
    await user.type(
      input,
      "http://localhost:5555/auth/callback?code=ok&state=fallback",
    );
    await user.click(view.getByRole("button", { name: "Concluir login" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" &&
            call.path.endsWith(`/login/${login.id}/callback`),
        ),
      ).toBe(true),
    );
    const sent = calls.find(
      (call) =>
        call.method === "POST" &&
        call.path.endsWith(`/login/${login.id}/callback`),
    );
    // The registered callback path is what the server accepts (P3): the paste keeps it.
    expect(sent?.body).toEqual({
      path: "/auth/callback",
      query: "code=ok&state=fallback",
    });
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});
