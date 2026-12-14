/**
 * #229 addendum: "crie uma tarefa X para a Iris com prazo sexta" becomes a board card.
 *
 * The fake model calls `board_create`; the test reads `GET /api/board/cards`, the same read the
 * screen uses, so it proves the tool, the person/agent resolution and the date field together.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
import {
  seedFakePlanForEmail,
  waitForFakePlanListed,
} from "../support/fake-plan";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const AGENT = "Iris";

let browser: Browser;
let page: Page;
let channelId = "";

function browserPath(): string | undefined {
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  try {
    const dir = readdirSync(cache)
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .sort()
      .at(-1);
    return dir
      ? join(
          cache,
          dir,
          "chrome-headless-shell-mac-arm64",
          "chrome-headless-shell",
        )
      : undefined;
  } catch {
    return undefined;
  }
}

async function send(prompt: string): Promise<void> {
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000,
  });
  await page.waitForTimeout(1800);
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 10_000 });
  await box.fill(prompt, { timeout: 10_000 });
  await page.keyboard.press("Enter");
}

beforeAll(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath: browserPath(),
  });
  const context = await browser.newContext({
    viewport: e2eConfig.desktop,
    baseURL: BASE,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
  });
  page = await context.newPage();
  /*
   * BEFORE THE SIGN-IN. The initial `/` load reads the catalogue into a 30 s cache; seeded after
   * it, the account's model is not offered when the panel saves the pick. The helper waits for
   * the server to list the account's model before the Bot is pinned to it.
   */
  const { accountId } = seedFakePlanForEmail(ADMIN_EMAIL);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await waitForFakePlanListed(page, BASE, accountId);

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: AGENT,
      title: AGENT,
      roleDescription: "Agente que cria tarefas no quadro.",
      visibility: "public",
    },
  });
  if (!created.ok())
    throw new Error(`agent: ${created.status()} ${await created.text()}`);
  const agentId = ((await created.json()) as { agent: { id: string } }).agent
    .id;

  const pinned = await page.request.patch(`${BASE}/api/agents/${agentId}`, {
    data: {
      model: { provider: "openai", model: "gpt-6-luna", accountId },
    },
  });
  if (!pinned.ok())
    throw new Error(`plan: ${pinned.status()} ${await pinned.text()}`);

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok())
    throw new Error(`channel: ${channel.status()} ${await channel.text()}`);
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

test("the agent creates a card with a person/agent assignee and a due date", async () => {
  await send(
    `crie uma tarefa Revisar o contrato para a ${AGENT} com prazo sexta`,
  );
  const deadline = Date.now() + 90_000;
  let card: Record<string, unknown> | undefined;
  while (Date.now() < deadline) {
    const response = await page.request.get(`${BASE}/api/board/cards`);
    const body = (await response.json()) as {
      cards?: Array<Record<string, unknown>>;
    };
    card = body.cards?.find(
      (candidate) => candidate.title === "Revisar o contrato",
    );
    if (card) break;
    await Bun.sleep(1500);
  }
  expect(card).toBeDefined();
  expect(card).toMatchObject({
    status: "backlog",
    assignee: { kind: "agent", name: AGENT },
  });
  const due = new Date(`${String(card?.dueOn)}T00:00:00Z`);
  expect(due.getUTCDay()).toBe(5);
  expect(String(card?.code)).toMatch(/^TUR-\d+$/);
}, 120_000);
