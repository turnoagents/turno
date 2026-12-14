import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * A8 follow-up: the ZoomInfo mark on the Connections screen.
 *
 * ZoomInfo was on the named exception list because nobody had vendored artwork for it, so its row
 * drew a "Z". The mark now exists in `shared/marks`, and this looks at the row in the browser — at
 * 16 px, where the logo either reads or does not — instead of trusting that the file resolves.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = join(
  import.meta.dir,
  "../../../../plataforma-agentes-screenshots/zoominfo-mark-prisma",
);
mkdirSync(SHOTS, { recursive: true });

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

async function connectionsPage(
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
    localStorage.setItem("openbot-theme", value);
  }, theme);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${BASE}/connections`, { waitUntil: "domcontentloaded" });
  return { context, page };
}

/** The ZoomInfo row, found by its own name and not by position in the list. */
async function zoomRow(page: Page) {
  await page
    .getByRole("textbox", { name: "Buscar aplicativos" })
    .fill("ZoomInfo");
  const row = page.getByTestId("catalog-zoominfo-mcp");
  await row.waitFor({ state: "visible", timeout: 60_000 });
  return row;
}

for (const theme of ["light", "dark"] as const) {
  test(`the ZoomInfo row draws the vendor's own mark at 16px, ${theme}`, async () => {
    const { context, page } = await connectionsPage(theme, e2eConfig.desktop);
    try {
      const row = await zoomRow(page);
      const mark = row.locator("img[data-mark]");
      expect(await mark.count()).toBe(1);
      // The name is the row's, and the drawing really decoded: a broken file leaves 0×0.
      let width = 0;
      for (let attempt = 0; attempt < 40 && width === 0; attempt += 1) {
        width = await mark.evaluate((node) =>
          node instanceof HTMLImageElement ? node.naturalWidth : 0,
        );
        if (width === 0) await page.waitForTimeout(250);
      }
      expect(width).toBeGreaterThan(0);
      expect(await mark.getAttribute("data-mark")).toBe("ZoomInfo");
      // The letter that used to sit there is gone.
      expect(await row.locator("span[aria-hidden]").count()).toBe(0);
      await row.screenshot({
        path: join(
          SHOTS,
          `zoominfo-linha-1440-${theme === "light" ? "claro" : "escuro"}.png`,
        ),
      });
      await page.screenshot({
        path: join(
          SHOTS,
          `conexoes-zoom-1440-${theme === "light" ? "claro" : "escuro"}.png`,
        ),
      });
    } finally {
      await context.close();
    }
  }, 180000);
}
