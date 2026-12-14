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
 * #498 — the computer Home from the Figma: greeting, four numbers, the chat centred at 640, the
 * agents in four columns on a 214 px list with row snap and a visible bar, and the four panels.
 * The phone keeps the #492 list (it fills the first screen and scrolls inside it, every agent
 * reachable) and continues with the numbers and the panels below it, so the page itself scrolls
 * after the list.
 */
const BASE = e2eConfig.baseURL;
const SHOTS =
  process.env.CAPTURES_498 ?? join(import.meta.dir, "../../.e2e-captures/498");
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const ACCOUNTS = {
  accounts: [
    {
      accountIdentifier: null,
      createdAt: "2026-11-10T10:00:00.000Z",
      id: "11111111-1111-4111-8111-111111111111",
      kind: "api_key",
      label: "Conta do teste",
      lastError: null,
      pausedUntil: null,
      priority: 0,
      provider: "commandcode",
      status: "ok",
      vendor: "commandcode",
    },
  ],
  strategies: { commandcode: "fill_first" },
};
const CONNECTIONS = {
  connections: [
    {
      connectedAt: "2026-11-10T10:00:00.000Z",
      holder: "person",
      revoked: false,
      scope: "",
      serverId: "mock-app",
    },
  ],
  redirectUri: null,
};
const LONG = "Agente 01 — Planejamento e Pesquisa de Mercado";

let browser: Browser;
let adminState: Awaited<BrowserContext["storageState"]>;
const agentIds: string[] = [];

beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  /*
   * THE SETUP HAS TO PROVE IT COMPLETED. The old line ignored the answer: a 401/503 left the
   * account in onboarding, every cell rendered the first-run card, and the new Home's panels were
   * never mounted — the whole matrix failed for a setup error (beta.10 triage, 27/11).
   */
  const completed = await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  if (!completed.ok())
    throw new Error(
      `onboarding completion failed: ${completed.status()} ${await completed.text()}`,
    );
  for (let index = 1; index <= 16; index += 1) {
    const name =
      index === 1 ? LONG : `Agente ${String(index).padStart(2, "0")}`;
    const created = await page.request.post(`${BASE}/api/agents`, {
      data: {
        name,
        roleDescription: "Responde com calma.",
        title: `Cargo ${String(index).padStart(2, "0")}`,
        visibility: "private",
      },
    });
    expect([200, 201]).toContain(created.status());
    agentIds.push(
      ((await created.json()) as { agent: { id: string } }).agent.id,
    );
  }
  adminState = await context.storageState();
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

const copy = {
  "pt-BR": {
    emptyDid: "Nada ainda. O que seus agentes concluírem aparece aqui.",
    emptyPinned: "Nenhum projeto fixado ainda.",
    emptyToday: "Nada hoje.",
    emptyWaiting: "Nada esperando você agora.",
    greeting: /^(Bom dia|Boa tarde|Boa noite), /,
    lang: "pt",
    phrase: "Peça algo ou escolha um agente.",
    placeholder: "Peça algo ao @Turno…",
    waiting: "Esperando você",
  },
  en: {
    emptyDid: "Nothing yet. What your agents finish shows up here.",
    emptyPinned: "No pinned projects yet.",
    emptyToday: "Nothing today.",
    emptyWaiting: "Nothing waiting for you right now.",
    greeting: /^(Good morning|Good afternoon|Good evening), /,
    lang: "en",
    phrase: "Ask for something or pick an agent.",
    placeholder: "Ask @Turno anything…",
    waiting: "Waiting for you",
  },
} as const;

