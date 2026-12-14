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
 * #497 — the Computer screen's empty conversation, its panel and a runtime that failed.
 *
 * The empty screen has no empty band, no connecting spinner and no streaming dot; the panel title
 * keeps the selected-tab skin with the active text colour (the muted `#b2b5c1` made it look
 * disabled); and a `/api/runtime` that fails for good says so, with a way back, instead of leaving
 * a quiet empty screen. Captures 1440/390, light/dark, pt/en, empty and after a message.
 */
const BASE = e2eConfig.baseURL;
const SHOTS =
  process.env.CAPTURES_497 ?? join(import.meta.dir, "../../.e2e-captures/497");
let browser: Browser;
let adminState: Awaited<BrowserContext["storageState"]>;
let agentId = "";

beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Bento",
      roleDescription: "Abre páginas e mostra o trabalho.",
      title: "Computador",
      visibility: "private",
    },
  });
  expect([200, 201]).toContain(created.status());
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  expect(agentId).not.toBe("");
  adminState = await context.storageState();
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

const copy = {
  "pt-BR": {
    placeholder: "Digite uma mensagem...",
    send: "Enviar mensagem",
    computer: "Computador",
    message: "Mensagem da prévia",
    runtimeError: "Não foi possível conectar à IA. Tente de novo.",
    retry: "Tentar de novo",
  },
  en: {
    placeholder: "Type a message...",
    send: "Send message",
    computer: "Computer",
    message: "Preview message",
    runtimeError: "Couldn't connect to the AI runtime. Try again.",
    retry: "Try again",
  },
} as const;

async function contextFor(
  width: number,
  theme: "light" | "dark",
  locale: "en" | "pt-BR",
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 900 },
    colorScheme: theme,
    locale,
    storageState: adminState,
  });
  await context.addInitScript(
    ({ locale, theme }: { locale: string; theme: string }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot-theme", theme);
    },
    { locale, theme },
  );
  return context;
}

const titleOf = (page: Page) =>
  page
    .locator('[data-slot="detail-pane-title"], [data-slot="panel-title"]')
    .last();

for (const width of [1440, 390] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const lang = locale === "pt-BR" ? "pt" : "en";
      test(`empty ${width} ${theme} ${lang}`, async () => {
        const expected = copy[locale];
        const context = await contextFor(width, theme, locale);
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(120_000);
          await page.goto(`${BASE}/bot?agent=${agentId}`, {
            waitUntil: "domcontentloaded",
          });
          await page.locator("main h1", { hasText: "Bento" }).waitFor();
          await page
            .locator(`textarea[placeholder="${expected.placeholder}"]`)
            .waitFor();
          // The empty band, the connecting spinner and the streaming dot are gone.
          expect(await page.locator("main .h-12").count()).toBe(0);
          await page.waitForTimeout(1500);
          expect(
            await page
              .locator('[data-testid="copilot-connecting-indicator"]')
              .count(),
          ).toBe(0);
          expect(
            await page
              .locator('[data-testid="copilot-loading-cursor"]')
              .count(),
          ).toBe(0);
          await page.screenshot({
            path: join(SHOTS, `497-vazia-${width}-${theme}-${lang}.png`),
          });

          // One message makes the same screen a conversation.
          const message = `${expected.message} ${width} ${theme} ${lang}`;
          const input = page.locator(
            `textarea[placeholder="${expected.placeholder}"]`,
          );
          await input.fill(message);
          await page.getByRole("button", { name: expected.send }).click();
          await page.getByText(message, { exact: true }).first().waitFor({
            state: "visible",
            timeout: 30_000,
          });
          await page.waitForTimeout(1200);
          await page.screenshot({
            path: join(SHOTS, `497-conversa-${width}-${theme}-${lang}.png`),
          });
        } finally {
          await context.close();
        }
      }, 180_000);
    }
  }
}

for (const width of [1440, 390] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const lang = locale === "pt-BR" ? "pt" : "en";
      test(`panel ${width} ${theme} ${lang}`, async () => {
        const context = await contextFor(width, theme, locale);
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(120_000);
          await page.goto(`${BASE}/bot?agent=${agentId}&watch=true`, {
            waitUntil: "domcontentloaded",
          });
          const expected = copy[locale];
          const title = titleOf(page);
          await title.filter({ hasText: expected.computer }).waitFor({
            state: "visible",
          });
          await page.waitForTimeout(500);
          const state = await title.evaluate((element) => ({
            color: getComputedStyle(element).color,
            tag: element.tagName,
            disabled: (element as HTMLButtonElement).disabled ?? null,
          }));
          const heading = await page
            .locator("main h1")
            .evaluate((element) => getComputedStyle(element).color);
          expect(state.tag).toBe("SPAN");
          expect(state.disabled).toBeNull();
          expect(state.color).toBe(heading);
          await page.screenshot({
            path: join(SHOTS, `497-painel-${width}-${theme}-${lang}.png`),
          });
        } finally {
          await context.close();
        }
      }, 180_000);
    }
  }
}

for (const width of [1440, 390] as const) {
  test(`runtime failure ${width}`, async () => {
    const expected = copy["pt-BR"];
    const context = await contextFor(width, "light", "pt-BR");
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(120_000);
      await context.route("**/api/runtime**", (route) => route.abort());
      await page.goto(`${BASE}/bot?agent=${agentId}`, {
        waitUntil: "domcontentloaded",
      });
      await page.getByText(expected.runtimeError).waitFor({
        state: "visible",
        timeout: 30_000,
      });
      await page
        .getByRole("button", { name: expected.retry })
        .waitFor({ state: "visible" });
      await page.screenshot({
        path: join(SHOTS, `497-runtime-${width}.png`),
      });
    } finally {
      await context.close();
    }
  }, 180_000);
}
