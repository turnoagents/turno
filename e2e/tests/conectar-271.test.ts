/**
 * #271 — the connection header, in the three places a connection starts.
 *
 * The dialog is the same one the CEO pointed at ("Conectar Cloudflare"): two marks joined by a
 * dotted line, the app's catalogue sentence, and Waiting for the browser… beside Cancel. The
 * captures are taken in the mounted app, with the real shell, auth, theme and CSS; only the app
 * lists are served by the test, because a disposable database has no vendor account behind them.
 *
 * Run:
 *   E2E_ONLY=conectar-271 E2E_APP_PORT=48720 E2E_SERVER_PORT=48721 \
 *   E2E_COMPUTER_PORT=48722 E2E_FAKE_MODEL_PORT=48723 E2E_PG_PORT=55490 \
 *   E2E_DB=openbot_test_connect271 bun e2e/run.ts
 */
import { afterAll, beforeAll, test } from "bun:test";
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
  "../../../../turno/entregas/2026-11-17/271-prisma/capturas",
);
mkdirSync(SHOTS, { recursive: true });

const APP_ID = "composio-gmail";
const APP_NAME = "Gmail";
const APP_SUMMARY = "Read your email.";
const APP_DESCRIPTION = "Read and send email from Gmail.";

const appAccess = {
  key: APP_ID,
  displayName: APP_NAME,
  logo: null,
  provider: "composio",
  account: "personal",
  connect: "consent",
  authScheme: "OAUTH2",
  accountMode: "personal",
  state: "not_connected",
  unavailable: null,
  accountHolder: "you",
  asksFirst: false,
  granted: true,
  ownerGrants: "any",
  givenByOwner: false,
  needsConnect: false,
  connectedAt: null,
  requestKind: null,
  request: null,
};

const pluginPage = {
  catalogue: [
    {
      key: "gmail-mcp",
      title: APP_NAME,
      summary: APP_SUMMARY,
      docsUrl: "",
      auth: "user-oauth",
      perInstance: false,
    },
  ],
  servers: [
    {
      id: APP_ID,
      title: APP_NAME,
      vendor: "composio",
      url: "composio://gmail",
      summary: APP_SUMMARY,
      docsUrl: "",
      provenance: "composio",
      hasCredential: true,
      toolsRefreshedAt: null,
      lastError: null,
      addedBy: "me",
      dynamicClient: false,
      authScheme: "OAUTH2",
      tools: [],
      withdrawn: [],
      accountMode: "personal",
      ownerGrants: "any",
      ownerGrantsChosen: null,
    },
  ],
  skills: [],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: true,
  provider: "composio",
};

const directoryApp = {
  slug: "gmail",
  name: APP_NAME,
  description: APP_DESCRIPTION,
  logo: null,
  categories: [],
  actionCount: 12,
  classifiedCount: null,
  permissionCount: null,
  scopedActionCount: null,
  connection: { kind: "consent" },
  enabled: true,
};

