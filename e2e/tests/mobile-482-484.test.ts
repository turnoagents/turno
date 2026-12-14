import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #482 and #484, on the phone the CEO reported them from.
 *
 * #482: on Home, a tap on one of "Your agents" opens the conversation the Bot lives in — with the
 * main already made, without it (the first tap makes it), and the second tap always opens the same
 * one instead of making another.
 *
 * #484: inside a conversation on the installed iPhone the tab bar is gone and the message pill comes
 * down to the home indicator; the four tabs are Conversations, Tasks, Agents and Routines; Tasks
 * lights on every tasks address; Settings is still two taps from Home, in the drawer.
 */

const BASE = e2eConfig.baseURL;
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

let browser: Browser;
let adminState: Awaited<BrowserContext["storageState"]>;
const withMain = { agentId: "", channelId: "" };
const withoutMain = { agentId: "", channelId: "" };
const group = { agentId: "", channelId: "" };

async function agent(page: Page, name: string, title: string) {
  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name,
      roleDescription: "Responda em português.",
      title,
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent ${name}: ${created.status()}`);
  return ((await created.json()) as { agent: { id: string } }).agent.id;
}

async function direct(page: Page, agentId: string) {
  const main = await page.request.get(`${BASE}/api/channels/${agentId}/main`);
  if (!main.ok()) throw new Error(`main ${agentId}: ${main.status()}`);
  const channel = ((await main.json()) as { channel: { id: string } }).channel;
  return channel.id;
}

async function groupChannel(page: Page, agentIds: string[]) {
  const created = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`group: ${created.status()}`);
  return ((await created.json()) as { channel: { id: string } }).channel.id;
}

beforeAll(async () => {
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

  withMain.agentId = await agent(
    page,
    "QA 482 Com Principal",
    "Já tem conversa",
  );
  withMain.channelId = await direct(page, withMain.agentId);

  withoutMain.agentId = await agent(
    page,
    "QA 482 Sem Principal",
    "Ainda não tem conversa",
  );

  group.agentId = await agent(page, "QA 484 Do Grupo", "Grupo");
  group.channelId = await groupChannel(page, [withMain.agentId, group.agentId]);

  await context.close();
}, 240_000);

afterAll(async () => {
  await browser.close();
});

/** The installed iPhone: its browser, its standalone flag, and the notch the app draws for. */
async function iphone(theme: "light" | "dark" = "light") {
  const context = await browser.newContext({
    baseURL: BASE,
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
    locale: "pt-BR",
    storageState: adminState,
    userAgent: IPHONE,
    viewport: { height: 844, width: 390 },
  });
  await context.addInitScript((value) => {
    // Playwright's Chromium answers `userAgentData` with "macOS"; without the iPhone's own user
    // agent the app would decide this is a computer. Safari has no structured answer at all.
    Object.defineProperty(navigator, "userAgentData", {
      configurable: true,
      get: () => undefined,
    });
    Object.defineProperty(navigator, "standalone", {
      configurable: true,
      get: () => true,
    });
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", value);
  }, theme);
  return context;
}

const bar = (page: Page) => page.locator('[data-slot="phone-tabs"]');

test("#482: tapping a Bot on Home opens its conversation, not its settings", async () => {
  const context = await iphone();
  const page = await context.newPage();
  try {
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("link", { name: /QA 482 Com Principal/ })
      .click({ timeout: 60_000 });
    await page.waitForURL(`**/channel/${withMain.channelId}`, {
      timeout: 30_000,
    });

    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("link", { name: /QA 482 Com Principal/ })
      .click({ timeout: 60_000 });
    await page.waitForURL(`**/channel/${withMain.channelId}`, {
      timeout: 30_000,
    });
    expect(new URL(page.url()).pathname).toBe(`/channel/${withMain.channelId}`);
  } finally {
    await context.close();
  }
}, 180_000);

test("#482: without a main, the first tap makes it and the second opens the same one", async () => {
  const context = await iphone();
  const page = await context.newPage();
  try {
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("link", { name: /QA 482 Sem Principal/ })
      .click({ timeout: 60_000 });
    await page.waitForURL(/\/channel\/[^/]+$/, { timeout: 30_000 });
    const made = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(made).not.toBe("new");

    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("link", { name: /QA 482 Sem Principal/ })
      .click({ timeout: 60_000 });
    await page.waitForURL(`**/channel/${made}`, { timeout: 30_000 });

    const main = await page.request.get(
      `${BASE}/api/channels/${withoutMain.agentId}/main`,
    );
    const channel = ((await main.json()) as { channel: { id: string } })
      .channel;
    expect(channel.id).toBe(made);
  } finally {
    await context.close();
  }
}, 180_000);

test("#484: the bar leaves the conversation, the pill comes down, and four tabs stay on the lists", async () => {
  const context = await iphone();
  const page = await context.newPage();
  try {
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await bar(page).waitFor({ timeout: 60_000 });
    const labels = await bar(page)
      .locator("a > span:last-child")
      .allTextContents();
    expect(labels).toEqual(["Conversas", "Tarefas", "Agentes", "Rotinas"]);
    expect(await bar(page).getByText("Configurações").count()).toBe(0);

    // A direct conversation: no bar, and the pill sits just above the home indicator's gap.
    await page.goto(`${BASE}/channel/${withMain.channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator('[data-slot="composer-column"]').waitFor({
      timeout: 60_000,
    });
    expect(await bar(page).count()).toBe(0);
    expect(
      await page.evaluate(() =>
        document.documentElement.getAttribute("data-phone-tabs"),
      ),
    ).toBe("off");
    const clear = await page.evaluate(() =>
      Number.parseFloat(
        getComputedStyle(document.querySelector("[data-page]") as HTMLElement)
          .paddingBottom,
      ),
    );
    expect(clear).toBeLessThan(24);
    const pill = await page
      .locator('[data-slot="composer-column"]')
      .boundingBox();
    expect(pill).not.toBeNull();
    expect((pill?.y ?? 0) + (pill?.height ?? 0)).toBeGreaterThan(844 - 48);

    // A group conversation, the same manner. Its route draws the shared compact composer without
    // the single-Bot column's slot, so the composer itself proves the page has settled.
    await page.goto(`${BASE}/group/${group.channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator('[data-slot="composer"]').waitFor({ timeout: 60_000 });
    expect(await bar(page).count()).toBe(0);

    // The new-conversation page is the start of one, so the bar is there.
    await page.goto(`${BASE}/channel/new`, { waitUntil: "domcontentloaded" });
    await bar(page).waitFor({ timeout: 30_000 });

    // Every tasks address lights Tasks, not only the board.
    await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
    await bar(page).waitFor({ timeout: 30_000 });
    expect(
      await bar(page)
        .getByRole("link", { name: /Tarefas/ })
        .getAttribute("aria-current"),
    ).toBe("page");

    // Settings is two taps from Home: the menu button, then the drawer's row.
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: /Abrir navegação|Open navigation/ })
      .first()
      .click();
    await page.getByRole("link", { name: "Configurações" }).click();
    await page.waitForURL("**/settings", { timeout: 30_000 });
    await bar(page).waitFor({ timeout: 30_000 });

    // And coming back to Home brings the bar without the conversation's reserve.
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await bar(page).waitFor({ timeout: 30_000 });
    expect(
      await page.evaluate(() =>
        document.documentElement.hasAttribute("data-phone-tabs"),
      ),
    ).toBe(false);
  } finally {
    await context.close();
  }
}, 240_000);
