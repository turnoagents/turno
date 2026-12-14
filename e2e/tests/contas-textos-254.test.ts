/**
 * #254 — the account screens in English, in Portuguese, and when the read fails.
 *
 * WHY THIS FILE EXISTS. The keys of `pt-BR.json` are the English text, so a key written in
 * Portuguese is not translated: with the app in English, `t()` returns the Portuguese key itself.
 * The CEO found the Claude Plan screen that way. This test goes through the mounted app, in both
 * languages, and proves the sentence a person reads and the error state that #253 hid.
 *
 * The two API routes are answered by the test, so the screens do not depend on a CLI being present
 * in the disposable server: `installed: false` is the state the CEO saw, and a 500 is the read
 * failing. The provider catalogue and the settings page are the real ones.
 *
 * Run:
 *   scripts/verify-e2e.sh contas-textos-254
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const SHOTS =
  process.env.E2E_W254_OUT ??
  join(homedir(), "OpenBot/Shared/plataforma-agentes-screenshots/W-254-prisma");
mkdirSync(SHOTS, { recursive: true });

const COPY = {
  en: {
    add: "+ Add account",
    plan: "Sign in with the plan",
    claudeNotReady:
      "Claude isn't ready in this Turno yet. Try again in a moment.",
    claudeError: "Couldn't load Claude Code accounts. Try again.",
    grokNotReady: "Grok isn't ready in this Turno yet. Try again in a moment.",
    grokError: "Couldn't load Grok accounts. Try again.",
    retry: "Try again",
  },
  "pt-BR": {
    add: "+ Adicionar conta",
    plan: "Entrar com a assinatura",
    claudeNotReady:
      "O Claude ainda não está pronto neste Turno. Tente de novo em instantes.",
    claudeError:
      "Não foi possível carregar as contas do Claude Code. Tente de novo.",
    grokNotReady:
      "O Grok ainda não está pronto neste Turno. Tente de novo em instantes.",
    grokError: "Não foi possível carregar as contas do Grok. Tente de novo.",
    retry: "Tentar novamente",
  },
} as const;

type Locale = keyof typeof COPY;
type State = "normal" | "error";

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();
  await context.close();
}, 120000);
afterAll(async () => {
  await browser?.close();
});

async function screen(
  locale: Locale,
  theme: "light" | "dark",
  viewport: { width: number; height: number },
  state: State,
  provider: "claude" | "grok",
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    storageState: adminState,
  });
  await context.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot.theme", theme);
    },
    { locale, theme },
  );
  if (provider === "claude") {
    await context.route("**/api/me/claude-code", (route) =>
      state === "error"
        ? route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "route not mounted" }),
          })
        : route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              accounts: [],
              installed: false,
              executable: "",
            }),
          }),
    );
  } else {
    await context.route("**/api/me/grok", (route) =>
      state === "error"
        ? route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "route not mounted" }),
          })
        : route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              accounts: [],
              installed: false,
              executable: "",
            }),
          }),
    );
  }
  const page = await context.newPage();
  return { context, page };
}

async function openPlanScreen(
  page: Page,
  locale: Locale,
  provider: "claude" | "grok",
): Promise<void> {
  await page.goto(`${BASE}/settings/ai`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: COPY[locale].add }).click();
  const sheet = page.getByRole("dialog");
  await sheet.waitFor({ state: "visible", timeout: 20_000 });
  const label = provider === "claude" ? "Claude" : "xAI";
  await sheet.getByRole("button", { name: new RegExp(`^${label}`) }).click();
  const plan = page.getByRole("button", { name: COPY[locale].plan });
  await plan.waitFor({ state: "visible", timeout: 20_000 });
  await plan.click();
}

async function capture(
  locale: Locale,
  theme: "light" | "dark",
  viewport: { width: number; height: number },
  state: State,
  provider: "claude" | "grok",
  name: string,
): Promise<void> {
  const { context, page } = await screen(
    locale,
    theme,
    viewport,
    state,
    provider,
  );
  try {
    await openPlanScreen(page, locale, provider);
    const expected =
      state === "error"
        ? provider === "claude"
          ? COPY[locale].claudeError
          : COPY[locale].grokError
        : provider === "claude"
          ? COPY[locale].claudeNotReady
          : COPY[locale].grokNotReady;
    if (provider === "claude" || state === "error") {
      await page
        .getByText(expected, { exact: false })
        .first()
        .waitFor({ state: "visible", timeout: 20_000 });
      expect(
        await page.getByRole("button", { name: COPY[locale].retry }).count(),
      ).toBeGreaterThan(0);
    }
    await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  } finally {
    await context.close();
  }
}

test("the Claude account screen in English and Portuguese, normal and failed", async () => {
  for (const locale of ["en", "pt-BR"] as const) {
    for (const theme of ["light", "dark"] as const) {
      for (const [label, viewport] of [
        ["1440", e2eConfig.desktop],
        ["390", e2eConfig.mobile],
      ] as const) {
        await capture(
          locale,
          theme,
          viewport,
          "normal",
          "claude",
          `conta-claude-${locale === "en" ? "en" : "pt"}-${label}-${theme}`,
        );
        await capture(
          locale,
          theme,
          viewport,
          "error",
          "claude",
          `erro-claude-${locale === "en" ? "en" : "pt"}-${label}-${theme}`,
        );
      }
    }
  }
}, 600000);

test("the Grok error state, in English and Portuguese", async () => {
  for (const locale of ["en", "pt-BR"] as const) {
    for (const [label, viewport] of [
      ["1440", e2eConfig.desktop],
      ["390", e2eConfig.mobile],
    ] as const) {
      await capture(
        locale,
        "light",
        viewport,
        "error",
        "grok",
        `erro-grok-${locale === "en" ? "en" : "pt"}-${label}-light`,
      );
    }
  }
}, 300000);
