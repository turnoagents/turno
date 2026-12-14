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
 * Ready-made agents (Agents › "Agentes prontos", moved off the home screen by #246): the gallery,
 * one-click install, the copy-name rule, and the
 * "Conectar <app>" lines on the agent page for apps the template uses but the person has not
 * connected. Team edition, signed in as the administrator the suite seeds.
 *
 * Installing never connects anything: the test presses only "Instalar" and reads the page
 * that opens. The OAuth consent screen is never reached.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = join(
  import.meta.dir,
  "../../../../plataforma-agentes-screenshots/agent-templates-prisma",
);
mkdirSync(SHOTS, { recursive: true });

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  // One sign-in for the file: every test starts from this session, so the rate limiter is not hit.
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();
  await context.close();
}, 120000);
afterAll(async () => {
  await browser?.close();
});

async function adminPage(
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
  return { context, page };
}

function shot(page: Page, name: string) {
  return page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

const galleryReady = (page: Page) =>
  page.locator('section[aria-labelledby="ready-agents-heading"]');

/** The ready-made agents' tab of Agents, on the area a template sits under (Sales is the first). */
async function openReady(page: Page, area?: string) {
  await page.goto(`${BASE}/bots?tab=ready`, { waitUntil: "domcontentloaded" });
  await galleryReady(page)
    .first()
    .waitFor({ state: "visible", timeout: 30000 });
  if (area)
    await galleryReady(page)
      .getByRole("tab", { name: area, exact: true })
      .click();
}

test("the home screen has no gallery; Agents lists the nine ready-made agents across its tabs", async () => {
  const { context, page } = await adminPage("light", e2eConfig.desktop);
  try {
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page.getByRole("textbox").first().waitFor({ timeout: 30000 });
    expect(await page.locator("[data-template]").count()).toBe(0);
    expect(await galleryReady(page).count()).toBe(0);

    await openReady(page);
    const tabs = galleryReady(page).getByRole("tab");
    const names = await tabs.allTextContents();
    let total = 0;
    for (const name of names) {
      await tabs.filter({ hasText: new RegExp(`^${name}$`) }).click();
      total += await galleryReady(page).locator("article").count();
    }
    expect(total).toBe(9);
    await shot(page, "galeria-1440-claro");
  } finally {
    await context.close();
  }
}, 180000);

test("installing a template opens the new agent and offers the apps it is missing", async () => {
  const { context, page } = await adminPage("light", e2eConfig.desktop);
  try {
    await openReady(page, "Operações");
    const financeiro = galleryReady(page).locator("article", {
      hasText: "Financeiro",
    });
    await financeiro
      .getByRole("button", { name: "Instalar", exact: true })
      .click();

    // The install opens the agent's page with the template's apps in the search string.
    await page.waitForURL(/\/bots\/[^/?]+\?connect=/);
    await page
      .getByRole("heading", { name: "Apps que este agente usa" })
      .first()
      .waitFor({ state: "visible", timeout: 20000 });
    await page
      .getByRole("button", { name: "Conectar Google Sheets" })
      .first()
      .waitFor({ state: "visible", timeout: 20000 });
    await shot(page, "agente-instalado-1440-claro");
    await shot(page, "conectar-linha-1440-claro");
    await page.setViewportSize(e2eConfig.mobile);
    await page.waitForTimeout(300);
    await shot(page, "agente-instalado-390-claro");
    await shot(page, "conectar-linha-390-claro");
  } finally {
    await context.close();
  }
}, 180000);

test("a second install of the same template makes Financeiro 2, never overwriting", async () => {
  const { context, page } = await adminPage("light", e2eConfig.desktop);
  try {
    await openReady(page, "Operações");
    await galleryReady(page)
      .locator("article", { hasText: "Financeiro" })
      .getByRole("button", { name: "Instalar", exact: true })
      .click();
    await page.waitForURL(/\/bots\/[^/?]+\?connect=/);
    const first = page.url();
    // The database is shared across this file, so the copy's number is read, not assumed.
    const nameOf = (title: string | null) => title?.trim() ?? "";
    const firstName = nameOf(
      await page
        .locator("h1")
        .filter({ hasText: /^Financeiro( \d+)?$/ })
        .first()
        .textContent({ timeout: 30000 }),
    );

    await openReady(page, "Operações");
    await galleryReady(page)
      .locator("article", { hasText: "Financeiro" })
      .getByRole("button", { name: "Instalar", exact: true })
      .click();
    await page.waitForURL(
      (url) =>
        url.toString() !== first &&
        /\/bots\/[^/?]+\?connect=/.test(url.toString()),
      { timeout: 30000 },
    );
    const secondName = nameOf(
      await page
        .locator("h1")
        .filter({ hasText: /^Financeiro( \d+)?$/ })
        .first()
        .textContent({ timeout: 30000 }),
    );
    // Never the same name again: the copy takes the next free number.
    expect(secondName).not.toBe(firstName);
    const number = (name: string) => Number(name.match(/ (\d+)$/)?.[1] ?? 1);
    expect(number(secondName)).toBe(number(firstName) + 1);
  } finally {
    await context.close();
  }
}, 180000);

test("the gallery and the installed agent render on mobile and in the dark theme", async () => {
  const { context, page } = await adminPage("dark", e2eConfig.mobile);
  try {
    await openReady(page);
    await shot(page, "galeria-390-escuro");
    await page.setViewportSize(e2eConfig.desktop);
    await page.waitForTimeout(300);
    await shot(page, "galeria-1440-escuro");
  } finally {
    await context.close();
  }
}, 180000);

test("the installed agent's page shows its apps in the dark theme on desktop", async () => {
  const { context, page } = await adminPage("dark", e2eConfig.desktop);
  try {
    await openReady(page, "Vendas");
    await galleryReady(page)
      .locator("article", { hasText: "Comercial" })
      .getByRole("button", { name: "Instalar", exact: true })
      .click();
    await page.waitForURL(/\/bots\/[^/?]+\?connect=/, { timeout: 30000 });
    await page
      .getByRole("heading", { name: "Apps que este agente usa" })
      .first()
      .waitFor({ state: "visible", timeout: 20000 });
    await shot(page, "agente-instalado-1440-escuro");
    await shot(page, "conectar-linha-1440-escuro");
  } finally {
    await context.close();
  }
}, 180000);

test("duplicating an installed template retains its missing apps", async () => {
  const { context, page } = await adminPage("light", e2eConfig.desktop);
  try {
    await openReady(page, "Operações");
    await galleryReady(page)
      .locator("article", { hasText: "Financeiro" })
      .getByRole("button", { name: "Instalar", exact: true })
      .click();
    await page.waitForURL(/\/bots\/[^/?]+\?connect=/);
    await page
      .getByRole("button", { name: "Conectar Google Sheets" })
      .waitFor();
    await page.getByRole("button", { name: "Conectar Gmail" }).waitFor();
    const originalPath = new URL(page.url()).pathname;
    await page.getByRole("button", { name: /Duplicar/ }).click();
    await page.waitForURL(
      (url) =>
        url.pathname !== originalPath && url.pathname.startsWith("/bots/"),
    );
    expect(new URL(page.url()).searchParams.get("connect")).toBe(
      "google-sheets,gmail-mcp",
    );
    await page
      .getByRole("button", { name: "Conectar Google Sheets" })
      .waitFor();
    await page.getByRole("button", { name: "Conectar Gmail" }).waitFor();
  } finally {
    await context.close();
  }
}, 180000);
