/**
 * #257 — the learning a turn left in the conversation, in the mounted app.
 *
 * The Bot and the conversation are real; the rows the learning feed reads are seeded because a
 * disposable database has no Hermes run that would write them. The feed itself, the route, the
 * ownership check and the polling are the app's own.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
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
const SHOTS = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-11-18/257-prisma/capturas",
);
mkdirSync(SHOTS, { recursive: true });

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
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 800)}`);
}

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let agentId = "";
let channelId = "";
let userId = "";
let threadId = "";

const messages = [
  {
    id: "m257-1",
    role: "user",
    content: "Aprenda que prefiro respostas curtas.",
  },
  { id: "m257-2", role: "assistant", content: "Anotado." },
  {
    id: "m257-3",
    role: "user",
    content: "Crie uma habilidade para revisar textos.",
  },
  { id: "m257-4", role: "assistant", content: "Criei a habilidade." },
];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: e2eConfig.desktop });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminState = await context.storageState();

  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  userId = session.user?.id ?? "";
  if (!userId) throw new Error("the admin session has no user id");

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "QA-257",
      title: "Agente do aprendizado",
      roleDescription: "Agente de teste dos avisos de aprendizado.",
      visibility: "private",
    },
  });
  if (!created.ok()) throw new Error(await created.text());
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok()) throw new Error(await channel.text());
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
  threadId = `thread-257-${Date.now()}`;

  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${channelId}', '${threadId}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;`,
  );
  psql(
    `insert into local_thread (id, user_id, agent_id, name, archived)
     values ('${threadId}', '${userId}', '${agentId}', 'Aprendizado', false)
     on conflict (id) do nothing;`,
  );
  psql(
    `insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages)
     values ('run-257', '${threadId}', '${agentId}', 'done', '[]'::jsonb, ${sqlString(JSON.stringify(messages))}::jsonb)
     on conflict (run_id) do update set messages = excluded.messages;`,
  );
  psql(
    `insert into learning_events (event_id, thread_id, run_id, bot_id, after_message_id, type, version, dedupe_key, payload)
     values
       (gen_random_uuid(), '${threadId}', 'run-257', '${agentId}', 'm257-1', 'memory.saved', 1, 'memory:257:a', '${JSON.stringify({ memoryId: "a", text: "Prefere respostas curtas." })}'::jsonb),
       (gen_random_uuid(), '${threadId}', 'run-257', '${agentId}', 'm257-1', 'memory.updated', 1, 'memory:257:b', '${JSON.stringify({ memoryId: "b", previous: "O projeto é azul.", text: "O projeto é verde." })}'::jsonb),
       (gen_random_uuid(), '${threadId}', 'run-257', '${agentId}', 'm257-1', 'skill.created', 1, 'skill-created:257:c', '${JSON.stringify({ skillId: "revisar-textos", name: "revisar-textos" })}'::jsonb);`,
  );
  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
  if (!agentId) return;
  psql(
    `delete from learning_events where thread_id = '${threadId}';
     delete from local_thread_run where run_id = 'run-257';
     delete from local_thread where id = '${threadId}';
     delete from intelligence_channel_mappings where channel_id = '${channelId}';
     delete from channel_memberships where channel_id = '${channelId}';
     delete from channel_agents where channel_id = '${channelId}';
     delete from channels where id = '${channelId}';
     delete from agents where id = '${agentId}';`,
  );
});

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function open(
  theme: "light" | "dark",
  viewport: { width: number; height: number },
  locale: "pt-BR" | "en",
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    storageState: adminState,
  });
  await context.addInitScript(
    ({ theme, locale }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot.theme", theme);
    },
    { theme, locale },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  return { context, page };
}

function learning(page: Page) {
  return page.locator("[data-learning-events]");
}

for (const [width, height, size] of [
  [1440, 1000, "1440"],
  [390, 900, "390"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const mode = `${size}-${theme === "light" ? "claro" : "escuro"}-${locale === "pt-BR" ? "pt" : "en"}`;
      test(`#257 learning ${mode}`, async () => {
        const { context, page } = await open(theme, { width, height }, locale);
        try {
          await page.goto(`${BASE}/channel/${channelId}`, {
            waitUntil: "domcontentloaded",
          });
          await learning(page).waitFor({ timeout: 60_000 });
          await page.getByText("Anotado.").first().waitFor({
            timeout: 60_000,
          });
          await page.screenshot({
            path: join(SHOTS, `aprendizado-fechado-${mode}.png`),
          });
          await learning(page).locator("summary").click();
          await page.getByText("O projeto é azul.").waitFor();
          await page.screenshot({
            path: join(SHOTS, `aprendizado-aberto-${mode}.png`),
          });
        } finally {
          await context.close();
        }
      }, 300_000);
    }
  }
}

test("#257 a new event arrives without reloading", async () => {
  const { context, page } = await open(
    "light",
    { width: 1440, height: 1000 },
    "pt-BR",
  );
  try {
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await learning(page).waitFor({ timeout: 60_000 });
    psql(
      `insert into learning_events (event_id, thread_id, run_id, bot_id, after_message_id, type, version, dedupe_key, payload)
       values (gen_random_uuid(), '${threadId}', 'run-257', '${agentId}', 'm257-3', 'memory.saved', 1, 'memory:257:live', '${JSON.stringify({ memoryId: "live", text: "Texto que chegou depois." })}'::jsonb);`,
    );
    // A run is what wakes the feed: the read when it ends is the one that catches the event.
    const box = page
      .locator('[contenteditable="true"][role="textbox"]')
      .first();
    await box.waitFor({ timeout: 30_000 });
    await box.fill("Responda apenas com a palavra PONG.");
    await box.press("Enter");

    const arrived = page.getByText(/Texto que chegou depois\./);
    await arrived.waitFor({ state: "attached", timeout: 20_000 });
    const last = page.locator("[data-learning-events]").last();
    await last.locator("summary").waitFor({ timeout: 10_000 });
    await last.locator("summary").click();
    await last
      .getByText(/Texto que chegou depois\./)
      .waitFor({ state: "visible", timeout: 5_000 });
  } finally {
    await context.close();
  }
}, 300_000);

test("#257 an idle conversation makes no learning requests", async () => {
  const { context, page } = await open(
    "light",
    { width: 1440, height: 1000 },
    "pt-BR",
  );
  try {
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await learning(page).first().waitFor({ timeout: 60_000 });
    // Let the mount read finish before the window starts.
    await page.waitForTimeout(1_000);
    let calls = 0;
    const count = (request: { url(): string }) => {
      if (request.url().includes("/learning-events")) calls += 1;
    };
    page.on("request", count);
    await page.waitForTimeout(10_000);
    page.off("request", count);
    expect(calls).toBe(0);
  } finally {
    await context.close();
  }
}, 300_000);
