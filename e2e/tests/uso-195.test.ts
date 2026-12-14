/**
 * #195: two calls through the fake plan appear under that account in "Meu uso".
 *
 * The plan is a real `openai-codex` pool entry with a fake key, added by the same helper the app
 * uses; the agent is pinned to it, so the calls go through the profile proxy and the fake upstream.
 * The screen is then read at 1440 and 390, light and dark, in Portuguese.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "bun";
import { type Browser, chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const ROOT = resolve(import.meta.dir, "../..");
const AGENT = "Contabilista";

let browser: Browser;
let page: Page;
let channelId = "";
let accountId = "";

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
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 500)}`);
  return result.stdout.toString().trim();
}

function addPoolEntry(identity: string, label: string): string {
  const homeRoot = process.env.HERMES_MODEL_ACCOUNTS_HOME;
  const source = process.env.HERMES_MODEL_ACCOUNTS_SOURCE;
  const python = process.env.HERMES_MODEL_ACCOUNTS_PYTHON;
  if (!homeRoot || !source || !python)
    throw new Error("the Hermes model-account runtime is not configured");
  const home = join(
    homeRoot,
    createHash("sha256").update(identity).digest("hex"),
  );
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, "config.yaml"),
    "auth:\n  adopt_external_logins: false\n",
    { mode: 0o600 },
  );
  const script = join(ROOT, "server/scripts/hermes-model-accounts.py");
  const payload = JSON.stringify({ apiKey: "fake-plan-key", label });
  const add = spawnSync({
    cmd: [
      "sh",
      "-c",
      `printf '%s' '${payload}' | HOME='${home}' HERMES_HOME='${home}' HERMES_DISABLE_LAZY_INSTALLS=1 '${python}' -I '${script}' '${source}' openai-codex add`,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (add.exitCode !== 0)
    throw new Error(
      `the fake plan was not added: ${add.stderr.toString().slice(0, 500)}`,
    );
  const parsed = JSON.parse(add.stdout.toString()) as { createdId?: string };
  if (!parsed.createdId)
    throw new Error(
      `the fake plan returned no entry: ${add.stdout.toString()}`,
    );
  return parsed.createdId;
}

/** The account row, a stored quota and the fake pool entry the proxy will use. */
function seedFakePlan(userId: string): string {
  const poolEntryId = addPoolEntry(`person:${userId}`, "Conta 1");
  psql(
    `insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, priority, status)
     values ('person', '${userId}', 'openai-codex', 'Conta 1', 'subscription', '${poolEntryId}', 0, 'ok')`,
  );
  const id = psql(
    `select id from model_accounts where owner_type = 'person' and owner_user_id = '${userId}' and provider = 'openai-codex' order by created_at desc limit 1`,
  );
  if (!id) throw new Error("the fake plan is not in the database");
  psql(
    `update model_accounts
        set quota_snapshot = '{"provider":"openai-codex","plan":"Pro","source":"fake","fetchedAt":"2026-11-17T10:00:00.000Z","windows":[{"key":"session","usedPercent":40,"resetAt":"2026-11-17T20:00:00.000Z","scope":"account"}],"unavailableReason":null}'::jsonb,
            quota_fetched_at = now()
      where id = '${id}'`,
  );
  return id;
}

async function send(prompt: string): Promise<void> {
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000,
  });
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 10_000 });
  await box.fill(prompt, { timeout: 10_000 });
  await page.keyboard.press("Enter");
}

/** Waits for the account's row to reach the count, reading the same route the screen reads. */
async function waitForCalls(count: number): Promise<void> {
  const deadline = Date.now() + 120_000;
  let calls = 0;
  while (Date.now() < deadline) {
    const body = (await (
      await page.request.get(`${BASE}/api/usage/me`)
    ).json()) as {
      accounts?: Array<{ accountId: string | null; calls: number }>;
    };
    calls =
      body.accounts?.find((account) => account.accountId === accountId)
        ?.calls ?? 0;
    if (calls >= count) return;
    await Bun.sleep(500);
  }
  throw new Error(`the account reached ${calls} calls, expected ${count}`);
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
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id;
  if (!userId) throw new Error("the admin session has no user id");
  accountId = seedFakePlan(userId);

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: AGENT,
      title: AGENT,
      roleDescription: "Agente que responde duas mensagens no teste de uso.",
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

test("two calls through the fake plan are listed under that account", async () => {
  // One call at a time: the composer refuses a second ask while the first answer is streaming, and
  // the point is two calls, not two clicks.
  await send("diga oi");
  await waitForCalls(1);
  await send("diga oi");
  await waitForCalls(2);

  const body = (await (
    await page.request.get(`${BASE}/api/usage/me`)
  ).json()) as {
    accounts?: Array<{
      accountId: string | null;
      label: string | null;
      provider: string;
      calls: number;
      inputTokens: number;
      outputTokens: number;
      plan: boolean;
      costMicroUsd: number | null;
      quota: { plan: string | null } | null;
    }>;
  };
  const account = body.accounts?.find((row) => row.accountId === accountId);
  expect(account).toMatchObject({
    label: "Conta 1",
    provider: "openai-codex",
    calls: 2,
    plan: true,
    costMicroUsd: null,
    quota: { plan: "Pro" },
  });
  expect(account?.inputTokens ?? 0).toBeGreaterThan(0);
  expect(account?.outputTokens ?? 0).toBeGreaterThan(0);

  const captures = process.env.E2E_CAPTURE_DIR;
  if (!captures) return;
  mkdirSync(captures, { recursive: true });
  for (const [name, viewport, theme] of [
    ["meu-uso-1440-claro.png", e2eConfig.desktop, "light"],
    ["meu-uso-1440-escuro.png", e2eConfig.desktop, "dark"],
    ["meu-uso-390-claro.png", e2eConfig.mobile, "light"],
    ["meu-uso-390-escuro.png", e2eConfig.mobile, "dark"],
  ] as const) {
    await page.setViewportSize(viewport);
    await page.addInitScript((value) => {
      localStorage.setItem("openbot-theme", value);
    }, theme);
    await page.goto(`${BASE}/settings/usage`, {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    });
    const row = page.locator('[data-testid="usage-account-row"]').first();
    await row.waitFor({ timeout: 20_000 });
    if (viewport.width <= 390) {
      /*
       * A phone keeps the settings page in its own scroll area; a full-page screenshot would cut
       * the row's bar at the fold. Bring the account row into view and capture the viewport, so
       * the renewal on its second line and the bar under it are both visible.
       */
      await row.evaluate((element) =>
        element.scrollIntoView({ block: "center" }),
      );
      await page.screenshot({ path: join(captures, name) });
    } else {
      await page.screenshot({ path: join(captures, name), fullPage: true });
    }
  }
}, 240_000);
