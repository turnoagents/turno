/**
 * #467, the open edge: the providers route fails and the Claude row still has a way out.
 *
 * THE PERSON'S DEAD END. `provider` comes from `GET /api/me/model-accounts/providers`. With that
 * route answering 502 it was null, and the row said "Use Reconnect" over no button at all, because
 * the button is built from the provider. Everything else here is real — the screen, the routes, the
 * translations — and only two things are staged: the Claude routes answer with the shapes the
 * server sends, and the providers route is the one that fails.
 *
 * WHAT THIS PROVES: the button exists, it opens the sign-in of THAT account, the error notice stays
 * on the screen, and the card names the provider instead of printing "anthropic".
 *
 * Run:
 *   scripts/verify-e2e.sh conta-467-sem-lista
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const SHOTS =
  process.env.CAPTURAS_467 ??
  resolve(
    import.meta.dir,
    "../../../../turno/entregas/2026-11-23/467-prisma-v3/capturas",
  );
mkdirSync(SHOTS, { recursive: true });

const ACCOUNT_ID = "5f0b3c1a-0000-4000-8000-000000000467";
const EMAIL = "ceo@example.com";

const LISTED = {
  id: `claude-code:${ACCOUNT_ID}`,
  provider: "claude-code",
  vendor: "anthropic",
  label: EMAIL,
  kind: "subscription",
  priority: 1,
  status: "invalid",
  pausedUntil: null,
  lastError: "not_logged_in",
  accountIdentifier: EMAIL,
  createdAt: new Date().toISOString(),
  needsReconnect: true,
  reconnectReason: "credentials_empty",
};

const CLAUDE_ACCOUNT = {
  id: ACCOUNT_ID,
  label: "Claude",
  email: EMAIL,
  plan: null,
  connected: false,
  needsReconnect: true,
  reconnectReason: "credentials_empty",
  createdAt: new Date().toISOString(),
};

let browser: Browser;
let storage: Awaited<
  ReturnType<Awaited<ReturnType<Browser["newContext"]>>["storageState"]>
>;
/** Every login call, with the account it named. */
const loginCalls: string[] = [];

beforeAll(async () => {
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: e2eConfig.desktop,
    baseURL: BASE,
  });
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  storage = await context.storageState();
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

/**
 * A page whose providers route is down and whose accounts are the server's own shapes.
 *
 * `providersBroken` is the whole point: false keeps the route healthy, so the same spec proves the
 * list changing nothing when it answers.
 */
async function screen(
  locale: "pt-BR" | "en",
  viewport: { width: number; height: number },
  theme: "light" | "dark",
  providersBroken: boolean,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport,
    colorScheme: theme,
    storageState: storage,
  });
  await context.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot.theme", theme);
    },
    { locale, theme },
  );

  await context.route("**/api/me/model-accounts**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/providers")) {
      if (providersBroken)
        return route.fulfill({
          status: 502,
          contentType: "application/json",
          body: JSON.stringify({
            error: "providers_unavailable",
            message:
              "Não foi possível carregar a lista de provedores de IA. Tente novamente.",
          }),
        });
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          providers: [
            {
              vendor: "anthropic",
              label: "Anthropic",
              keyProvider: "anthropic",
              subscriptionProvider: "anthropic",
              keyUrl: null,
              perPersonKey: true,
              acceptsSubscription: true,
              available: true,
            },
          ],
        }),
      });
    }
    if (path.includes("/quota"))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          refreshed: true,
          quota: {
            accountId: `claude-code:${ACCOUNT_ID}`,
            provider: "claude-code",
            plan: null,
            windows: [],
            fetchedAt: new Date().toISOString(),
            stale: false,
            unavailableReason: "credentials_empty",
            needsReconnect: true,
          },
        }),
      });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ accounts: [LISTED], strategies: {} }),
    });
  });

  await context.route("**/api/me/claude-code**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/login")) {
      const accountId = path.split("/").at(-2) ?? "";
      loginCalls.push(accountId);
      return route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          login: {
            id: ACCOUNT_ID,
            accountId,
            url: "https://claude.ai/oauth/authorize?code=true&client_id=test",
            status: "authorize",
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
            error: null,
          },
        }),
      });
    }
    if (path.includes("/usage"))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          usage: {
            plan: null,
            source: "oauth_usage_api",
            windows: [],
            details: [],
            unavailableReason: "credentials_empty",
            needsReconnect: true,
          },
        }),
      });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        accounts: [CLAUDE_ACCOUNT],
        installed: true,
        executable: "/usr/local/bin/claude",
      }),
    });
  });

  return { context, page: await context.newPage() };
}

