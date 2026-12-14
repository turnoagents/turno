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
 * The Agent tab of a conversation's panel (A1, part 2): Knowledge, Memories and Approval rules open
 * inside the column, the rows show what is set, and "‹ Voltar" returns to the rows while the chat
 * stays on screen. Team edition, signed in as the administrator the suite seeds.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = join(
  import.meta.dir,
  "../../../../plataforma-agentes-screenshots/agent-panel-part2-prisma",
);
mkdirSync(SHOTS, { recursive: true });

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

async function panelPage(
  theme: "light" | "dark",
  viewport: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    storageState: adminState,
  });
  await context.addInitScript((value) => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", value);
    localStorage.setItem("openbot.conversation-panel-tab", "agent");
  }, theme);
  // A conversation with the first Bot the admin can see: the panel only exists on a real channel.
  const agentsRes = await context.request.get(`${BASE}/api/agents`);
  const agentsBody = (await agentsRes.json()) as
    | { id: string }[]
    | { agents: { id: string }[] };
  const agents = Array.isArray(agentsBody) ? agentsBody : agentsBody.agents;
  const channelRes = await context.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agents[0]?.id] },
  });
  expect(channelRes.ok()).toBe(true);
  const created = (await channelRes.json()) as {
    id?: string;
    channel?: { id: string };
  };
  const channelId = created.id ?? created.channel?.id;
  expect(channelId).toBeTruthy();
  const page = await context.newPage();
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  // The panel starts closed; its header button opens it on the tab stored above.
  await page
    .getByRole("button", { name: /^(Painel|Mostrar painel)$/ })
    .first()
    .click({ timeout: 30000 });
  return { context, page };
}

function shot(page: Page, name: string) {
  return page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false });
}

const panel = (page: Page) => page.locator('section[aria-label="Agente"]');

test("Knowledge, Memories and Approval rules open and return inside the panel", async () => {
  const { context, page } = await panelPage("light", e2eConfig.desktop);
  try {
    await panel(page)
      .first()
      .waitFor({ state: "visible", timeout: 30000 })
      .catch(async (error) => {
        await shot(page, "debug-sem-painel");
        throw error;
      });
    await panel(page)
      .getByRole("button", { name: /Instruções/ })
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    // The rows are drawn with their values; the Model row is the first to settle.
    await panel(page)
      .getByText("Modelo", { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    await page.waitForTimeout(500);
    await shot(page, "rows-1440-claro");
    for (const label of [
      "Conhecimento",
      "Memórias",
      "Habilidades e acesso",
      "Regras de aprovação",
    ]) {
      // Memories need the Intelligence licence, which this stack does not have: the row is absent
      // here, and the check for it runs on a deployment that offers memory.
      if (
        (await panel(page)
          .getByRole("button", { name: new RegExp(label) })
          .count()) === 0
      ) {
        if (label === "Memórias") continue;
        throw new Error(`no ${label} row in the Agent tab`);
      }
      await panel(page)
        .getByRole("button", { name: new RegExp(label) })
        .first()
        .click();
      await page
        .getByRole("heading", { name: label, exact: true })
        .waitFor({ state: "visible", timeout: 15000 });
      // The access list and the knowledge list load after their titles; the shot waits for them.
      if (label === "Habilidades e acesso")
        await page
          .getByText(/Revise os apps e habilidades|Nenhum app ainda|Apps que/)
          .first()
          .waitFor({ state: "visible", timeout: 30000 });
      // The knowledge detail is loaded when its empty state or its list shows, not its skeleton.
      if (label === "Conhecimento")
        await page
          .getByText(/Nenhuma base da empresa ainda|Bases da empresa/)
          .first()
          .waitFor({ state: "visible", timeout: 30000 });
      await shot(
        page,
        `detail-${label.replace(/\s+/g, "-").toLowerCase()}-1440-claro`,
      );
      // The conversation column is still there while the detail is open.
      expect(await page.getByRole("textbox").count()).toBeGreaterThan(0);
      await panel(page).getByRole("button", { name: "Voltar" }).click();
      await panel(page)
        .getByRole("button", { name: new RegExp(label) })
        .first()
        .waitFor({ state: "visible", timeout: 15000 });
    }
  } finally {
    await context.close();
  }
}, 180000);

test("the rows show what is set on the mobile width in dark mode", async () => {
  const { context, page } = await panelPage("dark", e2eConfig.mobile);
  try {
    await panel(page).first().waitFor({ state: "visible", timeout: 30000 });
    await panel(page)
      .getByRole("button", { name: /Instruções/ })
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    await shot(page, "rows-390-escuro");
    await panel(page)
      .getByRole("button", { name: /Conhecimento/ })
      .first()
      .click();
    await page
      .getByRole("heading", { name: "Conhecimento", exact: true })
      .waitFor({ state: "visible", timeout: 15000 });
    await page
      .getByText(/Nenhuma base da empresa ainda|Bases da empresa/)
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    await shot(page, "detail-conhecimento-390-escuro");
  } finally {
    await context.close();
  }
}, 180000);

test("the rows and the approval rules read in dark mode at 1440", async () => {
  const { context, page } = await panelPage("dark", e2eConfig.desktop);
  try {
    await panel(page)
      .getByRole("button", { name: /Instruções/ })
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    await page.waitForTimeout(500);
    await shot(page, "rows-1440-escuro");
    await panel(page)
      .getByRole("button", { name: /Regras de aprovação/ })
      .first()
      .click();
    await page
      .getByRole("heading", { name: "Regras de aprovação", exact: true })
      .waitFor({ state: "visible", timeout: 15000 });
    await shot(page, "detail-regras-de-aprovacao-1440-escuro");
  } finally {
    await context.close();
  }
}, 180000);
