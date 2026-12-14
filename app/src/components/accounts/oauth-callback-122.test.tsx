import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (typeof globalThis.window === "undefined") {
  GlobalRegistrator.register();
}

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import type { AccountProvider } from "@/lib/accounts/catalogue";
import { ClaudeCodeAccounts } from "./claude-code-accounts";
import {
  looksLikeOAuthCallbackUrl,
  looksLikeOAuthCode,
} from "./oauth-callback-flow";
import { SubscriptionFlow } from "./subscription-flow";

type MockShell = {
  invoke: ReturnType<typeof mock>;
};

const origFetch = globalThis.fetch;

function buildUrl(
  hostParts: string[],
  path: string,
  params?: Record<string, string>,
): string {
  const url = new URL(`https://${hostParts.join(".")}${path}`);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  }
  return url.href;
}

function installTauriShell(
  invokeImpl: (cmd: string, args?: unknown) => Promise<unknown>,
): MockShell {
  const invoke = mock(invokeImpl);
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke,
    transformCallback: () => 0,
  };
  return { invoke };
}

function clearTauriShell() {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
}

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  clearTauriShell();
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  clearTauriShell();
  globalThis.fetch = origFetch;
});

describe("OAuth callback return UI for Claude and ChatGPT (#809)", () => {
  test("Claude with Mac relay: binds relay, shows waiting UI with callbackUrl, switches to code on click, and stops relay on cancel", async () => {
    const shell = installTauriShell(async (cmd) => {
      if (cmd === "start_oauth_callback_relay") return 43210;
      return null;
    });

    const claudeCodeUrl = buildUrl(["claude", "ai"], "/oauth/authorize", {
      mode: "code",
    });
    const claudeCallbackUrl = buildUrl(["claude", "ai"], "/oauth/authorize", {
      redirect_uri: "http://localhost:43210/callback",
      state: "st-1",
    });

    const deletedLogins: string[] = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/api/me/claude-code") && method === "GET") {
          return Response.json({
            installed: true,
            executable: "/usr/local/bin/claude",
            accounts: [
              {
                id: "acc-1",
                label: "Claude",
                email: null,
                organization: null,
                authMethod: null,
                plan: null,
                connected: false,
              },
            ],
          });
        }
        if (
          url.endsWith("/api/me/claude-code/acc-1/login") &&
          method === "POST"
        ) {
          return Response.json(
            {
              login: {
                id: "login-1",
                accountId: "acc-1",
                url: claudeCodeUrl,
                callbackUrl: claudeCallbackUrl,
                callbackPort: 43210,
                status: "authorize",
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
                error: null,
              },
            },
            { status: 202 },
          );
        }
        if (url.includes("/login/login-1") && method === "DELETE") {
          deletedLogins.push(url);
          return Response.json({ cancelled: true });
        }
        return Response.json({
          login: {
            id: "login-1",
            accountId: "acc-1",
            url: claudeCodeUrl,
            callbackPort: 43210,
            status: "authorize",
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            error: null,
          },
        });
      },
    ) as unknown as typeof fetch;

    const view = wrap(<ClaudeCodeAccounts onAdded={() => undefined} />);

    await waitFor(() => {
      expect(
        view.getByText("Waiting for you to authorize in the browser…"),
      ).toBeTruthy();
    });

    const link = view.getByRole("link", { name: /Authorize in Claude/i });
    expect(link.getAttribute("href")).toContain("43210");
    expect(shell.invoke).toHaveBeenCalledWith(
      "start_oauth_callback_relay",
      expect.objectContaining({
        target: "claude",
        port: 43210,
        loginId: "login-1",
        accountId: "acc-1",
        expectedState: "st-1",
      }),
    );

    fireEvent.click(view.getByText("Didn't return automatically? Use a code"));
    await waitFor(() => {
      expect(view.getByLabelText("Paste the code shown")).toBeTruthy();
    });
    const fallbackLink = view.getByRole("link", {
      name: /Authorize in Claude/i,
    });
    expect(fallbackLink.getAttribute("href")).toContain("mode=code");
    expect(shell.invoke).toHaveBeenCalledWith("stop_oauth_callback_relay", {
      loginId: "login-1",
    });

    fireEvent.click(view.getByText("Cancel"));
    await waitFor(() => {
      expect(deletedLogins.length).toBeGreaterThan(0);
    });
  });

  test("Claude without Mac relay falls back directly to code input (pt-BR verified)", async () => {
    await i18n.changeLanguage("pt-BR");
    clearTauriShell();

    const claudeCodeUrl = buildUrl(["claude", "ai"], "/oauth/authorize", {
      mode: "code",
    });
    const claudeCallbackUrl = buildUrl(["claude", "ai"], "/oauth/authorize", {
      redirect_uri: "http://localhost:43210/callback",
      state: "st-2",
    });

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/api/me/claude-code") && method === "GET") {
          return Response.json({
            installed: true,
            executable: "/usr/local/bin/claude",
            accounts: [
              {
                id: "acc-2",
                label: "Claude",
                email: null,
                organization: null,
                authMethod: null,
                plan: null,
                connected: false,
              },
            ],
          });
        }
        if (
          url.endsWith("/api/me/claude-code/acc-2/login") &&
          method === "POST"
        ) {
          return Response.json(
            {
              login: {
                id: "login-2",
                accountId: "acc-2",
                url: claudeCodeUrl,
                callbackUrl: claudeCallbackUrl,
                callbackPort: 43210,
                status: "authorize",
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
                error: null,
              },
            },
            { status: 202 },
          );
        }
        return Response.json({ ok: true });
      },
    ) as unknown as typeof fetch;

    const view = wrap(<ClaudeCodeAccounts onAdded={() => undefined} />);
    await waitFor(() => {
      expect(view.getByLabelText("Cole o código que apareceu")).toBeTruthy();
      expect(view.getByRole("button", { name: "Colar" })).toBeTruthy();
    });
  });

  test("ChatGPT with Mac relay refused (port 1455 busy) automatically falls back to device code", async () => {
    await i18n.changeLanguage("pt-BR");
    installTauriShell(async (cmd) => {
      if (cmd === "start_oauth_callback_relay") {
        throw new Error("Address already in use");
      }
      return null;
    });

    const authUrl = buildUrl(["auth", "openai", "com"], "/oauth/authorize", {
      state: "st-cgpt",
    });
    const deviceUrl = buildUrl(["auth", "openai", "com"], "/codex/device");

    const startBodies: Array<Record<string, unknown>> = [];
    const cancelledIds: string[] = [];

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (
          url.endsWith("/api/me/model-accounts/subscriptions") &&
          method === "POST"
        ) {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<
            string,
            unknown
          >;
          startBodies.push(body);
          if (body.mode === "callback") {
            return Response.json(
              {
                login: {
                  id: "cgpt-cb-1",
                  status: "authorize",
                  url: authUrl,
                  code: null,
                  callbackPort: 1455,
                  expiresAt: new Date(Date.now() + 600_000).toISOString(),
                  error: null,
                },
              },
              { status: 202 },
            );
          }
          return Response.json(
            {
              login: {
                id: "cgpt-dev-2",
                status: "pending",
                url: deviceUrl,
                code: "WXYZ-9876",
                callbackPort: null,
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
                error: null,
              },
            },
            { status: 202 },
          );
        }
        if (url.includes("/subscriptions/cgpt-cb-1") && method === "DELETE") {
          cancelledIds.push("cgpt-cb-1");
          return Response.json({ cancelled: true });
        }
        return Response.json({
          login: {
            id: "cgpt-dev-2",
            status: "pending",
            url: deviceUrl,
            code: "WXYZ-9876",
            callbackPort: null,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            error: null,
          },
        });
      },
    ) as unknown as typeof fetch;

    const provider: AccountProvider = {
      vendor: "openai",
      label: "ChatGPT",
      keyProvider: "openai",
      subscriptionProvider: "openai-codex",
      keyUrl: null,
      perPersonKey: false,
      acceptsSubscription: true,
      available: true,
    };

    const view = wrap(
      <SubscriptionFlow
        defaultName="ChatGPT"
        onAdded={() => undefined}
        onBack={() => undefined}
        provider={provider}
        scope="me"
      />,
    );

    await waitFor(() => {
      expect(view.getByTestId("subscription-code").textContent).toBe(
        "WXYZ-9876",
      );
    });
    expect(startBodies[0]?.mode).toBe("callback");
    expect(startBodies[1]?.mode).toBeUndefined();
    expect(cancelledIds).toContain("cgpt-cb-1");
  });

  test("ChatGPT with Mac relay ready shows pt-BR waiting UI and polls on visibilitychange", async () => {
    await i18n.changeLanguage("pt-BR");
    installTauriShell(async (cmd) => {
      if (cmd === "start_oauth_callback_relay") return 1455;
      return null;
    });

    const authUrl = buildUrl(["auth", "openai", "com"], "/oauth/authorize", {
      state: "st-ok",
    });

    let pollCount = 0;
    const onAdded = mock(() => undefined);

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (
          url.endsWith("/api/me/model-accounts/subscriptions") &&
          method === "POST"
        ) {
          return Response.json(
            {
              login: {
                id: "cgpt-cb-ok",
                status: "authorize",
                url: authUrl,
                code: null,
                callbackPort: 1455,
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
                error: null,
              },
            },
            { status: 202 },
          );
        }
        if (
          url.endsWith("/api/me/model-accounts/subscriptions/cgpt-cb-ok") &&
          method === "GET"
        ) {
          pollCount += 1;
          return Response.json({
            login: {
              id: "cgpt-cb-ok",
              status: "done",
              url: null,
              code: null,
              callbackPort: 1455,
              expiresAt: new Date(Date.now() + 600_000).toISOString(),
              error: null,
            },
          });
        }
        return Response.json({ cancelled: true });
      },
    ) as unknown as typeof fetch;

    const provider: AccountProvider = {
      vendor: "openai",
      label: "ChatGPT",
      keyProvider: "openai",
      subscriptionProvider: "openai-codex",
      keyUrl: null,
      perPersonKey: false,
      acceptsSubscription: true,
      available: true,
    };

    const view = wrap(
      <SubscriptionFlow
        defaultName="ChatGPT"
        onAdded={onAdded}
        onBack={() => undefined}
        provider={provider}
        scope="me"
      />,
    );

    await waitFor(() => {
      expect(
        view.getByText("Esperando você autorizar no navegador…"),
      ).toBeTruthy();
      expect(view.getByText("Não voltou sozinho? Usar um código")).toBeTruthy();
    });

    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => {
      expect(pollCount).toBeGreaterThanOrEqual(1);
      expect(onAdded).toHaveBeenCalledTimes(1);
    });
  });

  test("paste helpers recognize valid Claude codes and Gemini callback URLs", () => {
    expect(looksLikeOAuthCode("abc123def456#state789")).toBe(true);
    expect(looksLikeOAuthCode("short")).toBe(false);
    expect(looksLikeOAuthCode("has spaces inside code")).toBe(false);
    expect(
      looksLikeOAuthCallbackUrl(
        "http://localhost:51121/oauth-callback?code=4/0A&state=xyz",
      ),
    ).toBe(true);
    expect(
      looksLikeOAuthCallbackUrl("http://localhost:51121/oauth-callback"),
    ).toBe(false);
    expect(looksLikeOAuthCallbackUrl("not a url")).toBe(false);
  });
});
