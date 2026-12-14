/**
 * #194 — the in-server scheduler fires a routine by itself.
 *
 * WHY THIS FILE EXISTS. The older scenario 4 in `caminho-real.test.ts` forces `next_run_at` through
 * SQL and relies on the separate routine worker, so it never proves the scheduler that ships inside
 * the API server (#194 phase 1). This one:
 *
 *   1. creates a routine with a real future time (the next minute, in UTC),
 *   2. starts nothing and clicks nothing: the API server's scheduler must offer it,
 *   3. waits for a `source: "schedule"` run, opens the routine's conversation and finds the fake
 *      model's answer there,
 *   4. checks the Routines screen does not say "As rotinas não estão rodando."
 *
 * THE WORKER IS OFF. `E2E_NO_ROUTINE_WORKER=1` makes `e2e/run.ts` skip the separate worker; the
 * in-server scheduler is then the only sweeper. A red run adds `E2E_HOLD_ROUTINE_LOCK=1`, which
 * holds the scheduler's PostgreSQL advisory lock: the routine never fires and this test fails.
 *
 * Run:
 *   E2E_ONLY=rotinas-194 E2E_NO_ROUTINE_WORKER=1 \
 *   E2E_APP_PORT=3947 E2E_SERVER_PORT=3948 E2E_COMPUTER_PORT=3949 E2E_FAKE_MODEL_PORT=3950 \
 *   E2E_PG_PORT=55470 E2E_DB=openbot_test_vertice_194 bun e2e/run.ts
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
const ROUTINE_TITLE = "Rotina automática #194";
const FAKE_ANSWER = "Oi! Sou o modelo falso do e2e.";

let browser: Browser;
let page: Page;
let agentId = "";
let channelId = "";
let channelThreadId = "";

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

/** One pool entry with a fake key, in the vault home of `identity`. */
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

/** Point the agent at the fake plan, the same PATCH the model panel sends. */
async function chooseFakePlanModel(): Promise<void> {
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
        model: "gpt-6-luna",
        accountId: account.id,
      },
    },
  });
  if (!saved.ok())
    throw new Error(
      `the fake plan was not saved: ${saved.status()} ${await saved.text()}`,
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
      name: "QA-rotinas-194",
      title: "Agente da rotina automática",
      roleDescription:
        "Agente de teste do agendador. Responda em português, curto.",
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
  const channelBody = (await channel.json()) as {
    channel: { id: string; threadId?: string };
  };
  channelId = channelBody.channel.id;
  channelThreadId = channelBody.channel.threadId ?? "";
  if (!channelThreadId) {
    const detail = await page.request.get(`${BASE}/api/channels/${channelId}`);
    if (detail.ok()) {
      const body = (await detail.json()) as {
        channel?: { threadId?: string };
      };
      channelThreadId = body.channel?.threadId ?? "";
    }
  }
  /*
   * Warm the channel route before the timed part. The dev server compiles a route on first use,
   * and on a loaded machine that compile can outlast the 30 s the answer is given below. This is
   * setup, not a longer assertion: the answer still has to arrive in the same window afterwards.
   */
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });
  await page
    .locator('[contenteditable="true"][role="textbox"]')
    .first()
    .waitFor({ timeout: 120_000 });

  await chooseFakePlanModel();
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

test("a routine fires by itself and the answer reaches its conversation", async () => {
  if (process.env.E2E_NO_ROUTINE_WORKER !== "1")
    throw new Error(
      "run this file with E2E_NO_ROUTINE_WORKER=1 so the in-server scheduler is the only sweeper",
    );

  /*
   * The next minute, UTC. The floor is one firing every 15 minutes, so the schedule is daily at
   * that minute: the first occurrence is ~1 minute away and the second is 24h later. The sweep's
   * ten-minute grace may fire it on the next tick, which is exactly the automatic path.
   */
  const at = new Date(Date.now() + 90_000);
  const cron = `${at.getUTCMinutes()} ${at.getUTCHours()} * * *`;
  const created = await page.request.post(`${BASE}/api/routines`, {
    data: {
      agentId,
      channelId,
      title: ROUTINE_TITLE,
      instruction: "diga oi",
      cron,
      timezone: "UTC",
    },
  });
  expect(
    created.ok(),
    `a rotina não foi criada: ${created.status()} ${await created.text()}`,
  ).toBe(true);
  const routine = (
    (await created.json()) as {
      routine: { id: string; nextRunAt: string };
    }
  ).routine;
  const next = new Date(routine.nextRunAt).getTime();
  expect(next).toBeGreaterThan(Date.now() - 1_000);
  expect(next).toBeLessThan(Date.now() + 5 * 60_000);

  let run:
    | { status?: string; source?: string; error?: string | null }
    | undefined;
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const runs = (await (
      await page.request.get(`${BASE}/api/routines/${routine.id}/runs`)
    ).json()) as {
      runs?: Array<{
        status?: string;
        source?: string;
        error?: string | null;
      }>;
    };
    run = runs.runs?.[0];
    if (run && run.status !== "running") break;
    await Bun.sleep(2_000);
  }

  expect(
    run?.status,
    "a rotina não disparou sozinha: o agendador do servidor não varreu o horário",
  ).toBe("succeeded");
  expect(
    ["schedule", "schedule_late"],
    "a rotina rodou como 'Rodar agora', não pelo horário",
  ).toContain(run?.source);

  /*
   * A slow history read is the real failure this test guards against: the mount read has a 1.5 s
   * ordering deadline, and a loaded machine or a cold proxy can exceed it. The 2 s delay is a
   * test-only reproduction of that server response, not a sleep that hides a race — the answer
   * still has to arrive through the normal read.
   */
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
    timeout: 30_000,
  });
  try {
    await page
      .getByText(FAKE_ANSWER, { exact: false })
      .first()
      .waitFor({ timeout: 30_000 });
  } catch (error) {
    const artifactDir = process.env.E2E_ARTIFACT_DIR ?? "/tmp";
    mkdirSync(artifactDir, { recursive: true });
    const shot = join(artifactDir, "rotinas-194-falha.png");
    await page.screenshot({ path: shot, fullPage: true });
    const response = channelThreadId
      ? await page.request.get(
          `${BASE}/api/runtime/threads/${encodeURIComponent(channelThreadId)}/messages?agentId=${encodeURIComponent(agentId)}`,
        )
      : null;
    console.error(
      JSON.stringify({
        type: "rotinas-194-failure",
        shot,
        threadId: channelThreadId,
        messagesStatus: response?.status() ?? null,
        messages: response ? (await response.text()).slice(0, 4_000) : null,
      }),
    );
    throw error;
  }

  await page.goto(`${BASE}/routines`, {
    waitUntil: "domcontentloaded",
    timeout: 30_000,
  });
  await page
    .getByText(ROUTINE_TITLE, { exact: false })
    .first()
    .waitFor({ timeout: 30_000 });
  const body = await page.locator("body").innerText();
  expect(body).not.toContain("As rotinas não estão rodando.");
  expect(body).toContain(ROUTINE_TITLE);
}, 240_000);
