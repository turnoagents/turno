import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #358 on the mounted app: every shortcut of Settings › Overview opens the company tab that holds
 * the screen it names.
 *
 * The rows moved from Admin's pages into Settings (pages 3, 4 and 10), so a row that still pointed
 * at `/admin/...` would land on the old screen or nowhere. This clicks each one, at 1440 and 390,
 * and reads the address and the active tab the person gets.
 */
const BASE = e2eConfig.baseURL;
let browser: Browser;

const ROWS: Array<{
  row: string;
  path: string;
  tabId: string;
  tab: string;
}> = [
  {
    row: "Limites",
    path: "/settings/approvals",
    tabId: "limites",
    tab: "Limites",
  },
  {
    row: "Regras de aprovação",
    path: "/settings/approvals",
    tabId: "aprovacoes",
    tab: "Aprovações",
  },
  {
    row: "Acompanhamentos",
    path: "/settings/approvals",
    tabId: "acompanhamentos",
    tab: "Acompanhamentos",
  },
  {
    row: "Habilidades da empresa",
    path: "/settings/memory",
    tabId: "habilidades",
    tab: "Habilidades",
  },
  {
    row: "Aprendizado automático",
    path: "/settings/memory",
    tabId: "aprendizado",
    tab: "Aprendizado",
  },
  {
    row: "Componentes de interface",
    path: "/settings/memory",
    tabId: "componentes",
    tab: "Componentes",
  },
  {
    row: "Pessoas",
    path: "/settings/people",
    tabId: "pessoas",
    tab: "Pessoas",
  },
  {
    row: "Lista de espera e convidados",
    path: "/settings/people",
    tabId: "lista",
    tab: "Lista de espera e convidados",
  },
  {
    row: "Permissões",
    path: "/settings/people",
    tabId: "permissoes",
    tab: "Permissões",
  },
  {
    row: "Login único",
    path: "/settings/people",
    tabId: "login",
    tab: "Login único",
  },
  {
    row: "Testar regra",
    path: "/settings/approvals",
    tabId: "limites",
    tab: "Limites",
  },
];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

test("every Overview shortcut opens its company tab, at 1440 and 390", async () => {
  for (const viewport of [e2eConfig.desktop, e2eConfig.mobile]) {
    const context = await browser.newContext({
      baseURL: BASE,
      viewport,
      ...(viewport.width === 390 ? { isMobile: true, hasTouch: true } : {}),
    });
    // The deployment stores conversations in Postgres, so the server says no Intelligence; the
    // Learning row is drawn for a deployment that has one, and the shortcut must still work.
    await context.route("**/api/capabilities*", async (route) => {
      const response = await route.fetch();
      const body = (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ...body, intelligence: true }),
      });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);

    await page.goto(`${BASE}/sign`, { waitUntil: "domcontentloaded" });
    await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
    await page.request.post(`${BASE}/api/me/onboarding`, {
      data: { completed: true },
    });
    await page.evaluate(() => {
      localStorage.setItem("openbot.locale", "pt-BR");
      localStorage.setItem("openbot.theme", "light");
    });

    for (const step of ROWS) {
      await page.goto(`${BASE}/settings/company`, {
        waitUntil: "domcontentloaded",
      });
      // The href names the page and tab; the menu also names some rows, and has no such href.
      await page
        .locator(`a[href^="${step.path}?"]`)
        .filter({ hasText: step.row })
        .first()
        .click({ timeout: 30_000 });
      await page.waitForURL(`**${step.path}**`, { timeout: 30_000 });
      const url = new URL(page.url());
      expect(url.pathname, `${step.row} at ${viewport.width}`).toBe(step.path);
      expect(url.searchParams.get("scope"), step.row).toBe("company");
      expect(url.searchParams.get("tab"), step.row).toBe(step.tabId);
      const tab = page
        .getByRole("link", { name: step.tab, exact: true })
        .first();
      await tab.waitFor({ timeout: 30_000 });
      expect(await tab.getAttribute("aria-current"), step.row).toBe("page");
    }
    await context.close();
  }
}, 300_000);