async function contextFor(
  width: number,
  theme: "light" | "dark",
  locale: string,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: BASE,
    colorScheme: theme,
    deviceScaleFactor: width === 390 ? 3 : 1,
    hasTouch: width === 390,
    isMobile: width === 390,
    locale,
    storageState: adminState,
    userAgent: width === 390 ? IPHONE : undefined,
    viewport: { height: width === 390 ? 844 : 900, width },
  });
  await context.route("**/api/me/model-accounts", (route) =>
    route.fulfill({ json: ACCOUNTS }),
  );
  await context.route("**/api/plugins/connections", (route) =>
    route.fulfill({ json: CONNECTIONS }),
  );
  await context.addInitScript(
    (value: { locale: string; theme: string; mobile: boolean }) => {
      if (value.mobile) {
        Object.defineProperty(navigator, "userAgentData", {
          configurable: true,
          get: () => undefined,
        });
        Object.defineProperty(navigator, "standalone", {
          configurable: true,
          get: () => true,
        });
      }
      localStorage.setItem("openbot.locale", value.locale);
      localStorage.setItem("openbot-theme", value.theme);
    },
    { locale, theme, mobile: width === 390 },
  );
  return context;
}

async function home(page: Page): Promise<void> {
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="home-agents-list"]').waitFor({
    timeout: 60_000,
  });
  /*
   * The list also exists behind the onboarding card. The numbers only mount on the new Home (#498),
   * so waiting for them keeps a setup failure from being read as eight broken cells.
   */
  await page.locator('[data-testid="home-numbers"]').waitFor({
    timeout: 60_000,
  });
  await page.waitForTimeout(900);
}

