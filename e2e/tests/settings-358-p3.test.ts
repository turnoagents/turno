import { afterAll, beforeAll, expect, test } from "bun:test";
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
 * #358 page 3: Approvals and limits, in the mounted app.
 *
 * The old admin addresses land on the company tabs, the personal page keeps the approvals the
 * person already had, and the "Test rule" panel opens over the Limits tab. The capture block is
 * guarded so a normal run proves behaviour and writes nothing.
 */
const BASE = e2eConfig.baseURL;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let state: Awaited<ReturnType<BrowserContext["storageState"]>>;

async function open(path: string, search: string, heading: string) {
  await page.goto(`${BASE}${path}${search}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: heading }).waitFor({
    timeout: 30_000,
  });
}

beforeAll(async () => {
  browser = await chromium.launch();
  context = await browser.newContext({
    viewport: e2eConfig.desktop,
    colorScheme: "light",
    locale: "pt-BR",
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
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
  await page.goto(`${BASE}/admin/approvals`, { waitUntil: "domcontentloaded" });
  await page.waitForURL(
    (url) =>
      url.pathname === "/settings/approvals" &&
      url.searchParams.get("scope") === "company" &&
      url.searchParams.get("tab") === "aprovacoes",
    { timeout: 30_000 },
  );
  await page.getByRole("heading", { name: "Aprovações e limites" }).waitFor();
  const tabs = page.locator('[data-slot="settings-tabs"]');
  expect(await tabs.getByRole("link", { name: "Aprovações" }).count()).toBe(1);
  expect(await tabs.getByRole("link", { name: "Limites" }).count()).toBe(1);
  expect(
    await tabs.getByRole("link", { name: "Acompanhamentos" }).count(),
  ).toBe(1);

  await page.goto(`${BASE}/admin/boundaries`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForURL(
    (url) =>
      url.pathname === "/settings/approvals" &&
      url.searchParams.get("tab") === "limites",
    { timeout: 30_000 },
  );
  await page.getByText("Os agentes nunca podem").waitFor();
  await page.getByRole("button", { name: "Testar regra" }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByText("Testar uma regra").waitFor();
  await page.keyboard.press("Escape");

  await page.goto(`${BASE}/admin/proactive`, { waitUntil: "domcontentloaded" });
  await page.waitForURL(
    (url) =>
      url.pathname === "/settings/approvals" &&
      url.searchParams.get("tab") === "acompanhamentos",
    { timeout: 30_000 },
  );
});

test("the personal page keeps the approvals that existed", async () => {
  await open("/settings/approvals", "", "Aprovações e limites");
  await page.getByText("Antes de um agente agir").waitFor();
  expect(
    await page
      .locator('[data-slot="settings-tabs"]')
      .getByRole("link", { name: "Limites" })
      .count(),
  ).toBe(0);
});

test("captures page 3 in both scopes", async () => {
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
        name: "aprovacoes",
        path: "/settings/approvals",
        text: /Antes de um agente agir|Before an agent acts/,
      },
      {
        name: "empresa-aprovacoes",
        path: "/settings/approvals?scope=company&tab=aprovacoes",
        text: /Configurações da equipe|Team settings/,
      },
      {
        name: "empresa-limites",
        path: "/settings/approvals?scope=company&tab=limites",
        text: /Os agentes nunca podem|Agents may never/,
      },
      {
        name: "empresa-acompanhamentos",
        path: "/settings/approvals?scope=company&tab=acompanhamentos",
        text: /Acompanhamentos|Check-ins/,
      },
    ]) {
      await p.goto(`${BASE}${screen.path}`, { waitUntil: "domcontentloaded" });
      await p.getByText(screen.text).first().waitFor({ timeout: 30_000 });
      await p.screenshot({
        path: join(dir, `p3-${screen.name}--${suffix}.png`),
        fullPage: true,
      });
    }
    await c.close();
  }
}, 300_000);
