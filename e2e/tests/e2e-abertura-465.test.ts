import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #465: opening a conversation, on the mounted app.
 *
 * TWO THINGS ARE MEASURED, and both are the point of the ticket:
 *
 * 1. THE FALSE "IS WORKING". Reconstructing a thread's history leaves `agent.isRunning` true for the
 *    whole replay, so the composer drew "{{name}} is working" on a conversation with no turn in it,
 *    from the first pulses of the open until the join gave up. Here a conversation that has never
 *    had a turn is opened and watched: the line must not appear at all, and the run that follows a
 *    first message must show it.
 *
 * 2. HOW LONG THE OPEN TAKES. From the click on the roster row to (a) the history being on screen
 *    and (b) the field accepting a send, on a short conversation and a long one. Written to
 *    `tempos.json` beside the captures so the before and after are comparable tables.
 */
const BASE = e2eConfig.baseURL;
const SHOTS =
  process.env.CAPTURES_465 ?? join(import.meta.dir, "../../.e2e-captures/465");
mkdirSync(SHOTS, { recursive: true });

const ROOT = join(import.meta.dir, "../..");

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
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

/** One pool entry with a fake key, as `caminho-real` does, so a real turn can run. */
function addPoolEntry(identity: string, label: string): string {
  const homeRoot = process.env.HERMES_MODEL_ACCOUNTS_HOME;
  const source = process.env.HERMES_MODEL_ACCOUNTS_SOURCE;
  const python = process.env.HERMES_MODEL_ACCOUNTS_PYTHON;
  if (!homeRoot || !source || !python)
    throw new Error("the Hermes model-account runtime is not configured");
  const home = join(
    homeRoot,
    require("node:crypto").createHash("sha256").update(identity).digest("hex"),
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
  if (!parsed.createdId) throw new Error("the fake plan returned no entry");
  return parsed.createdId;
}

beforeAll(async () => {
  browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/sign`, { waitUntil: "domcontentloaded" });
  await page
    .locator('input[type="email"]')
    .waitFor({ state: "visible", timeout: 120_000 });
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "QA 465",
      title: "Agente da abertura",
      roleDescription: "Responda em português.",
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent: ${created.status()}`);
  const agentId = ((await created.json()) as { agent: { id: string } }).agent
    .id;
  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (![200, 201].includes(channel.status()))
    throw new Error(`channel: ${channel.status()}`);
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;

  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id;
  if (!userId) throw new Error("the admin session has no user id");
  psql(
    `insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, priority, status)
     values ('person', '${userId}', 'openai-codex', 'Conta 1', 'subscription', '${addPoolEntry(`person:${userId}`, "Conta 1")}', 0, 'ok')`,
  );
  const listed = (await (
    await page.request.get(`${BASE}/api/me/model-accounts`)
  ).json()) as { accounts?: Array<{ id: string; provider: string }> };
  const account = listed.accounts?.find(
    (candidate) => candidate.provider === "openai-codex",
  );
  if (!account) throw new Error("the fake plan account is not listed");
  const saved = await page.request.patch(`${BASE}/api/agents/${agentId}`, {
    data: {
      model: { provider: "openai", model: "gpt-6-luna", accountId: account.id },
    },
  });
  if (!saved.ok())
    throw new Error(`the model was not chosen: ${saved.status()}`);
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser.close();
});

const CELLS: {
  width: number;
  theme: "light" | "dark";
  locale: "pt-BR" | "en";
}[] = [];
for (const width of [1440, 390]) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      CELLS.push({ width, theme, locale });
    }
  }
}

async function cell(
  spec: (typeof CELLS)[number],
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width: spec.width, height: spec.width === 390 ? 844 : 900 },
    storageState: adminState,
    colorScheme: spec.theme,
  });
  await context.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot.theme", theme);
    },
    { locale: spec.locale, theme: spec.theme },
  );
  return { context, page: await context.newPage() };
}

/** Whether the "is working" line is on screen right now. */
const workingLine = (page: Page) => page.locator('[data-slot="work-lines"]');

/**
 * Open a conversation and time it.
 *
 * `clickedAt` is the moment the row is pressed; the two marks are the first stored row of the
 * history being on screen and the field accepting a send. A poll rather than an event: the app has
 * no marker for either, and inventing one in production code to measure a test is the tail wagging
 * the dog.
 */
/**
 * Watch one open, from the first pulse: whether the "is working" line is ever drawn, when the stored
 * history is first on screen, and when the field accepts a send.
 *
 * A poll rather than an event, because the app has no marker for either and inventing one in
 * production code to measure a test is the tail wagging the dog.
 */
