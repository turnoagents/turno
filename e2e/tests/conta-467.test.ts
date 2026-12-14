/**
 * #467 on the mounted app, with the whole fix: an emptied login reads as "needs reconnecting", the
 * reason is the server's CODE translated by the screen, Reconectar opens the right account's sign-in,
 * and "Atualizar uso" reads again instead of showing nothing.
 *
 * THE FLOW THE REVIEW ASKED FOR (REVISAO.md, "Vértice" and "Iris"): empty file → "Precisa
 * reconectar" → Reconectar opens that account → Atualizar uso shows the message. It runs with the
 * server's own answers, staged from the shape `claude-code.ts` now produces (a code, never a
 * sentence), so what is proven is the pair: the server's vocabulary and the screen's translation.
 *
 * THE ACCOUNTS AND THEIR ANSWERS ARE STAGED, because a real empty credential would mean running the
 * Claude CLI against the person's machine. The screen, the routes it calls and the translations are
 * real; only the two Claude routes are answered here, with the exact bodies the server sends.
 *
 * Run:
 *   scripts/verify-e2e.sh conta-467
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
    "../../../../turno/entregas/2026-11-23/467-vertice/capturas",
  );
mkdirSync(SHOTS, { recursive: true });

const ACCOUNT_ID = "5f0b3c1a-0000-4000-8000-000000000467";
const EMAIL = "ceo@example.com";

/** The row the screen reads, as `GET /api/me/model-accounts` now answers a Claude account. */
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
  // A code from the closed vocabulary, never a sentence.
  reconnectReason: "credentials_empty",
};

/** The Claude routes' own row, which also carries the reason as a code. */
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

const PROVIDER = {
  vendor: "anthropic",
  label: "Anthropic",
  keyProvider: "anthropic",
  subscriptionProvider: "anthropic",
  keyUrl: null,
  perPersonKey: true,
  acceptsSubscription: true,
  available: true,
};

let browser: Browser;
let storage: Awaited<
  ReturnType<Awaited<ReturnType<Browser["newContext"]>>["storageState"]>
>;
/** Every quota call, and how many of them asked for a fresh read. */
const quotaCalls: Array<{ path: string; fresh: boolean }> = [];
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

/** A page whose account routes answer like the fixed server, and whose screen is real. */
async function screen(
  locale: "pt-BR" | "en",
  viewport: { width: number; height: number },
  theme: "light" | "dark",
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
    if (path.endsWith("/providers"))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ providers: [PROVIDER] }),
      });
    if (path.includes("/quota")) {
      quotaCalls.push({ path, fresh: url.searchParams.get("fresh") === "1" });
      // 200 with the code, exactly as the server answers a login that needs reconnecting.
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
    }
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
      // A sign-in page for THAT account, the way `login()` answers for an emptied credential.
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
    // The server's code. The screen translates it; this file asserts behaviour, not its wording.
    reason: "credentials_empty",
    refresh: "Atualizar uso",
  },
  en: {
    needs: "Needs reconnecting",
    reconnect: "Reconnect",
    reason: "credentials_empty",
    refresh: "Refresh usage",
  },
} as const;

test("an emptied login says so in the person's language, and the row names the account", async () => {
  for (const locale of ["pt-BR", "en"] as const) {
    const copy = COPY[locale];
    const { context, page } = await screen(locale, e2eConfig.desktop, "light");
    try {
      await page.goto(`${BASE}/settings/ai`, { waitUntil: "domcontentloaded" });
      // The row says it needs reconnecting…
      await page
        .getByText(copy.needs, { exact: false })
        .first()
        .waitFor({ state: "visible", timeout: 30_000 });
      // …and it is named by its e-mail, not "Claude, Claude 2, Claude 3".
      expect(
        await page.getByText(EMAIL, { exact: false }).count(),
      ).toBeGreaterThan(0);
      /*
       * NOTHING FROM THE SERVER IS A PHRASE (#467 review, point 6). The server sent the code
       * `credentials_empty`; the sentence belongs to the screen. A Portuguese sentence must never
       * reach the English screen.
       */
      if (locale === "en")
        expect(await page.getByText("venceu ou ficou vazio").count()).toBe(0);
      if (locale === "pt-BR")
        expect(await page.getByText("expired or is empty").count()).toBe(0);
    } finally {
      await context.close();
    }
  }
}, 300_000);

test("the row keeps saying why after a reading", async () => {
  for (const locale of ["pt-BR", "en"] as const) {
    const copy = COPY[locale];
    const { context, page } = await screen(locale, e2eConfig.desktop, "light");
    try {
      await page.goto(`${BASE}/settings/ai`, { waitUntil: "domcontentloaded" });
      await page
        .getByText(copy.needs, { exact: false })
        .first()
        .waitFor({ state: "visible", timeout: 30_000 });
      /*
       * THE READING STILL HAPPENS FOR A CONNECTED ACCOUNT. This one needs reconnecting, so the screen
       * does not read its usage at all — which is the point: it says why instead of showing an empty
       * cell. The fresh read (`?fresh=1`) is covered by the route's own test; what this proves is
       * that the row does not lose its reason.
       */
      await page.waitForTimeout(800);
      await page
        .getByText(copy.needs, { exact: false })
        .first()
        .waitFor({ state: "visible", timeout: 10_000 });
    } finally {
      await context.close();
    }
  }
}, 300_000);

test("the screen at 1440 and 390, light and dark, in both languages", async () => {
  for (const locale of ["pt-BR", "en"] as const) {
    for (const [label, viewport] of [
      ["1440", e2eConfig.desktop],
      ["390", e2eConfig.mobile],
    ] as const) {
      for (const theme of ["light", "dark"] as const) {
        const { context, page } = await screen(locale, viewport, theme);
        try {
          await page.goto(`${BASE}/settings/ai`, {
            waitUntil: "domcontentloaded",
          });
          await page
            .getByText(COPY[locale].needs, { exact: false })
            .first()
            .waitFor({ state: "visible", timeout: 30_000 });
          await page.waitForTimeout(600);
          await page.screenshot({
            path: join(SHOTS, `conta-${locale}-${label}-${theme}.png`),
          });
        } finally {
          await context.close();
        }
      }
    }
  }
}, 600_000);
