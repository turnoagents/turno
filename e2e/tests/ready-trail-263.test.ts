/**
 * #263 — the trail of a ready-made agent returns to the ready tab, with its area and search.
 *
 * The card carries the origin in the URL, the ready page reads it, and the trail's parent link puts
 * it back on `/bots`. On the old code the card dropped everything but the template id, so the trail
 * went to the default tab.
 *
 * Run:
 *   scripts/verify-e2e.sh ready-trail-263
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
}, 120000);

async function pageFor(): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: e2eConfig.desktop,
    storageState: adminState,
  });
  const page = await context.newPage();
  return { context, page };
}

test("the trail returns to the ready tab with area and search", async () => {
  const { context, page } = await pageFor();
  try {
    await page.goto(`${BASE}/bots?tab=ready&area=sales&q=Comercial`, {
      waitUntil: "domcontentloaded",
    });
    const card = page.locator('a[href*="/bots/ready/comercial"]').first();
    await card.waitFor({ state: "visible", timeout: 60_000 });
    const cardHref = await card.getAttribute("href");
    expect(cardHref).toContain("tab=ready");
    expect(cardHref).toContain("area=sales");
    expect(cardHref).toContain("q=Comercial");

    await card.click();
    await page.waitForURL(/\/bots\/ready\/comercial/, { timeout: 30_000 });
    const trail = page.locator('[data-slot="page-trail"]');
    const back = trail.getByRole("link", {
      name: /Agentes prontos|Ready-made/,
    });
    await back.waitFor({ state: "visible", timeout: 30_000 });
    const backHref = await back.getAttribute("href");
    expect(backHref).toContain("tab=ready");
    expect(backHref).toContain("area=sales");
    expect(backHref).toContain("q=Comercial");

    await back.click();
    await page.waitForURL(/\/bots\?/, { timeout: 30_000 });
    expect(page.url()).toContain("tab=ready");
    expect(page.url()).toContain("area=sales");
    expect(page.url()).toContain("q=Comercial");
    expect(
      await page.getByPlaceholder("Buscar agentes ou apps").inputValue(),
    ).toBe("Comercial");
    // A search deliberately leaves no area tab selected; clearing it shows the area that came back.
    await page.getByPlaceholder("Buscar agentes ou apps").fill("");
    /*
     * The page has two tab strips: the app's own tabs and the gallery's areas. This question is
     * about the area, so it is asked inside the gallery's section (#512).
     */
    const selectedTab = page
      .locator('section[aria-labelledby="ready-agents-heading"]')
      .getByRole("tab", { selected: true });
    expect(await selectedTab.textContent()).toBe("Vendas");
  } finally {
    await context.close();
  }
}, 180000);