async function watchOpen(
  page: Page,
  navigating: Promise<unknown>,
  startedAt: number,
): Promise<{
  historyMs: number | null;
  sendMs: number | null;
  seen: { at: number; text: string }[];
}> {
  const seen: { at: number; text: string }[] = [];
  let historyMs: number | null = null;
  let sendMs: number | null = null;
  const deadline = startedAt + 25_000;
  while (Date.now() < deadline) {
    if ((await workingLine(page).count()) > 0)
      seen.push({
        at: Date.now() - startedAt,
        text: (await workingLine(page).first().textContent()) ?? "",
      });
    if (
      historyMs === null &&
      (await page.locator("[data-message-id]").count()) > 0
    )
      historyMs = Date.now() - startedAt;
    if (sendMs === null) {
      const box = page.locator('[contenteditable="true"][role="textbox"]');
      if ((await box.count()) > 0 && !(await box.first().isDisabled())) {
        await box
          .first()
          .click()
          .catch(() => undefined);
        sendMs = Date.now() - startedAt;
      }
    }
    if (historyMs !== null && sendMs !== null && Date.now() - startedAt > 3000)
      break;
    await page.waitForTimeout(15);
  }
  await navigating;
  return { historyMs, sendMs, seen };
}

test("a real turn gives the conversation a history to replay", async () => {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
    storageState: adminState,
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 30_000 });
  await box.fill("Responda apenas com a palavra PONG.");
  await page.keyboard.press("Enter");
  // The fake model's reply, which is what becomes the stored row the next open replays.
  await page
    .getByText("PONG", { exact: true })
    .first()
    .waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await context.close();
}, 240_000);

test("a conversation with no turn never says its agent is working", async () => {
  const times: Record<string, unknown> = {};
  const shots: string[] = [];
  for (const spec of CELLS) {
    const { context, page } = await cell(spec);
    /*
     * OPENED THE WAY A PERSON DOES: the conversation is a URL, and the clock starts when the browser
     * begins loading it. Clicking a roster row would measure the sidebar's own render on top of the
     * question being asked.
     */
    const clickedAt = Date.now();
    const navigating = page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    /*
     * WATCHED FROM THE FIRST PULSE: the line appeared 30–455 ms after the open in production and
     * left only when the join gave up, so the watch starts before the history does.
     */
    const opened = await watchOpen(page, navigating, clickedAt);
    const seen = opened.seen;
    times[`${spec.width}-${spec.theme}-${spec.locale}`] = {
      historyMs: opened.historyMs,
      sendMs: opened.sendMs,
      workingSeen: seen.length,
      workingFirstAt: seen[0]?.at ?? null,
    };

    /*
     * WRITTEN BEFORE THE ASSERTION, not after the loop: the run of the "before" measurement fails on
     * the very line below, and a table that only exists when the ticket is already fixed cannot show
     * what it fixed.
     */
    writeFileSync(
      join(SHOTS, "tempos.json"),
      `${JSON.stringify(times, null, 2)}\n`,
    );
    expect(
      seen.length,
      `${spec.width}-${spec.locale}: "is working" on an idle conversation`,
    ).toBe(0);

    await page.waitForTimeout(1200);
    const name = `aberta-${spec.width}-${spec.theme}-${spec.locale}.png`;
    await page.screenshot({ path: join(SHOTS, name) });
    shots.push(name);
    await context.close();
  }
  writeFileSync(
    join(SHOTS, "tempos.json"),
    `${JSON.stringify(times, null, 2)}\n`,
  );
  writeFileSync(join(SHOTS, "capturas.txt"), `${shots.join("\n")}\n`);
}, 900_000);

test("a conversation with a real turn does show its agent working", async () => {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
    storageState: adminState,
  });
  await context.addInitScript(() =>
    localStorage.setItem("openbot.locale", "pt-BR"),
  );
  const page = await context.newPage();
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 30_000 });
  await box.fill("Demore 6 segundos e então responda.", { timeout: 10_000 });
  await page.keyboard.press("Enter");
  await workingLine(page).waitFor({ timeout: 20_000 });
  await page.screenshot({ path: join(SHOTS, "trabalhando.png") });
  await context.close();
}, 300_000);

test("a message typed during the join is held and goes out afterwards", async () => {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
    storageState: adminState,
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 30_000 });
  /*
   * TYPED WHILE THE JOIN RUNS, which is the window the queue exists for: the words only exist
   * somewhere once the join is over and the run's context carries the history.
   */
  await box.fill("mensagem durante a abertura");
  await page.keyboard.press("Enter");
  await page
    .getByText("mensagem durante a abertura", { exact: false })
    .first()
    .waitFor({ timeout: 30_000 });
  await context.close();
}, 300_000);
