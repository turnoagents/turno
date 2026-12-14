import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #358 on the mounted app: every old Settings address lands on the new page and tab.
 *
 * Its own edition decides how the window is opened. The personal edition's runner serves the
 * signed window cookie through the preload; the team edition's windows sign in like every other
 * team screen. The test used to assume the cookie and fell on `/sign` in the default team run.
 */
const BASE = e2eConfig.baseURL;
let browser: Browser;

const CASES = [
  {
    from: "/settings/notifications",
    to: "/settings/profile",
    tab: "notificacoes",
    label: "Notificações",
  },
  { from: "/settings/usage", to: "/settings/ai", tab: "uso", label: "Uso" },
  {
    from: "/settings/import",
    to: "/settings/ai",
    tab: "importar",
    label: "Importar",
  },
  {
    from: "/settings/this-computer",
    to: "/settings/computer",
    tab: "este-computador",
    label: "Este computador",
  },
  {
    from: "/settings/phone",
    to: "/settings/computer",
    tab: "celular",
    label: "Celular",
  },
  {
    from: "/settings/browsers",
    to: "/settings/computer",
    tab: "navegadores",
    label: "Navegadores",
  },
  {
    from: "/settings/passwords",
    to: "/settings/credentials",
    tab: "senhas",
    label: "Senhas e logins",
  },
  // A development build lists the gallery under About and updates (P15).
  {
    from: "/settings/components-gallery",
    to: "/settings/about",
    tab: "desenvolvimento",
    label: "Desenvolvimento",
  },
];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

test("every old Settings route redirects to its page and tab", async () => {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
    // The desktop window: "This computer" is a tab of the desktop app (P13).
    (
      window as unknown as { __TAURI_INTERNALS__: unknown }
    ).__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      unregisterCallback: () => undefined,
      invoke: async () => undefined,
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  /*
   * The personal edition's single user opens on the first-run tour until it is done. The team
   * edition has an ordinary session first, then the same tour. Every other e2e that opens a page
   * does this (card-priority-354): finish it once, then navigate.
   */
  if (e2eConfig.edition === "team") {
    await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  }
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  for (const step of CASES) {
    await page.goto(`${BASE}${step.from}`, { waitUntil: "domcontentloaded" });
    await page.waitForURL(`**${step.to}**`, { timeout: 30_000 });
    const url = new URL(page.url());
    expect(url.pathname, step.from).toBe(step.to);
    expect(url.searchParams.get("tab"), step.from).toBe(step.tab);
    /*
     * A STRIP WITH ONE TAB IS NOT DRAWN (settings-page.tsx). In the team edition the passwords
     * page has only "Saved logins" under You, so the right tab is the page's content, not a link;
     * the address still carries `?tab=senhas`, which is what the redirect promised.
     */
    if (e2eConfig.edition === "team" && step.from === "/settings/passwords") {
      await page
        .getByText("Logins salvos", { exact: true })
        .first()
        .waitFor({ timeout: 30_000 });
    } else {
      const tab = page.getByRole("link", { name: step.label }).first();
      await tab.waitFor({ timeout: 30_000 });
      expect(await tab.getAttribute("aria-current")).toBe("page");
    }
  }
  await context.close();
}, 300_000);
