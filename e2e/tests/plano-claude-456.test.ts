/**
 * #456 on the mounted app: a Claude plan alone is enough to chat.
 *
 * THE CEO'S MAC, as close as this deployment can be: `/api/models` answers what the server now answers
 * for a person whose only AI is a connected Claude plan — `usable: true`, the plan's first model as
 * the default, no installation key — and the conversation must open with that model.
 *
 * WHY THE ROUTE IS FULFILLED. This deployment has no Anthropic login, so a real plan cannot be made
 * here. What is being checked is the screen's half of the contract: given the catalogue the server
 * sends (the unit tests hold the server to producing it), the picker names the plan's model and the
 * composer does not say there is no AI. Before the fix the catalogue said `usable: false` and the
 * same screen said "Nenhum modelo pode rodar ainda" — that is the failure this pins.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURAS_456;

/** The server's own answer for a plan-only person, taken from the fixed catalogue's shape. */
const CATALOGUE = {
  provider: "anthropic",
  source: "you",
  exposure: "direct",
  default: "claude-opus-5-5",
  defaultProvider: "claude-code",
  choosable: true,
  usable: true,
  accountBacked: false,
  models: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      tier: "current",
      isNew: false,
      vendor: "Anthropic",
      provider: "claude-code",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "max",
      account: {
        id: "plan-1",
        label: "pessoa@exemplo.com",
        via: "subscription",
      },
    },
  ],
};

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let channelId = "";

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
  const agentId = (Array.isArray(agents) ? agents : agents.agents)[0]?.id;
  if (!agentId) throw new Error("the deployment has no agent for a channel");
  const created = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`channel: ${created.status()}`);
  channelId = ((await created.json()) as { channel: { id: string } }).channel
    .id;
  adminState = await admin.storageState();
  await admin.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

test("a conversation opens with the plan's model and no 'no model' warning", async () => {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
    storageState: adminState,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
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

  /*
   * The header names the model the picker would use. Waiting for it is the assertion that survives a
   * slow first render: a screen that never draws it fails here rather than passing on an empty body.
   */
  await page
    .getByText("Claude Opus 5.5", { exact: false })
    .first()
    .waitFor({ timeout: 60_000 });

  const body = await page.locator("body").innerText();
  expect(body).not.toContain("Nenhum modelo pode rodar");
  expect(body).not.toContain("No model can run yet");
  expect(body).toContain("Claude Opus 5.5");

  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, "456-conversa.png") });
    // The picker itself: the same control a person clicks to choose Opus 5.5.
    await page
      .getByRole("button", { name: /Claude Opus/i })
      .first()
      .click();
    await page
      .getByRole("option", { name: /Claude Opus 5\.5/ })
      .first()
      .waitFor({ timeout: 30_000 });
    await page.screenshot({ path: join(SHOTS, "456-seletor.png") });
  }

  await context.close();
}, 300_000);
