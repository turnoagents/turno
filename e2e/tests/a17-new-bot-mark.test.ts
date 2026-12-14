import { afterAll, beforeAll, test } from "bun:test";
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
 * A17: the New Bot sheet draws the product's own mark, not a generic orb.
 *
 * Two screens are captured: the form ("Novo agente") and the created beat that follows it. The beat
 * only exists for 1.6s, so it is caught by pressing Create and screenshotting before the hand-over.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = join(
  import.meta.dir,
  "../../../../plataforma-agentes-screenshots/new-bot-mark-prisma",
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
}, 180000);
afterAll(async () => {
  await browser?.close();
});

async function sheetPage(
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
  await page.goto(`${BASE}/bots?new=true`, { waitUntil: "domcontentloaded" });
  await page
    .getByRole("dialog", { name: "Novo agente" })
    .waitFor({ state: "visible", timeout: 60_000 });
  await page.waitForTimeout(700);
  return { context, page };
}

/** The mark beside the sheet's title: the product's logo, a `brand-mark` and not an orb. */
async function markInDialog(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Novo agente" });
  const mark = dialog.locator("[data-testid=brand-mark]").first();
  await mark.waitFor({ state: "visible", timeout: 20_000 });
  return mark;
}

for (const [width, height, name] of [
  [1440, 1000, "1440"],
  [390, 900, "390"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`the New Bot sheet draws the mark, ${name} ${theme}`, async () => {
      const suffix = `${name}-${theme === "light" ? "claro" : "escuro"}`;
      const { context, page } = await sheetPage(theme, { width, height });
      try {
        const mark = await markInDialog(page);
        // The drawing is the mark and not a round orb: a brand-mark SVG of 40 px.
        const box = await mark.boundingBox();
        const isSvg = await mark.evaluate(
          (node) => node.tagName.toLowerCase() === "svg",
        );
        if (!isSvg) throw new Error("the sheet is not drawing the mark");
        if (!box || box.width < 30 || box.height < 30)
          throw new Error(`the mark is ${box?.width}×${box?.height}`);
        if (await page.locator(".agent-orb").count()) {
          const visible = await page.locator(".agent-orb").first().isVisible();
          if (visible) throw new Error("an orb is still drawn in the sheet");
        }
        await page.screenshot({
          path: join(SHOTS, `novo-agente-${suffix}.png`),
          fullPage: false,
        });

        // The created beat: name the Bot, press Create, and catch the view before it hands over.
        await page
          .getByRole("textbox", { name: "Nome" })
          .fill(`Robô ${suffix}`);
        await page.getByRole("button", { name: "Criar agente" }).click();
        const done = page.locator("[role=status]").last();
        await done.waitFor({ state: "visible", timeout: 60_000 });
        await page.waitForTimeout(450);
        await page.screenshot({
          path: join(SHOTS, `criado-${suffix}.png`),
          fullPage: false,
        });
        const created = done.locator("[data-testid=brand-mark]").first();
        await created.waitFor({ state: "visible", timeout: 10_000 });
      } finally {
        await context.close();
      }
    }, 180000);
  }
}
