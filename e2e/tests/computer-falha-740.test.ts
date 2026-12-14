import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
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
 * #740 on the mounted app: a Bot's computer that tried to start and can't.
 *
 * The screen's own words, in both languages and at both widths, light and dark. The computer API is
 * answered here rather than by a real cluster: this is the screen's state, and the server's reason
 * and `recoverable` are exactly what the contract carries. A failed computer is not a cold start, so
 * the card says "Can't start" with why, and it does not offer to start it again when trying again
 * would fail the same way.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURES_740 ?? join(tmpdir(), "e2e-740");
mkdirSync(SHOTS, { recursive: true });

const REASON = {
  "pt-BR": "Ele parou toda vez que tentou iniciar.",
  en: "It stopped each time it started.",
} as const;
const TITLE = {
  "pt-BR": "Não é possível iniciar o computador de Bento",
  en: "Can't start Bento's computer",
} as const;

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let agentId = "";

beforeAll(async () => {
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
  adminState = await context.storageState();
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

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

/** The cluster's answer for every computer read this screen makes. */
async function answerFailed(page: Page, locale: "en" | "pt-BR") {
  await page.route("**/api/computers/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/status"))
      return route.fulfill({
        json: {
          botId: agentId,
          state: "failed",
          reason: REASON[locale],
          reasonCode: "crash_loop",
          recoverable: false,
        },
      });
    if (url.pathname.endsWith("/screenshot"))
      return route.fulfill({
        json: {
          ready: false,
          state: "failed",
          reason: REASON[locale],
          reasonCode: "crash_loop",
          recoverable: false,
        },
      });
    if (url.pathname.endsWith("/control"))
      return route.fulfill({
        json: {
          holder: "bot",
          since: new Date(0).toISOString(),
          requested: false,
        },
      });
    return route.continue();
  });
}

for (const width of [1440, 390] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const lang = locale === "pt-BR" ? "pt" : "en";
      test(`computador não sobe ${width} ${theme} ${lang}`, async () => {
        const context = await contextFor(width, theme, locale);
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(120_000);
          await answerFailed(page, locale);
          await page.goto(`${BASE}/bot?agent=${agentId}&watch=true`, {
            waitUntil: "domcontentloaded",
          });
          await page.getByText(TITLE[locale]).waitFor({ timeout: 90_000 });
          expect(await page.getByText(REASON[locale]).count()).toBeGreaterThan(
            0,
          );
          // No Try again for a failure that would repeat the same way.
          expect(
            await page
              .getByRole("button", { name: /^(Tentar de novo|Try again)$/ })
              .count(),
          ).toBe(0);
          await page.waitForTimeout(400);
          await page.screenshot({
            path: join(SHOTS, `740-${width}-${theme}-${lang}.png`),
          });
        } finally {
          await context.close();
        }
      }, 120_000);
    }
  }
}
