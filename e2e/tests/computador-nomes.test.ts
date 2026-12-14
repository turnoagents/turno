/**
 * #550 on the mounted app: the two Settings names, and the two marks before the model button.
 *
 * The sidebar only shows "This computer" inside the desktop window, so the settings contexts
 * inject the same `__TAURI_INTERNALS__` the app reads (`desktopShell`). The header contexts do not:
 * the marks being investigated are the usage rings, and they must be photographed in the browser
 * where the report saw them.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";

const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURAS_COMPUTADOR;

const catalogue = {
  provider: "openai",
  source: "gateway",
  exposure: "all",
  default: "deepseek/deepseek-v4.1-flash",
  choosable: true,
  usable: true,
  accountBacked: true,
  models: [
    {
      id: "deepseek/deepseek-v4.1-flash",
      label: "DeepSeek V4.1 Flash",
      vendor: "deepseek",
      provider: "commandcode",
      efforts: ["max"],
      defaultEffort: "max",
      account: { id: "acc-cc", label: "CommandCode", via: "key" },
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      vendor: "openai",
      provider: "openai-codex",
      account: { id: "acc-gpt", label: "ChatGPT", via: "subscription" },
    },
  ],
};

const accounts = {
  accounts: [
    {
      id: "acc-cc",
      provider: "commandcode",
      vendor: "commandcode",
      label: "CommandCode",
      kind: "api_key",
      priority: 0,
      status: "ok",
      pausedUntil: null,
      lastError: null,
      accountIdentifier: null,
      createdAt: "2026-11-01T00:00:00.000Z",
    },
    {
      id: "acc-gpt",
      provider: "openai-codex",
      vendor: "openai",
      label: "ChatGPT",
      kind: "subscription",
      priority: 1,
      status: "ok",
      pausedUntil: null,
      lastError: null,
      accountIdentifier: "qa@turno.local",
      createdAt: "2026-11-02T00:00:00.000Z",
    },
  ],
};

const quota = {
  quota: {
    provider: "openai-codex",
    fetchedAt: null,
    windows: [
      { key: "session", usedPercent: 24, resetAt: null },
      { key: "week", usedPercent: 58, resetAt: null },
    ],
  },
};

const SHAPES = [
  { size: [1440, 900], theme: "light", label: "1440-claro" },
  { size: [1440, 900], theme: "dark", label: "1440-escuro" },
  { size: [390, 844], theme: "light", label: "390-claro" },
  { size: [390, 844], theme: "dark", label: "390-escuro" },
] as const;
const LOCALES = ["pt-BR", "en"] as const;

let browser: Browser;
let channelId = "";
let agentId = "";

async function contextFor(
  shape: (typeof SHAPES)[number],
  locale: (typeof LOCALES)[number],
  asDesktop: boolean,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width: shape.size[0], height: shape.size[1] },
    colorScheme: shape.theme === "dark" ? "dark" : "light",
    ...(shape.size[0] === 390 ? { isMobile: true, hasTouch: true } : {}),
  });
  await context.addInitScript(
    ({ theme, language, tauri }) => {
      localStorage.setItem("openbot.locale", language);
      localStorage.setItem("openbot.theme", theme);
      if (tauri) {
        (
          window as unknown as { __TAURI_INTERNALS__: unknown }
        ).__TAURI_INTERNALS__ = {
          transformCallback: () => 1,
          unregisterCallback: () => undefined,
          invoke: async () => undefined,
        };
      }
    },
    { theme: shape.theme, language: locale, tauri: asDesktop },
  );
  return context;
}

async function settle(page: Awaited<ReturnType<BrowserContext["newPage"]>>) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) =>
          Number.isFinite(a.effect?.getComputedTiming().endTime ?? 0),
        )
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

async function createConversation(): Promise<void> {
  const context = await browser.newContext({
    viewport: e2eConfig.desktop,
    baseURL: BASE,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  // The single-user install cookie authenticates; finishing onboarding makes the API accept a Bot.
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: `QA-computador-${process.pid}`,
      title: "Agente dos nomes",
      roleDescription: "Agente de teste dos nomes de Configurações.",
      visibility: "private",
    },
  });
  if (!created.ok())
    throw new Error(
      `the agent was not created: ${created.status()} ${await created.text()}`,
    );
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok())
    throw new Error(
      `the conversation was not created: ${channel.status()} ${await channel.text()}`,
    );
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
  await context.close();
}

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ baseURL: BASE });
  const page = await context.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  await context.close();
}, 120_000);

afterAll(async () => {
  if (channelId || agentId) {
    const context = await browser.newContext({ baseURL: BASE });
    if (channelId)
      await context.request
        .delete(`${BASE}/api/channels/${channelId}`)
        .catch(() => undefined);
    if (agentId)
      await context.request
        .delete(`${BASE}/api/agents/${agentId}`)
        .catch(() => undefined);
    await context.close();
  }
  await browser?.close();
});

test("the Settings sidebar names the two computers apart", async () => {
  mkdirSync(SHOTS ?? "/tmp/computador-nomes-shots", { recursive: true });
  for (const locale of LOCALES) {
    for (const shape of SHAPES) {
      const context = await contextFor(shape, locale, true);
      const page = await context.newPage();
      page.setDefaultTimeout(120_000);
      await page.goto(`${BASE}/settings/computer`, {
        waitUntil: "domcontentloaded",
      });
      const folders =
        locale === "en" ? "Folders and browser" : "Pastas e navegador";
      const thisComputer =
        locale === "en" ? "This computer" : "Este computador";
      /*
       * A phone has no settings column on a page. Its menu is the root `/settings`, drawn only
       * once `useIsMobile` has settled — a direct load of `/settings` redirects to Profile before
       * that. So the phone reaches it the way a person does: the app's navigation drawer, then
       * its Settings gear, which navigates on the client where the menu is already the root.
       */
      if (shape.size[0] === 390) {
        await page
          .getByRole("button", { name: /Abrir navegação|Open navigation/ })
          .click({ timeout: 60_000 });
        await page.getByTestId("ws-settings").click({ timeout: 30_000 });
        await page.waitForURL("**/settings", { timeout: 30_000 });
      }
      await page.getByRole("link", { name: folders }).waitFor({
        timeout: 60_000,
      });
      await page.getByRole("link", { name: thisComputer }).waitFor({
        timeout: 60_000,
      });
      expect(await page.getByRole("link", { name: folders }).count()).toBe(1);
      expect(await page.getByRole("link", { name: thisComputer }).count()).toBe(
        1,
      );
      // The phone menu scrolls; both renamed rows must be in the frame together.
      await page.getByRole("link", { name: folders }).scrollIntoViewIfNeeded();
      await settle(page);
      await page.screenshot({
        path: join(
          SHOTS ?? "/tmp/computador-nomes-shots",
          `configuracoes-lateral-${shape.label}-${locale === "en" ? "en" : "pt"}.png`,
        ),
      });
      await context.close();
    }
  }
}, 600_000);

