import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * P2 of the beta.11 short rehearsal: Settings must not ask for routes its edition does not serve.
 *
 * The personal edition has no Admin, so `/api/admin/people` and the enterprise probes answered 404;
 * the phone and the second factor are mounted only where the server has their services. Every one
 * of these is a capability question the app can answer before asking, and a page that asks anyway
 * leaves a red line in the console on every load. This walks the ten Settings pages (and every tab
 * the personal edition has) and fails on the first 404 the browser received.
 */
const BASE = e2eConfig.baseURL;
let browser: Browser;

/** The personal edition's pages: the eight it has, and each tab it opens. */
const PERSONAL_VISITS = [
  "/settings/profile?tab=perfil",
  "/settings/profile?tab=aparencia",
  "/settings/profile?tab=notificacoes",
  "/settings/ai?tab=contas",
  "/settings/ai?tab=uso",
  "/settings/ai?tab=importar",
  "/settings/approvals?tab=aprovacoes",
  "/settings/memory?tab=aprendizado",
  "/settings/memory?tab=habilidades",
  "/settings/computer?tab=celular",
  "/settings/computer?tab=pastas",
  "/settings/computer?tab=navegadores",
  "/settings/credentials?tab=senhas",
  "/settings/credentials?tab=chaves",
  "/settings/activity?tab=atividade",
  "/settings/about?tab=sobre",
];

/** The team edition's ten pages, with the two company ones the personal edition does not have. */
const TEAM_VISITS = [
  "/settings/profile",
  "/settings/ai",
  "/settings/approvals",
  "/settings/memory",
  "/settings/computer",
  "/settings/credentials",
  "/settings/activity",
  "/settings/about",
  "/settings/company",
  "/settings/people",
];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

test("no Settings page asks a route its edition does not serve", async () => {
  const edition = e2eConfig.edition;
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  if (edition === "team") {
    await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  } else {
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  }
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });

  const missing: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 404)
      missing.push(
        `${response.url().replace(BASE, "")} ← ${page.url().replace(BASE, "")}`,
      );
  });

  for (const path of edition === "team" ? TEAM_VISITS : PERSONAL_VISITS) {
    await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
    // Long enough for the page, its tabs and the sidebar's own reads to settle.
    await page.waitForTimeout(2500);
  }
  expect(missing).toEqual([]);
  await context.close();
}, 300_000);