const COPY = {
  "pt-BR": {
    needs: "Precisa reconectar",
    reconnect: "Reconectar",
    paste: "Cole o código que apareceu",
    notice: "Não foi possível carregar a lista de provedores de IA",
  },
  en: {
    needs: "Needs reconnecting",
    reconnect: "Reconnect",
    paste: "Paste the code shown",
    notice: "Couldn't load the list of AI providers",
  },
} as const;

test("with the providers route down, the row still reconnects the right account", async () => {
  for (const locale of ["pt-BR", "en"] as const) {
    const copy = COPY[locale];
    const { context, page } = await screen(
      locale,
      e2eConfig.desktop,
      "light",
      true,
    );
    try {
      await page.goto(`${BASE}/settings/ai`, { waitUntil: "domcontentloaded" });
      await page
        .getByText(copy.needs, { exact: false })
        .first()
        .waitFor({ timeout: 30_000 });
      // The notice that something is wrong is still there, and it is not the only way out.
      expect(await page.getByText(copy.notice).count()).toBeGreaterThan(0);
      // The action the screen tells the person to take exists now.
      const reconnect = page
        .getByRole("button", { name: copy.reconnect, exact: true })
        .first();
      await reconnect.waitFor({ timeout: 10_000 });
      const before = loginCalls.length;
      await reconnect.click();
      // It opens the sign-in of THAT account: the code field the real screen shows.
      await page.getByLabel(copy.paste).waitFor({ timeout: 20_000 });
      const opened = loginCalls.slice(before);
      expect(opened.length).toBe(1);
      expect(opened[0]).toBe(ACCOUNT_ID);
    } finally {
      await context.close();
    }
  }
}, 400_000);

test("the screen without the list, in the whole grid", async () => {
  const shots: string[] = [];
  for (const locale of ["pt-BR", "en"] as const) {
    for (const [label, viewport] of [
      ["1440", e2eConfig.desktop],
      ["390", e2eConfig.mobile],
    ] as const) {
      for (const theme of ["light", "dark"] as const) {
        const { context, page } = await screen(locale, viewport, theme, true);
        try {
          await page.goto(`${BASE}/settings/ai`, {
            waitUntil: "domcontentloaded",
          });
          await page
            .getByText(COPY[locale].needs, { exact: false })
            .first()
            .waitFor({ timeout: 30_000 });
          // The button, before the shot: a picture of a dead end proves nothing.
          await page
            .getByRole("button", { name: COPY[locale].reconnect, exact: true })
            .first()
            .waitFor({ timeout: 10_000 });
          // And the card names the provider, not the vendor id.
          const said = await page.locator("main").innerText();
          expect(said).not.toContain("anthropic\n1 account");
          await page.waitForTimeout(400);
          const file = `sem-lista-${locale}-${label}-${theme}.png`;
          await page.screenshot({ path: join(SHOTS, file) });
          shots.push(file);
        } finally {
          await context.close();
        }
      }
    }
  }
  expect(shots).toHaveLength(8);
}, 600_000);

test("with the list working, nothing changes", async () => {
  const { context, page } = await screen(
    "pt-BR",
    e2eConfig.desktop,
    "light",
    false,
  );
  try {
    await page.goto(`${BASE}/settings/ai`, { waitUntil: "domcontentloaded" });
    await page
      .getByText(COPY["pt-BR"].needs, { exact: false })
      .first()
      .waitFor({ timeout: 30_000 });
    // No error notice, and the same button from the server's own provider.
    expect(await page.getByText(COPY["pt-BR"].notice).count()).toBe(0);
    const reconnect = page.getByRole("button", {
      name: COPY["pt-BR"].reconnect,
      exact: true,
    });
    await reconnect.first().waitFor({ timeout: 10_000 });
    const before = loginCalls.length;
    await reconnect.first().click();
    await page.getByLabel(COPY["pt-BR"].paste).waitFor({ timeout: 20_000 });
    expect(loginCalls.slice(before)).toEqual([ACCOUNT_ID]);
  } finally {
    await context.close();
  }
}, 400_000);