test("the header's two marks are the usage rings", async () => {
  mkdirSync(SHOTS ?? "/tmp/computador-nomes-shots", { recursive: true });
  await createConversation();
  for (const locale of LOCALES) {
    for (const shape of SHAPES) {
      const context = await contextFor(shape, locale, false);
      await context.route("**/api/models", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(catalogue),
        }),
      );
      await context.route("**/api/me/model-accounts", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(accounts),
        }),
      );
      await context.route("**/api/me/model-accounts/*/quota", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(quota),
        }),
      );
      await context.route("**/api/usage/me*", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: "{}",
        }),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(120_000);
      await page.goto(`${BASE}/channel/${channelId}`, {
        waitUntil: "domcontentloaded",
      });
      await page.locator('[data-slot="conversation-model"]').first().waitFor({
        timeout: 90_000,
      });
      await page.getByTestId("quota-rings-bar").waitFor({
        state: "attached",
        timeout: 60_000,
      });
      // The channel paints its transcript skeleton after the header; let it finish.
      await page.waitForTimeout(1_500);
      expect(await page.getByTestId("quota-ring").count()).toBe(2);
      expect(await page.getByTestId("quota-rings-bar").isVisible()).toBe(
        shape.size[0] === 1440,
      );
      await settle(page);
      await page.screenshot({
        path: join(
          SHOTS ?? "/tmp/computador-nomes-shots",
          `cabecalho-${shape.label}-${locale === "en" ? "en" : "pt"}.png`,
        ),
      });
      await context.close();
    }
  }
}, 600_000);
