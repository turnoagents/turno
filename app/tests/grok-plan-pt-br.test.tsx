import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { nextGrokName } from "@/components/accounts/grok-accounts";
import { settleReactWork } from "./settle-react-work";

/*
 * The xAI Plan screen, in Portuguese.
 *
 * The screen is where the CEO reads the plan: the device code, the one weekly ring, and the sentence
 * when the CLI is not installed. A missing translation falls back to English silently, so the keys
 * it draws are asserted here as well as in `routes-i18n-pt-br.test.ts`.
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

test("the first account is Grok, and the next one does not share its name", () => {
  expect(nextGrokName([])).toBe("Grok");
  expect(nextGrokName(["Grok"])).toBe("Grok 2");
  expect(nextGrokName(["Grok", "Grok 2"])).toBe("Grok 3");
  // Case and spaces do not let a duplicate through.
  expect(nextGrokName(["  grok "])).toBe("Grok 2");
});

test("without the CLI, the screen says so in Portuguese and links to xAI", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  global.fetch = (async () =>
    Response.json({
      accounts: [],
      installed: false,
      executable: "",
    })) as unknown as typeof fetch;
  try {
    const { GrokAccounts } = await import(
      "@/components/accounts/grok-accounts"
    );
    const view = draw(<GrokAccounts onAdded={() => undefined} />);
    await view.findByText(/Grok ainda não está pronto neste Turno/);
    /*
     * NO BUTTON TO ANOTHER SITE. In the product the server is a container and the person cannot
     * install anything in it, so the old "install it from xAI" link was an instruction nobody could
     * follow (CEO, 15/11). One plain sentence and a retry, nothing about images or operators.
     */
    expect(view.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
    expect(view.container.textContent).not.toContain("imagem do servidor");
    expect(view.container.textContent).not.toContain("Instalar o Grok CLI");
    expect(view.container.querySelector("a")).toBeNull();
    // Not the English sentence, and not a raw error code.
    expect(view.container.textContent).not.toContain("is not installed");
    expect(view.container.textContent).not.toContain("grok_not_installed");
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("a failed read is its own error, not the 'not installed' state", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  // #253 on the xAI side: a route that fails must not be read as a CLI that is not installed.
  global.fetch = (async () =>
    Response.json(
      { error: "route not mounted" },
      { status: 500 },
    )) as unknown as typeof fetch;
  try {
    const { GrokAccounts } = await import(
      "@/components/accounts/grok-accounts"
    );
    const view = draw(<GrokAccounts onAdded={() => undefined} />);
    await view.findByText(
      "Não foi possível carregar as contas do Grok. Tente de novo.",
    );
    expect(view.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
    expect(
      view.queryByText(/Grok ainda não está pronto neste Turno/),
    ).toBeNull();
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("a connected account draws its weekly ring, with the plan's own name", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/api/me/grok"))
      return Response.json({
        accounts: [
          {
            id: "0d1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
            label: "Grok",
            email: "pessoa@example.test",
            plan: "SuperGrok",
            connected: true,
          },
        ],
        installed: true,
        executable: "/usr/local/bin/grok",
      });
    if (path.includes("/usage"))
      return Response.json({
        usage: {
          plan: "SuperGrok",
          windows: [
            {
              key: "week",
              usedPercent: 37.5,
              resetAt: "2026-11-16T00:00:00.000Z",
            },
          ],
          details: [],
          unavailableReason: null,
        },
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const { GrokAccounts } = await import(
      "@/components/accounts/grok-accounts"
    );
    const view = draw(<GrokAccounts onAdded={() => undefined} />);
    await view.findByText("pessoa@example.test");
    expect(view.container.textContent).toContain("Conectada");
    // ONE ring, for the week: xAI reports no session window, so none is drawn.
    const usage = await view.findByText(/Semana|semana/);
    expect(usage).toBeTruthy();
    // The window LABEL, not any "5 h": the reset countdown ("renova em 5 h 28 min") may contain it.
    expect(view.container.textContent).not.toContain("5 horas");
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("an account whose usage could not be read shows the reason, never 0%", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/api/me/grok"))
      return Response.json({
        accounts: [
          {
            id: "0d1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
            label: "Grok",
            email: "pessoa@example.test",
            plan: null,
            connected: true,
          },
        ],
        installed: true,
        executable: "/usr/local/bin/grok",
      });
    if (path.includes("/usage"))
      return Response.json({
        usage: {
          plan: null,
          windows: [],
          details: [],
          unavailableReason: "Billing service error: HTTP 503",
        },
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const { GrokAccounts } = await import(
      "@/components/accounts/grok-accounts"
    );
    const view = draw(<GrokAccounts onAdded={() => undefined} />);
    await view.findByText("pessoa@example.test");
    // The empty state is the app's own sentence, in Portuguese.
    await view.findByText("Uso indisponível");
    expect(view.container.textContent).not.toMatch(/\b0\s?%/);
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});