for (const width of [1440, 390] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const expected = copy[locale];
      const lang = locale === "pt-BR" ? "pt" : "en";
      test(`Home ${width} ${theme} ${lang}`, async () => {
        const context = await contextFor(width, theme, locale);
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(120_000);
          await home(page);

          const greeting = page.locator("main h1").first();
          expect(await greeting.innerText()).toMatch(expected.greeting);
          await page.getByText(expected.phrase, { exact: true }).waitFor();

          const list = page.locator('[data-testid="home-agents-list"]');
          const listBox = await list.boundingBox();
          expect(listBox).not.toBeNull();
          const numbers = page.locator('[data-testid="home-numbers"]');
          await numbers.waitFor();
          expect(await numbers.locator("> div").count()).toBe(4);

          // All four panels are there, with their own empty state in the test database.
          for (const panel of ["waiting", "did", "today", "pinned"]) {
            await page.locator(`[data-testid="home-${panel}-panel"]`).waitFor();
          }
          expect(
            await page.locator('[data-testid="home-panels"] section').count(),
          ).toBe(4);
          await page
            .getByText(expected.waiting, { exact: true })
            .first()
            .waitFor();
          await page
            .getByText(expected.emptyWaiting, { exact: true })
            .waitFor();
          await page.getByText(expected.emptyToday, { exact: true }).waitFor();
          await page.getByText(expected.emptyDid, { exact: true }).waitFor();
          await page.getByText(expected.emptyPinned, { exact: true }).waitFor();

          const bar = page.locator('[data-testid="home-agents-bar"]');
          await bar.waitFor();
          expect(
            Math.round((await bar.boundingBox())?.height ?? 0),
          ).toBeGreaterThan(0);
          expect(
            Math.round(
              (
                await page
                  .locator('[data-testid="home-agents-thumb"]')
                  .boundingBox()
              )?.height ?? 0,
            ),
          ).toBeGreaterThan(0);

          const cards = page.locator('[data-testid="home-agents-list"] > li');
          expect(await cards.count()).toBeGreaterThanOrEqual(16);

          if (width === 1440) {
            expect(Math.round(listBox?.height ?? 0)).toBe(214);
            expect(
              (
                await list.evaluate((el) => getComputedStyle(el).scrollSnapType)
              ).includes("y"),
            ).toBe(true);
            expect(
              await list
                .locator("> li")
                .first()
                .evaluate((el) => getComputedStyle(el).scrollSnapAlign),
            ).toBe("start");
            const xs = await cards.evaluateAll((items) =>
              items
                .slice(0, 4)
                .map((item) => Math.round(item.getBoundingClientRect().x)),
            );
            expect(new Set(xs).size).toBe(4);
            expect(
              Math.round((await cards.first().boundingBox())?.width ?? 0),
            ).toBe(284);
            expect(
              await page.locator('[data-slot="composer-input"]').innerText(),
            ).toContain(expected.placeholder);
          } else {
            // The #492 list, not the 214 box: it fills the first screen and every agent is reachable.
            expect(Math.round(listBox?.height ?? 0)).toBeGreaterThan(214);
            expect(await list.getAttribute("data-home-list")).toBe("scroll");
            const before = await list.evaluate((el) => ({
              clientHeight: el.clientHeight,
              scrollHeight: el.scrollHeight,
              scrollTop: el.scrollTop,
            }));
            expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
            expect(await page.evaluate(() => window.scrollY)).toBe(0);
            // One column of 358 px.
            const xs = await cards.evaluateAll((items) =>
              items
                .slice(0, 2)
                .map((item) => Math.round(item.getBoundingClientRect().x)),
            );
            expect(new Set(xs).size).toBe(1);
            expect(
              Math.round((await cards.first().boundingBox())?.width ?? 0),
            ).toBe(358);
            // The numbers and the panels continue below the list, and the page scrolls to them.
            const panelTop = await page
              .locator('[data-testid="home-waiting-panel"]')
              .evaluate((el) => el.getBoundingClientRect().top);
            expect(panelTop).toBeGreaterThan(
              (listBox?.y ?? 0) + (listBox?.height ?? 0) - 1,
            );
            const scroll = page.locator('[data-testid="home-scroll"]');
            expect(
              await scroll.evaluate(
                (el) => el.scrollHeight > el.clientHeight + 1,
              ),
            ).toBe(true);
            await scroll.evaluate((el) => {
              el.scrollTop = el.scrollHeight;
            });
            await page.waitForTimeout(350);
            const scrollBox = await scroll.boundingBox();
            const pinned = await page
              .locator('[data-testid="home-pinned-panel"]')
              .boundingBox();
            expect(
              (pinned?.y ?? 0) + (pinned?.height ?? 0),
            ).toBeLessThanOrEqual(
              (scrollBox?.y ?? 0) + (scrollBox?.height ?? 0) + 1,
            );
            await scroll.evaluate((el) => {
              el.scrollTop = 0;
            });
            await page.waitForTimeout(200);
          }

          const tone = theme === "dark" ? "escuro" : "claro";
          await page.screenshot({
            path: join(SHOTS, `498-home-${width}-${tone}-${lang}.png`),
            fullPage: width === 1440,
          });

          // The list itself scrolls inside its container; the page does not move on the computer.
          await cards.first().waitFor();
          const composerBefore = await page
            .locator('[data-slot="composer"]')
            .boundingBox();
          await list.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
          await page.waitForTimeout(400);
          expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
          if (width === 1440) {
            expect(await page.evaluate(() => window.scrollY)).toBe(0);
            const composerAfter = await page
              .locator('[data-slot="composer"]')
              .boundingBox();
            expect(
              Math.abs((composerAfter?.y ?? 0) - (composerBefore?.y ?? 0)),
            ).toBeLessThanOrEqual(1);
          }
          await page.screenshot({
            path: join(
              SHOTS,
              `498-home-${width}-${tone}-${lang}-${width === 390 ? "lista" : "rolada"}.png`,
            ),
            fullPage: width === 1440,
          });

          if (width === 390) {
            // The list goes back to its top before the page moves: its bar belongs to the list,
            // not to the numbers screen.
            await list.evaluate((el) => {
              el.scrollTop = 0;
            });
            const scroll = page.locator('[data-testid="home-scroll"]');
            // The numbers start the page's second screen: put them under the bar, not at the
            // absolute bottom where the first row would be clipped.
            await scroll.evaluate((el) => {
              const numbers = el.querySelector('[data-testid="home-numbers"]');
              if (!numbers) return;
              el.scrollTop +=
                numbers.getBoundingClientRect().top -
                el.getBoundingClientRect().top -
                16;
            });
            await page.waitForTimeout(1_200);
            await page.screenshot({
              path: join(SHOTS, `498-home-390-${tone}-${lang}-rolada.png`),
            });
          }
        } finally {
          await context.close();
        }
      }, 180_000);
    }
  }
}
