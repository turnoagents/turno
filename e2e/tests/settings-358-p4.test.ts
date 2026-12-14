import { afterAll, beforeAll, test } from "bun:test";
import { mkdir } from "node:fs/promises";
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
 * #358 page 4: Memory and skills, in the mounted app.
 *
 * The old admin addresses land on the company tabs; the personal learning page keeps what it had.
 * The capture block is guarded so a normal run proves behaviour and writes nothing.
 */
const BASE = e2eConfig.baseURL;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let state: Awaited<ReturnType<BrowserContext["storageState"]>>;

beforeAll(async () => {
  browser = await chromium.launch();
  context = await browser.newContext({
    viewport: e2eConfig.desktop,
    colorScheme: "light",
    locale: "pt-BR",
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  page = await context.newPage();
  page.setDefaultTimeout(90_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  state = await context.storageState();
}, 120_000);

afterAll(async () => {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
}, 120_000);

test("the old admin addresses open the company tabs", async () => {
  await page.goto(`${BASE}/admin/skills`, { waitUntil: "domcontentloaded" });
  await page.waitForURL(
    (url) =>
      url.pathname === "/settings/memory" &&
      url.searchParams.get("scope") === "company" &&
      url.searchParams.get("tab") === "habilidades",
    { timeout: 30_000 },
  );
  await page.getByRole("heading", { name: "Memória e habilidades" }).waitFor();
  await page
    .getByText(/Nova habilidade|New skill/)
    .first()
    .waitFor();

  await page.goto(`${BASE}/admin/learning`, { waitUntil: "domcontentloaded" });
  await page.waitForURL(
    (url) =>
      url.pathname === "/settings/memory" &&
      url.searchParams.get("tab") === "aprendizado",
    { timeout: 30_000 },
  );

  await page.goto(`${BASE}/admin/components`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForURL(
    (url) =>
      url.pathname === "/settings/memory" &&
      url.searchParams.get("tab") === "componentes",
    { timeout: 30_000 },
  );
  await page.getByText("Laboratório").first().waitFor();
}, 60_000);

test("the personal learning page keeps what it had", async () => {
  await page.goto(`${BASE}/settings/learning`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForURL(
    (url) =>
      url.pathname === "/settings/memory" &&
      url.searchParams.get("tab") === "aprendizado",
    { timeout: 30_000 },
  );
  await page.getByRole("heading", { name: "Memória e habilidades" }).waitFor();
});

test("captures page 4 in both scopes", async () => {
  const dir = process.env.E2E_CAPTURE_358?.trim();
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const grid = [
    {
      w: 1440,
      h: 900,
      theme: "claro",
      scheme: "light",
      lang: "pt-BR",
      tag: "pt",
    },
    {
      w: 1440,
      h: 900,
      theme: "escuro",
      scheme: "dark",
      lang: "pt-BR",
      tag: "pt",
    },
    { w: 1440, h: 900, theme: "claro", scheme: "light", lang: "en", tag: "en" },
    { w: 1440, h: 900, theme: "escuro", scheme: "dark", lang: "en", tag: "en" },
    {
      w: 390,
      h: 844,
      theme: "claro",
      scheme: "light",
      lang: "pt-BR",
      tag: "pt",
    },
    {
      w: 390,
      h: 844,
      theme: "escuro",
      scheme: "dark",
      lang: "pt-BR",
      tag: "pt",
    },
    { w: 390, h: 844, theme: "claro", scheme: "light", lang: "en", tag: "en" },
    { w: 390, h: 844, theme: "escuro", scheme: "dark", lang: "en", tag: "en" },
  ] as const;
  for (const item of grid) {
    const c = await browser.newContext({
      viewport: { width: item.w, height: item.h },
      colorScheme: item.scheme,
      locale: item.lang,
      storageState: state,
    });
    await c.addInitScript(
      ({ lang, theme }) => {
        localStorage.setItem("openbot.locale", lang);
        localStorage.setItem("openbot-theme", theme);
      },
      { lang: item.lang, theme: item.theme === "claro" ? "light" : "dark" },
    );
    const p = await c.newPage();
    p.setDefaultTimeout(90_000);
    const suffix = `${item.w}--${item.theme}--${item.tag}`;
    for (const screen of [
      {
        name: "aprendizado",
        path: "/settings/memory",
        text: /Memória e habilidades|Memory and skills/,
      },
      {
        name: "empresa-habilidades",
        path: "/settings/memory?scope=company&tab=habilidades",
        text: /Nova habilidade|New skill/,
      },
      {
        name: "empresa-aprendizado",
        path: "/settings/memory?scope=company&tab=aprendizado",
        text: /Aprendizado|Learning/,
      },
      {
        name: "empresa-componentes",
        path: "/settings/memory?scope=company&tab=componentes",
        text: /Laboratório|Playground/,
      },
    ]) {
      await p.goto(`${BASE}${screen.path}`, { waitUntil: "domcontentloaded" });
      await p.getByText(screen.text).first().waitFor({ timeout: 30_000 });
      await p.screenshot({
        path: join(dir, `p4-${screen.name}--${suffix}.png`),
        fullPage: true,
      });
    }
    await c.close();
  }
}, 300_000);
