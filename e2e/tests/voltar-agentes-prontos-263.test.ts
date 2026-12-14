/**
 * #263 — the trail from a ready-made agent goes back to the ready tab, not to the default one.
 *
 * The page publishes its own trail ("Agentes prontos › <agent>") with `?tab=ready`, but the top bar
 * used the route's static crumb ("Agentes") whenever one existed, and that link had no search. The
 * test opens the ready tab, opens a template and follows the first trail link; on the base it lands
 * on `/bots` with no `tab`, and with the fix it returns to `/bots?tab=ready`.
 *
 * Run:
 *   scripts/verify-e2e.sh voltar-agentes-prontos-263
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;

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

async function pageWith(locale: "pt-BR" | "en"): Promise<{
  context: BrowserContext;
  page: Page;
}> {
  const context = await browser.newContext({
    viewport: e2eConfig.desktop,
    storageState: adminState,
  });
  await context.addInitScript((value) => {
    localStorage.setItem("openbot.locale", value);
    localStorage.setItem("openbot.theme", "light");
  }, locale);
  return { context, page: await context.newPage() };
}

test("the trail from a ready agent returns to the ready tab", async () => {
  const { context, page } = await pageWith("pt-BR");
  try {
    await page.goto(`${BASE}/bots?tab=ready`, {
      waitUntil: "domcontentloaded",
    });
    const gallery = page.locator(
      'section[aria-labelledby="ready-agents-heading"]',
    );
    await gallery.waitFor({ state: "visible", timeout: 30_000 });
    const card = gallery.locator("article").first();
    await card.waitFor({ state: "visible", timeout: 30_000 });
    await card.getByRole("link").first().click();
    await page.waitForURL(/\/bots\/ready\//, { timeout: 30_000 });

    const trail = page.locator('[data-slot="page-trail"]');
    await trail.waitFor({ state: "visible", timeout: 20_000 });
    const parent = trail.getByRole("link").first();
    expect(await parent.textContent()).toContain("Agentes prontos");
    await parent.click();
    await page.waitForURL(/\/bots(\?|$)/, { timeout: 20_000 });
    expect(new URL(page.url()).searchParams.get("tab")).toBe("ready");
  } finally {
    await context.close();
  }
}, 180000);
