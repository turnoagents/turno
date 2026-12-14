/**
 * #235: a message found in a group opens the group at that message.
 *
 * The search window and the group transcript run against the real app and database; the message is
 * seeded in `group_messages`, which is the table the search reads for a group. The capture shows the
 * result row with the group's faces and the short date, and the group opened with the message
 * highlighted.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const OUT = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-11-17/235b-prisma/capturas",
);

const A = "QA-235-Iris";
const B = "QA-235-Atlas";
const GROUP = "Projeto Atlas";
const MESSAGE = "O projeto do grupo foi aprovado na reunião de ontem.";

let browser: Browser;
let context: BrowserContext;
let page: Page;
let channelId = "";
let messageId = "";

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

function psql(sql: string): void {
  const container = process.env.E2E_DB_CONTAINER;
  const database = process.env.E2E_DB_NAME;
  const user = process.env.E2E_DB_USER;
  const password = process.env.E2E_DB_PASSWORD;
  if (!container || !database || !user || !password)
    throw new Error("the e2e database environment is incomplete");
  const result = spawnSync({
    cmd: [
      "docker",
      "exec",
      "-e",
      `PGPASSWORD=${password}`,
      container,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      user,
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 500)}`);
}

async function createAgent(name: string): Promise<string> {
  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name,
      title: name,
      roleDescription:
        "Agente de teste da busca em grupo. Responda em português.",
      visibility: "public",
    },
  });
  if (!created.ok())
    throw new Error(
      `agent ${name}: ${created.status()} ${await created.text()}`,
    );
  return ((await created.json()) as { agent: { id: string } }).agent.id;
}

beforeAll(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath: browserPath(),
  });
  context = await browser.newContext({
    viewport: e2eConfig.desktop,
    baseURL: BASE,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  page = await context.newPage();
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);

  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id;
  if (!userId) throw new Error("the admin session has no user id");

  const agentA = await createAgent(A);
  const agentB = await createAgent(B);
  const created = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentA, agentB], title: GROUP },
  });
  if (!created.ok())
    throw new Error(`group: ${created.status()} ${await created.text()}`);
  channelId = ((await created.json()) as { channel: { id: string } }).channel
    .id;
  messageId = `msg-235b-group-${Date.now()}`;
  psql(
    `insert into group_messages
       (id, channel_id, owner_user_id, agent_id, text, status, created_at)
     values ('${messageId}', '${channelId}', '${userId}', null,
             '${MESSAGE}', 'completed', now() - interval '1 day')`,
  );

  /*
   * A direct conversation beside the group, so the window shows both faces: one Bot's, and the
   * group's. The search copy is the table the direct query reads; the thread and its mapping are
   * what makes the row reachable by this person.
   */
  const direct = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentA], title: "Conversa da Iris" },
  });
  if (!direct.ok())
    throw new Error(
      `direct channel: ${direct.status()} ${await direct.text()}`,
    );
  const directChannel = (
    (await direct.json()) as {
      channel: { id: string; threadId: string };
    }
  ).channel;
  psql(
    `insert into local_thread (id, user_id, agent_id)
     values ('${directChannel.threadId}', '${userId}', '${agentA}')
     on conflict (id) do nothing;
     insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${directChannel.id}', '${directChannel.threadId}')
     on conflict do nothing;
     insert into thread_message_search
       (thread_id, message_id, agent_id, role, text, created_at, ordinal)
     values ('${directChannel.threadId}', '${messageId}-direct', '${agentA}',
             'user', 'O projeto da conversa direta foi aprovado.',
             now() - interval '1 day', 0)`,
  );
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

async function openSearch(target: Page): Promise<void> {
  await target.keyboard.press("Meta+K");
  const input = target.getByTestId("app-search-input");
  await input.waitFor({ timeout: 20_000 });
  await input.fill("projeto");
}

async function findGroupResult(target: Page) {
  const result = target
    .getByTestId("app-search-result")
    .filter({ hasText: "reunião" })
    .first();
  await result.waitFor({ timeout: 30_000 });
  return result;
}

test("the search finds the group message and opens the group at it", async () => {
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1_500);
  await openSearch(page);
  const result = await findGroupResult(page);
  expect(await result.innerText()).toContain("projeto");
  expect(await result.innerText()).toContain("ontem");
  await result.click();
  await page.waitForURL(new RegExp(`/group/${channelId}`), {
    timeout: 20_000,
  });
  await page
    .locator(`[data-message-id="${messageId}"]`)
    .waitFor({ timeout: 20_000 });
  await page.waitForFunction(
    (id) =>
      Boolean(
        document.querySelector(`[data-message-id="${CSS.escape(id)}"] .ring-2`),
      ),
    messageId,
    { timeout: 10_000 },
  );
  expect(
    await page.locator(`[data-message-id="${messageId}"]`).innerText(),
  ).toContain("projeto");
}, 120_000);

test("the group result and the highlight read at 1440 and 390, light and dark", async () => {
  mkdirSync(OUT, { recursive: true });
  for (const width of [1440, 390]) {
    for (const scheme of ["light", "dark"] as const) {
      const target = await context.newPage();
      await target.setViewportSize({
        width,
        height: width === 390 ? 844 : 900,
      });
      await target.emulateMedia({ colorScheme: scheme });
      await target.addInitScript((theme) => {
        localStorage.setItem("openbot.locale", "pt-BR");
        localStorage.setItem("openbot.theme", theme);
      }, scheme);

      await target.goto(BASE, { waitUntil: "domcontentloaded" });
      await target.waitForTimeout(1_200);
      await openSearch(target);
      const result = await findGroupResult(target);
      await target.screenshot({
        path: `${OUT}/busca-resultado-grupo-${width}-${scheme}.png`,
      });
      await result.click();
      await target.waitForURL(new RegExp(`/group/${channelId}`), {
        timeout: 20_000,
      });
      await target
        .locator(`[data-message-id="${messageId}"]`)
        .waitFor({ timeout: 20_000 });
      await target.waitForFunction(
        (id) =>
          Boolean(
            document.querySelector(
              `[data-message-id="${CSS.escape(id)}"] .ring-2`,
            ),
          ),
        messageId,
        { timeout: 10_000 },
      );
      // The search window closes with a fade; a capture before it ends leaves it ghosted over
      // the group. The highlight lasts 2.6s, so this is still inside it.
      await target.waitForTimeout(500);
      await target.screenshot({
        path: `${OUT}/busca-destaque-grupo-${width}-${scheme}.png`,
      });
      await target.close();
    }
  }
}, 240_000);
