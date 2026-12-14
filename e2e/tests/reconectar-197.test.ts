/**
 * #197 — the reconnect sheet for a Claude account whose vault entry is gone.
 *
 * The account is an Anthropic `api_key` orphan: the row says "Precisa reconectar" and Reconnect must
 * open the sheet straight in the key form, not in the "Como você quer entrar?" choice that a
 * provider offering both a plan and a key would show. A key account opens on the key (#197 P2).
 *
 * The accounts and providers are answered by the test, so it runs without a real vault.
 *
 * Run:
 *   scripts/verify-e2e.sh reconectar-197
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
const SHOTS = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-11-17/197-prisma/capturas",
);
mkdirSync(SHOTS, { recursive: true });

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

const ACCOUNT = {
  id: "5f0b3c1a-0000-4000-8000-000000000001",
  provider: "anthropic",
  vendor: "anthropic",
  label: "Claude",
  kind: "api_key",
  priority: 0,
  status: "reconnect",
  pausedUntil: null,
  lastError: "account_not_found",
  accountIdentifier: null,
};

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();
  await context.close();
}, 120000);
afterAll(async () => {
  await browser?.close();
});

async function screen(
  theme: "light" | "dark",
  viewport: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    storageState: adminState,
  });
  await context.addInitScript((value) => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", value);
  }, theme);
  await context.route("**/api/me/model-accounts**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/providers"))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ providers: [PROVIDER] }),
      });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ accounts: [ACCOUNT], strategies: {} }),
    });
  });
  return { context, page: await context.newPage() };
}

test("the Claude key account reconnects straight into the key form", async () => {
  for (const theme of ["light", "dark"] as const) {
    for (const [label, viewport] of [
      ["1440", e2eConfig.desktop],
      ["390", e2eConfig.mobile],
    ] as const) {
      const { context, page } = await screen(theme, viewport);
      try {
        await page.goto(`${BASE}/settings/ai`, {
          waitUntil: "domcontentloaded",
        });
        await page
          .getByText("Precisa reconectar")
          .first()
          .waitFor({ state: "visible", timeout: 30_000 });
        await page
          .getByRole("button", { name: "Reconectar", exact: true })
          .first()
          .click();
        const sheet = page.getByRole("dialog").last();
        await sheet.waitFor({ state: "visible", timeout: 20_000 });
        await page
          .getByText("Reconectar conta", { exact: true })
          .waitFor({ state: "visible", timeout: 20_000 });
        await page
          .getByText("Pegue uma chave em Claude.", { exact: true })
          .waitFor({ state: "visible", timeout: 20_000 });
        expect(await page.getByText("Como você quer entrar?").count()).toBe(0);
        // The panel fades in; the screenshot is of the panel itself, settled.
        const panel = page.locator('[data-slot="sheet-content"]').last();
        await panel.waitFor({ state: "visible", timeout: 20_000 });
        await page.waitForTimeout(350);
        await panel.evaluate((element) => {
          const sheet = element as HTMLElement;
          sheet.style.opacity = "1";
          sheet.style.transform = "none";
        });
        await panel.screenshot({
          path: join(SHOTS, `folha-claude-${label}-${theme}.png`),
        });
      } finally {
        await context.close();
      }
    }
  }
}, 240000);
