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
 * The captures for #482 and #484: the full grid (1440/390, light/dark, pt/en), the conversation
 * with the keyboard's room, and the Tasks badge with 0, 3 and 12 pending.
 *
 * It runs inside the mounted-app harness, with real data and the installed iPhone emulated the only
 * way a browser can be: an iPhone user agent, `navigator.standalone`, and no `userAgentData` — the
 * same evidence `shared/device.ts` reads. Only the tasks list is answered by a fixture here, so the
 * badge can be photographed at its three counts without twelve real tasks.
 */

const BASE = e2eConfig.baseURL;
const SHOTS =
  process.env.CAPTURES_482_484 ??
  join(import.meta.dir, "../../.e2e-captures/482-484");
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

let browser: Browser;
let adminState: Awaited<BrowserContext["storageState"]>;
const bot = { agentId: "", channelId: "" };

beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/sign`, { waitUntil: "domcontentloaded" });
  await page
    .locator('input[type="email"]')
    .waitFor({ state: "visible", timeout: 120_000 });
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Marta",
      roleDescription: "Organiza o dia e as tarefas.",
      title: "Assistente pessoal",
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent: ${created.status()}`);
  bot.agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  const main = await page.request.get(
    `${BASE}/api/channels/${bot.agentId}/main`,
  );
  if (!main.ok()) throw new Error(`main: ${main.status()}`);
  bot.channelId = (
    (await main.json()) as { channel: { id: string } }
  ).channel.id;
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser.close();
});

type Cell = {
  width: 1440 | 390;
  theme: "light" | "dark";
  locale: "pt-BR" | "en";
};

const CELLS: Cell[] = [];
for (const width of [1440, 390] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      CELLS.push({ locale, theme, width });
    }
  }
}

/** A context for one cell; only the 390 ones are the installed iPhone. */
async function contextFor(cell: Cell): Promise<BrowserContext> {
  const mobile = cell.width === 390;
  const context = await browser.newContext({
    baseURL: BASE,
    deviceScaleFactor: mobile ? 3 : 1,
    hasTouch: mobile,
    isMobile: mobile,
    locale: cell.locale,
    storageState: adminState,
    userAgent: mobile ? IPHONE : undefined,
    viewport: { height: mobile ? 844 : 900, width: cell.width },
  });
  await context.addInitScript(
    (value: { locale: string; theme: string; mobile: boolean }) => {
      if (value.mobile) {
        // Without this, Playwright's Chromium says "macOS" and the app would draw a computer.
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
    { locale: cell.locale, mobile, theme: cell.theme },
  );
  return context;
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(SHOTS, `${name}.png`) });

/** The bar's four labels, each on one line, as the person sees them. */
async function tabGeometry(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLAnchorElement>(".phone-tab")].map(
      (tab) => {
        const label = tab.querySelector<HTMLElement>("span:last-child");
        const box = label?.getBoundingClientRect();
        return {
          cut: label ? label.scrollWidth > label.clientWidth + 1 : false,
          height: box?.height ?? 0,
          text: label?.textContent ?? "",
        };
      },
    ),
  );
}

test("#482: Home and the conversation, 1440 and 390, light and dark, pt and en", async () => {
  for (const cell of CELLS) {
    const context = await contextFor(cell);
    const page = await context.newPage();
    const suffix = `${cell.width}-${cell.theme === "dark" ? "escuro" : "claro"}-${cell.locale === "pt-BR" ? "pt" : "en"}`;
    try {
      await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
      await page
        .locator('section[aria-labelledby="gallery-own-heading"]', {
          has: page.getByRole("link", { name: /Marta/ }),
        })
        .waitFor({ timeout: 60_000 });
      await page.waitForTimeout(700);
      await shot(page, `482-inicio-${suffix}`);

      await page.goto(`${BASE}/channel/${bot.channelId}`, {
        waitUntil: "domcontentloaded",
      });
      await page.locator('[data-slot="composer-column"]').waitFor({
        timeout: 60_000,
      });
      await page.waitForTimeout(900);
      await shot(page, `482-conversa-${suffix}`);
    } finally {
      await context.close();
    }
  }
}, 300_000);

