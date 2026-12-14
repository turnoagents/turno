/**
 * #544 on the mounted app: two working accounts, one of them mid-listing.
 *
 * The catalogue the server answers is fulfilled here because this deployment holds no CommandCode
 * key nor ChatGPT plan. What is checked is the screen's half: with two connected accounts, the
 * selector draws BOTH — including the one whose `/models` came back empty — and the new Bot opens
 * on a model a working account serves.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURAS_544;

const CATALOGUE = {
  provider: "openai",
  source: "gateway",
  exposure: "all",
  default: "deepseek/deepseek-v4.1-flash",
  defaultProvider: "commandcode",
  choosable: true,
  usable: true,
  accountBacked: true,
  accounts: [
    {
      id: "acc-cc",
      label: "CommandCode",
      via: "key",
      provider: "commandcode",
      modelsListed: true,
    },
    {
      id: "acc-gpt",
      label: "ChatGPT",
      via: "subscription",
      provider: "openai",
      modelsListed: true,
    },
  ],
  models: [
    {
      id: "deepseek/deepseek-v4.1-flash",
      label: "DeepSeek V4.1 Flash",
      tier: "current",
      isNew: true,
      vendor: "deepseek",
      provider: "commandcode",
      efforts: ["max"],
      defaultEffort: "max",
      account: { id: "acc-cc", label: "CommandCode", via: "key" },
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      tier: "current",
      isNew: false,
      vendor: "openai",
      provider: "openai",
      efforts: ["low", "high"],
      defaultEffort: "low",
      account: { id: "acc-gpt", label: "ChatGPT", via: "subscription" },
    },
  ],
};

/** The same catalogue with the ChatGPT plan's listing refused, the state #544 is about. */
const PARTIAL = {
  ...CATALOGUE,
  accounts: [
    CATALOGUE.accounts[0],
    { ...CATALOGUE.accounts[1], modelsListed: false },
  ],
  models: [CATALOGUE.models[0]],
};

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let channelId = "";
let agentId = "";

beforeAll(async () => {
  browser = await chromium.launch();
  const admin = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  const page = await admin.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  const agents = (await (
    await page.request.get(`${BASE}/api/agents`)
  ).json()) as { id: string }[] | { agents: { id: string }[] };
  agentId = (Array.isArray(agents) ? agents : agents.agents)[0]?.id ?? "";
  if (!agentId) throw new Error("the deployment has no agent for a channel");
  const created = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  channelId = ((await created.json()) as { channel: { id: string } }).channel
    .id;
  adminState = await admin.storageState();
  await admin.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

const SHAPES = [
  { size: [1440, 900], theme: "light", label: "1440-claro" },
  { size: [1440, 900], theme: "dark", label: "1440-escuro" },
  { size: [390, 844], theme: "light", label: "390-claro" },
  { size: [390, 844], theme: "dark", label: "390-escuro" },
] as const;
const LOCALES = ["pt-BR", "en"] as const;

test("both accounts are selectable, each with its models", async () => {
  for (const locale of LOCALES) {
    for (const shape of SHAPES) {
      const context = await browser.newContext({
        baseURL: BASE,
        viewport: { width: shape.size[0], height: shape.size[1] },
        colorScheme: shape.theme === "dark" ? "dark" : "light",
        storageState: adminState,
        ...(shape.size[0] === 390 ? { isMobile: true, hasTouch: true } : {}),
      });
      await context.addInitScript(
        ([theme, language]) => {
          localStorage.setItem("openbot.locale", language);
          localStorage.setItem("openbot-theme", theme);
        },
        [shape.theme, locale],
      );
      await context.route("**/api/models", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(CATALOGUE),
        }),
      );
      const page = await context.newPage();
      await page.goto(`${BASE}/channel/${channelId}`, {
        waitUntil: "domcontentloaded",
      });
      const chip = page.locator('[data-slot="conversation-model"]').first();
      const chipBefore = await chip.innerText();
      await chip.click();
      const chatGpt =
        shape.size[0] === 390
          ? page.getByRole("tab", { name: /ChatGPT/ }).last()
          : page.getByRole("tab", { name: /ChatGPT/ }).first();
      await chatGpt.waitFor({ timeout: 60_000 });
      expect(await page.getByRole("tab").count()).toBeGreaterThanOrEqual(2);
      /*
       * THE CHIP KEEPS THE SAVED PAIR (#544). The catalogue's default is the CommandCode model;
       * browsing the ChatGPT tab changes the listed models, not the conversation. On a phone the
       * chip shows the model alone, so the account is checked at 1440.
       */
      if (shape.size[0] === 1440) {
        expect(chipBefore).toContain("CommandCode");
        expect(await chip.innerText()).toContain("CommandCode");
        expect(await chip.innerText()).not.toContain("ChatGPT");
      }
      /*
       * THE SECOND ACCOUNT'S OWN PANEL, which is what the issue is about: choosing ChatGPT shows
       * its models. The click is retried because the popup mounts under the pointer.
       */
      await chatGpt.click();
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('[role="tab"]')].some(
            (tab) =>
              tab.getAttribute("aria-selected") === "true" &&
              /ChatGPT/.test(tab.getAttribute("aria-label") ?? ""),
          ),
        null,
        { timeout: 30_000 },
      );
      await page.getByText("GPT-6 Luna").first().waitFor({ timeout: 30_000 });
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
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({
          path: join(
            SHOTS,
            `544-contas-${shape.label}-${locale === "en" ? "en" : "pt"}.png`,
          ),
        });
      }
      await context.close();
    }
  }
}, 600_000);

test("an account whose listing failed is still drawn, and says so", async () => {
  for (const locale of LOCALES) {
    for (const shape of SHAPES) {
      const context = await browser.newContext({
        baseURL: BASE,
        viewport: { width: shape.size[0], height: shape.size[1] },
        colorScheme: shape.theme === "dark" ? "dark" : "light",
        storageState: adminState,
        ...(shape.size[0] === 390 ? { isMobile: true, hasTouch: true } : {}),
      });
      await context.addInitScript(
        ([theme, language]) => {
          localStorage.setItem("openbot.locale", language);
          localStorage.setItem("openbot-theme", theme);
        },
        [shape.theme, locale],
      );
      await context.route("**/api/models", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(PARTIAL),
        }),
      );
      const page = await context.newPage();
      await page.goto(`${BASE}/channel/${channelId}`, {
        waitUntil: "domcontentloaded",
      });
      const chip = page.locator('[data-slot="conversation-model"]').first();
      const chipBefore = await chip.innerText();
      await chip.click();
      const chatGpt = page.getByRole("tab", { name: /ChatGPT/ }).first();
      await chatGpt.waitFor({ timeout: 60_000 });
      await chatGpt.click();
      if (shape.size[0] === 1440) {
        expect(chipBefore).toContain("CommandCode");
        expect(await chip.innerText()).toContain("CommandCode");
        expect(await chip.innerText()).not.toContain("ChatGPT");
      }
      const said =
        locale === "en"
          ? "This account's models couldn't be read. Try again in a moment."
          : "Não foi possível ler os modelos desta conta. Tente de novo em instantes.";
      await page.getByText(said).waitFor({ timeout: 30_000 });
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
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({
          path: join(
            SHOTS,
            `544-listagem-falhou-${shape.label}-${locale === "en" ? "en" : "pt"}.png`,
          ),
        });
      }
      await context.close();
    }
  }
}, 600_000);