function psql(sql: string): string {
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
      "-At",
      "-c",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 800)}`);
  return result.stdout.toString().trim();
}

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let agentId = "";
let channelId = "";
let userId = "";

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
      name: "QA-271",
      title: "Agente do conectar",
      roleDescription:
        "Agente de teste do refinamento visual da conexão. Responda em português.",
      visibility: "private",
    },
  });
  if (!created.ok())
    throw new Error(`agent: ${created.status()} ${await created.text()}`);
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok())
    throw new Error(`channel: ${channel.status()} ${await channel.text()}`);
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;

  /*
   * A finished turn with one tool result: show_app_access for Gmail. The transcript draws the
   * same AppAccessCard a refused call would, with the live state asked of the route below.
   */
  const threadId = `thread-271-${Date.now()}`;
  const messages = [
    {
      id: "m-271-1",
      role: "user",
      content: "Consiga o meu Gmail para este agente.",
    },
    {
      id: "m-271-2",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call-271",
          type: "function",
          function: {
            name: "show_app_access",
            arguments: JSON.stringify({ app: APP_NAME }),
          },
        },
      ],
    },
    {
      id: "m-271-3",
      role: "tool",
      toolCallId: "call-271",
      content: `[connect-app]${JSON.stringify({
        serverId: APP_ID,
        title: APP_NAME,
        agentId,
        reason: "access",
        blocked: true,
      })} Gmail is not connected yet.`,
    },
  ];
  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${channelId}', '${threadId}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;`,
  );
  psql(
    `insert into local_thread (id, user_id, agent_id, name, archived)
     values ('${threadId}', '${userId}', '${agentId}', 'Conectar Gmail', false)
     on conflict (id) do nothing;`,
  );
  psql(
    `insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages)
     values ('run-271', '${threadId}', '${agentId}', 'done', '[]'::jsonb,
       ${sqlString(JSON.stringify(messages))}::jsonb)
     on conflict (run_id) do update set messages = excluded.messages;`,
  );

  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
  if (!agentId) return;
  psql(
    `delete from local_thread_run where run_id = 'run-271' or thread_id in (select thread_id from intelligence_channel_mappings where channel_id = '${channelId}');
     delete from local_thread where id like 'thread-271-%' or (agent_id = '${agentId}' and user_id = '${userId}');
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

/** One browser context per theme, viewport and language, with the app list served by the test. */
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
      localStorage.setItem("openbot-theme", theme);
    },
    { theme, locale },
  );
  await context.route("**/api/plugins", (route) =>
    route.fulfill({ json: pluginPage }),
  );
  await context.route("**/api/plugins/for/*/apps", (route) =>
    route.fulfill({ json: { apps: [appAccess] } }),
  );
  await context.route("**/api/plugins/for/*/apps/*", (route) =>
    route.fulfill({ json: { app: appAccess } }),
  );
  await context.route("**/api/plugins/for/*", (route) =>
    route.fulfill({ json: { tools: [], skills: [] } }),
  );
  await context.route("**/api/plugins/composio/apps*", (route) =>
    route.fulfill({ json: { apps: [directoryApp] } }),
  );
  await context.route("**/api/plugins/connections", (route) =>
    route.fulfill({ json: { connections: [], redirectUri: null } }),
  );
  await context.route("**/api/plugins/giveable", (route) =>
    route.fulfill({ json: { apps: [] } }),
  );
  await context.route("**/api/plugins/servers/*/connect*", (route) =>
    route.fulfill({ json: { authorizationUrl: "https://consent.test/gmail" } }),
  );
  await context.route("https://consent.test/**", (route) =>
    route.fulfill({
      body: "<!doctype html><title>Consent</title><p>Consent</p>",
      contentType: "text/html",
    }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  return { context, page };
}

/** The dialog, once the consent tab has been claimed and the url has arrived. */
async function waitForDialog(page: Page) {
  const dialog = page.getByRole("dialog", {
    name: /^(Connect|Conectar) Gmail$/,
  });
  await dialog.waitFor({ timeout: 60_000 });
  // The popup fades and scales in over 150 ms; a capture before that is a washed-out in-between.
  await page.waitForTimeout(350);
  return dialog;
}

/** Close the vendor's tab without touching the app's own page. */
async function closeOtherTabs(context: BrowserContext, page: Page) {
  for (const other of context.pages()) {
    if (other !== page) await other.close();
  }
}

const PLACES = (process.env.E2E_PLACES ?? "bot,directory,chat")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

for (const [width, height, size] of [
  [1440, 1000, "1440"],
  [390, 900, "390"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const mode = `${size}-${theme === "light" ? "claro" : "escuro"}-${locale === "pt-BR" ? "pt" : "en"}`;
      test(`#271 ${mode}`, async () => {
        const { context, page } = await open(theme, { width, height }, locale);
        try {
          if (PLACES.includes("bot")) {
            await page.goto(`${BASE}/bots/${agentId}/access`, {
              waitUntil: "domcontentloaded",
            });
            const row = page.locator(`[data-app="${APP_ID}"]`);
            await row.waitFor({ timeout: 60_000 });
            if (width < 600)
              await row.evaluate((element) =>
                element.scrollIntoView({ block: "center" }),
              );
            await page.screenshot({
              path: join(SHOTS, `bot-antes-${mode}.png`),
            });
            await row
              .getByRole("button", { name: /(Connect|Conectar) Gmail/ })
              .click();
            const dialog = await waitForDialog(page);
            await page.screenshot({
              path: join(SHOTS, `bot-durante-${mode}.png`),
            });
            await dialog
              .getByRole("button", { name: /^(Cancel|Cancelar)$/ })
              .click();
            await closeOtherTabs(context, page);
          }

          if (PLACES.includes("directory")) {
            await page.goto(`${BASE}/admin/plugins/composio`, {
              waitUntil: "domcontentloaded",
            });
            const row = page.getByTestId("directory-gmail");
            await row.waitFor({ timeout: 60_000 });
            if (width < 600)
              await row.evaluate((element) =>
                element.scrollIntoView({ block: "center" }),
              );
            await page.screenshot({
              path: join(SHOTS, `diretorio-antes-${mode}.png`),
            });
            await row
              .getByRole("button", { name: /(Connect|Conectar) Gmail/ })
              .click();
            const dialog = await waitForDialog(page);
            await page.screenshot({
              path: join(SHOTS, `diretorio-durante-${mode}.png`),
            });
            await dialog
              .getByRole("button", { name: /^(Cancel|Cancelar)$/ })
              .click();
            await closeOtherTabs(context, page);
          }

          if (PLACES.includes("chat")) {
            await page.goto(`${BASE}/channel/${channelId}`, {
              waitUntil: "domcontentloaded",
            });
            const card = page.locator(`[data-app-access="${APP_ID}"]`);
            await card.waitFor({ timeout: 60_000 });
            if (width < 600)
              await card.evaluate((element) =>
                element.scrollIntoView({ block: "center" }),
              );
            await page.screenshot({
              path: join(SHOTS, `conversa-antes-${mode}.png`),
            });
            await card
              .getByRole("button", { name: /(Connect|Conectar) Gmail/ })
              .click();
            const dialog = await waitForDialog(page);
            await page.screenshot({
              path: join(SHOTS, `conversa-durante-${mode}.png`),
            });
            await dialog
              .getByRole("button", { name: /^(Cancel|Cancelar)$/ })
              .click();
            await closeOtherTabs(context, page);
          }
        } finally {
          await context.close();
        }
      }, 240_000);
    }
  }
}