test("#484: the bar on Home and gone in the conversation, with and without the keyboard", async () => {
  for (const cell of CELLS) {
    const context = await contextFor(cell);
    const page = await context.newPage();
    const suffix = `${cell.width}-${cell.theme === "dark" ? "escuro" : "claro"}-${cell.locale === "pt-BR" ? "pt" : "en"}`;
    try {
      await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
      await page
        .locator('section[aria-labelledby="gallery-own-heading"]', {
          has: page.getByRole("link", { name: /Marta/ }),
        })
        .waitFor({ timeout: 60_000 });
      await page.waitForTimeout(700);
      await shot(page, `484-inicio-${suffix}`);

      if (cell.width === 390) {
        const labels = await tabGeometry(page);
        expect(labels.map((label) => label.text)).toEqual(
          cell.locale === "pt-BR"
            ? ["Conversas", "Tarefas", "Agentes", "Rotinas"]
            : ["Chats", "Tasks", "Agents", "Routines"],
        );
        for (const label of labels) {
          // One line and whole: the bar never ellipsises a tab's name at 390.
          expect(label.cut, `${label.text} ${suffix}`).toBe(false);
        }
      }

      await page.goto(`${BASE}/channel/${bot.channelId}`, {
        waitUntil: "domcontentloaded",
      });
      await page.locator('[data-slot="composer-column"]').waitFor({
        timeout: 60_000,
      });
      await page.waitForTimeout(900);
      expect(await page.locator('[data-slot="phone-tabs"]').count()).toBe(0);
      await shot(page, `484-conversa-${suffix}`);

      if (cell.width === 390) {
        // The visual viewport the soft keyboard leaves behind, and the field with focus.
        await page.setViewportSize({ height: 520, width: 390 });
        await page.locator('[data-slot="composer-input"]').click();
        await page.waitForTimeout(500);
        expect(await page.locator('[data-slot="phone-tabs"]').count()).toBe(0);
        await shot(page, `484-conversa-teclado-${suffix}`);
        await page.setViewportSize({ height: 844, width: 390 });
      }
    } finally {
      await context.close();
    }
  }
}, 300_000);

test("#484: the Tasks badge at 0, 3 and 12 pending, on the installed iPhone", async () => {
  const task = (index: number) => ({
    agentId: "assistant",
    channelId: `fixture-channel-${index}`,
    createdAt: "2026-11-24T09:00:00.000Z",
    failedAt: null,
    failure: null,
    id: `fixture-task-${index}`,
    next: null,
    origin: "check_in",
    resolvedAt: null,
    sourceApp: null,
    sourceLink: null,
    status: "ready_for_review",
    suggestionId: null,
    threadId: null,
    title: `Pendência ${index}`,
    updatedAt: "2026-11-24T09:00:00.000Z",
    why: null,
  });
  for (const pending of [0, 3, 12]) {
    for (const theme of ["light", "dark"] as const) {
      for (const locale of ["pt-BR", "en"] as const) {
        const context = await contextFor({
          locale,
          theme,
          width: 390,
        });
        const page = await context.newPage();
        try {
          await page.route("**/api/tasks", (route) =>
            route.fulfill({
              json: {
                tasks: Array.from({ length: pending }, (_, index) =>
                  task(index),
                ),
              },
            }),
          );
          await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
          await page
            .locator('section[aria-labelledby="gallery-own-heading"]', {
              has: page.getByRole("link", { name: /Marta/ }),
            })
            .waitFor({ timeout: 60_000 });
          await page.waitForTimeout(700);
          const tasks = page.locator('[data-slot="phone-tabs"] a', {
            hasText: locale === "pt-BR" ? "Tarefas" : "Tasks",
          });
          if (pending === 0) {
            expect(await tasks.getAttribute("aria-label")).toBeNull();
          } else {
            expect(await tasks.getAttribute("aria-label")).toBe(
              locale === "pt-BR"
                ? `Tarefas, ${pending} esperando você`
                : `Tasks, ${pending} waiting for you`,
            );
            expect(await tasks.innerText()).toContain(
              pending > 9 ? "9+" : String(pending),
            );
          }
          await shot(
            page,
            `484-selo-${pending}-390-${theme === "dark" ? "escuro" : "claro"}-${locale === "pt-BR" ? "pt" : "en"}`,
          );
        } finally {
          await context.close();
        }
      }
    }
  }
}, 300_000);
