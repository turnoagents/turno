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
 * #354: the card menu no longer sits over the priority badge, and the phone's page action is the
 * "+" at the top. The board's spacing suite (#267) owns the frame measurements; this one owns a
 * prioritized card and the two pages the CEO called out.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURES_354 ?? "/tmp/354-pixel/capturas";
mkdirSync(SHOTS, { recursive: true });
const TITLE = "Revisar o orçamento";

let browser: Browser;
let admin: BrowserContext;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;

const SHAPES = [
  { size: [1440, 1000], label: "1440" },
  { size: [390, 900], label: "390" },
] as const;
const LOCALES = ["pt-BR", "en"] as const;

async function hideExampleNotice(context: BrowserContext) {
  await context.route("**/api/board/cards*", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    let body: Record<string, unknown> | null = null;
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    if (body && "source" in body) body.source = "live";
    await route.fulfill({
      body: JSON.stringify(body ?? {}),
      contentType: "application/json",
      status: 200,
    });
  });
}

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  admin = await browser.newContext({
    colorScheme: "light",
    viewport: { height: 1000, width: 1440 },
  });
  await admin.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  const page = await admin.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  await hideExampleNotice(admin);
  await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Nova tarefa" }).first().waitFor();
  const column = page.locator('section[aria-label="A fazer"]');
  await column.getByRole("button", { name: "Nova tarefa" }).click();
  await page.getByLabel("Título da nova tarefa").fill(TITLE);
  await page.keyboard.press("Enter");
  await column.getByText(TITLE, { exact: true }).waitFor();

  // A priority, so the card's badge has something to keep clear of the menu.
  await column.getByText(TITLE, { exact: true }).click();
  const panel = page.getByRole("dialog");
  await panel.getByLabel("Prioridade").click();
  await page.getByRole("option", { name: "Alta" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });

  adminState = await admin.storageState();
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

async function open(
  shape: (typeof SHAPES)[number],
  theme: "light" | "dark",
  locale: (typeof LOCALES)[number],
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    colorScheme: theme,
    locale,
    storageState: adminState,
    viewport: { height: shape.size[1], width: shape.size[0] },
  });
  await context.addInitScript(
    (settings: { locale: string; theme: string }) => {
      localStorage.setItem("openbot.locale", settings.locale);
      localStorage.setItem("openbot.theme", settings.theme);
    },
    { locale, theme },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  return { context, page };
}

const lang = (locale: string) => (locale === "en" ? "en" : "pt");
const tone = (theme: string) => (theme === "light" ? "claro" : "escuro");

test("the prioritized card and the two page bars, 1440/390, light/dark, pt/en", async () => {
  for (const locale of LOCALES) {
    for (const theme of ["light", "dark"] as const) {
      for (const shape of SHAPES) {
        const { context, page } = await open(shape, theme, locale);
        try {
          await page.goto(`${BASE}/tasks/board`, {
            waitUntil: "domcontentloaded",
          });
          const card = page
            .locator("[data-card]")
            .filter({ hasText: TITLE })
            .first();
          await card.waitFor();
          expect(await card.count()).toBe(1);
          // At 1440 the menu appears on hover; at 390 it is always drawn.
          await card.hover();
          await page.waitForTimeout(250);
          const trigger = card.getByRole("button", {
            name:
              locale === "pt-BR"
                ? `Ações para ${TITLE}`
                : `Actions for ${TITLE}`,
          });
          await trigger.waitFor({ state: "visible" });
          await page.screenshot({
            path: join(
              SHOTS,
              `354-tarefas-${shape.label}-${tone(theme)}-${lang(locale)}.png`,
            ),
          });

          await page.goto(`${BASE}/projects`, {
            waitUntil: "domcontentloaded",
          });
          await page.locator('[data-slot="page-title"]').waitFor();
          await page.waitForTimeout(300);
          await page.screenshot({
            path: join(
              SHOTS,
              `354-projetos-${shape.label}-${tone(theme)}-${lang(locale)}.png`,
            ),
          });
        } finally {
          await context.close();
        }
      }
    }
  }
}, 600_000);
