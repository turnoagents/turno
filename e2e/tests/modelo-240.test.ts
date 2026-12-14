/**
 * #240 — the model and effort a person chose reach the provider.
 *
 * The run path has two unit proofs (`run-model-built-in`, `model-choice-harness`), but this one
 * goes through the mounted app: sign in, seed a fake plan, create a Bot, save the model and effort
 * in the Bot's panel, send one message, and read what the fake provider actually received.
 *
 * The picks are deliberately not the defaults: the fake catalogue lists `gpt-6-luna` first (the
 * account default, and the model the fake answers as) and `gpt-6-astra` second, and the effort is
 * `low`, not the model's usual `high`. A run that ignored the pick would send `gpt-6-luna` and not
 * `low`, so either assertion fails before the answer is accepted.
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
const FAKE = process.env.E2E_FAKE_MODEL_URL ?? "";
const ROOT = resolve(import.meta.dir, "../..");
const MODEL = "gpt-6-astra";
const EFFORT = "low";
const ANSWER = "Oi! Sou o modelo falso do e2e.";

let browser: Browser;
let page: Page;
let agentId = "";
let channelId = "";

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

function seedFakePlan(userId: string): void {
  const poolEntryId = addPoolEntry(`person:${userId}`, "Conta 1");
  psql(
    `insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, account_identifier, priority, status)
     values ('person', '${userId}', 'openai-codex', 'Conta 1', 'subscription', '${poolEntryId}', null, 0, 'ok')`,
  );
}

async function chooseModel(): Promise<void> {
  const listed = (await (
    await page.request.get(`${BASE}/api/me/model-accounts`)
  ).json()) as { accounts?: Array<{ id: string; provider: string }> };
  const account = listed.accounts?.find(
    (candidate) => candidate.provider === "openai-codex",
  );
  if (!account) throw new Error("the fake plan account is not listed");
  const saved = await page.request.patch(`${BASE}/api/agents/${agentId}`, {
    data: {
      model: {
        provider: "openai",
        model: MODEL,
        accountId: account.id,
        effort: EFFORT,
      },
    },
  });
  if (!saved.ok())
    throw new Error(
      `the model was not saved: ${saved.status()} ${await saved.text()}`,
    );
}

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
    localStorage.setItem("openbot.theme", "light");
  });
  page = await context.newPage();
  page.on("pageerror", (error) =>
    console.log("pageerror:", error.message.slice(0, 500)),
  );
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);

  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id;
  if (!userId) throw new Error("the admin session has no user id");
  seedFakePlan(userId);

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "QA-modelo-240",
      title: "Agente do modelo escolhido",
      roleDescription:
        "Agente de teste do modelo. Responda em português, curto.",
      visibility: "private",
    },
  });
  if (!created.ok())
    throw new Error(
      `the agent was not created: ${created.status()} ${await created.text()}`,
    );
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok())
    throw new Error(
      `the conversation was not created: ${channel.status()} ${await channel.text()}`,
    );
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
  await chooseModel();

  // Warm the channel route outside the timed message window.
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });
  await page
    .locator('[contenteditable="true"][role="textbox"]')
    .first()
    .waitFor({ timeout: 120_000 });
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

/**
 * Wait for the run's request, not for the answer first: a run that never reaches the provider would
 * otherwise look like a slow answer, hiding which model was actually asked for.
 */
async function waitForRequest(
  text: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let seen = 0;
  while (Date.now() < deadline) {
    const listed = (await (await fetch(`${FAKE}/requests`)).json()) as {
      requests: Array<{ body: Record<string, unknown> }>;
    };
    seen = listed.requests.length;
    const bodies = listed.requests
      .map((request) => request.body)
      .filter((body) => JSON.stringify(body).includes(text));
    if (bodies.length > 0) return bodies.at(-1) as Record<string, unknown>;
    await Bun.sleep(500);
  }
  throw new Error(
    `the fake provider received no request containing "${text}" (${seen} request(s) seen)`,
  );
}

test("the chosen model and effort reach the fake provider", async () => {
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
    timeout: 30_000,
  });
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.click();
  await box.fill("diga oi");
  await box.press("Enter");

  const body = await waitForRequest("diga oi", 60_000);
  const reasoning = body.reasoning as { effort?: unknown } | undefined;
  const output = body.output_config as { effort?: unknown } | undefined;
  const effort =
    reasoning?.effort ?? body.reasoning_effort ?? output?.effort ?? null;
  console.log(
    JSON.stringify({
      type: "modelo-240-received",
      model: body.model,
      effort,
    }),
  );
  expect(body.model).toBe(MODEL);
  expect(effort).toBe(EFFORT);

  await page
    .getByText(ANSWER, { exact: false })
    .first()
    .waitFor({ timeout: 60_000 });
}, 120_000);
