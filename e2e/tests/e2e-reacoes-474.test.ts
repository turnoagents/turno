import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
 * #474 on the mounted app: what a person reacted with reaches the Bot on its next turn, once, and
 * never by the screen's own reading.
 *
 * THE REPOSITORY'S FAKE MODEL, UNCHANGED. The fixture records every request it is sent, so what the
 * model was told is read from `/requests` and not inferred: reacting sends none, opening the
 * conversation sends none, and the first message that follows carries the note in the model's own
 * input. The Bot runs on the fake plan, through the product's own proxy, exactly as `caminho-real`
 * does.
 *
 * THE FOUR WAYS THE FIRST VERSIONS WERE WRONG, one assertion each:
 *   1. the screen consumed the note (history read);   → reload, then the note is still owed;
 *   2. a run that failed consumed it;                  → a refused turn, then the note is still owed;
 *   3. the note was said twice;                        → the next turn does not carry it;
 *   4. the note was kept in the conversation;          → the stored runs and the screen never hold it.
 */
const BASE = e2eConfig.baseURL;
const FAKE = process.env.E2E_FAKE_MODEL_URL ?? "";
const SHOTS = process.env.CAPTURES_474 ?? join(tmpdir(), "e2e-reacoes-474");
mkdirSync(SHOTS, { recursive: true });

const ROOT = join(import.meta.dir, "../..");
const NOTE = "Since your last turn";
const BOT = "Leitora";

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let botId = "";
let accountId = "";
let channelId = "";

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
      "-tAc",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 500)}`);
  return result.stdout.toString().trim();
}

/** One pool entry with a fake key, so the Bot can run, as `caminho-real` does. */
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
  if (!parsed.createdId) throw new Error("the fake plan returned no entry");
  return parsed.createdId;
}

type Recorded = { path: string; body: Record<string, unknown> };

async function requests(): Promise<Recorded[]> {
  const response = await fetch(`${FAKE}/requests`);
  if (!response.ok) throw new Error(`fake model /requests: ${response.status}`);
  return ((await response.json()) as { requests: Recorded[] }).requests;
}

async function resetFake(): Promise<void> {
  const response = await fetch(`${FAKE}/reset`, { method: "POST" });
  if (!response.ok) throw new Error(`fake model /reset: ${response.status}`);
}

/** How many of the model's requests carry the note, by what the model was actually sent. */
const carrying = (all: Recorded[]) =>
  all.filter((one) => JSON.stringify(one.body).includes(NOTE));

async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await probe();
  while (!done(last)) {
    if (Date.now() > deadline)
      throw new Error(`gave up waiting for ${what}; last: ${String(last)}`);
    await Bun.sleep(250);
    last = await probe();
  }
  return last;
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
  accountId = account.id;

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: BOT,
      title: "Agente do teste",
      roleDescription: "Responda em português.",
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent: ${created.status()}`);
  botId = ((await created.json()) as { agent: { id: string } }).agent.id;
  await chooseModel(page, "gpt-6-luna");

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [botId] },
  });
  if (![200, 201].includes(channel.status()))
    throw new Error(`channel: ${channel.status()}`);
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

async function chooseModel(page: Page, model: string) {
  const saved = await page.request.patch(`${BASE}/api/agents/${botId}`, {
    data: { model: { provider: "openai", model, accountId } },
  });
  if (!saved.ok())
    throw new Error(`the model ${model} was not chosen: ${saved.status()}`);
}

/** Says something in the conversation, the way a person does. */
async function say(page: Page, words: string) {
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 30_000 });
  await box.fill(words);
  await page.keyboard.press("Enter");
}

/** The state of the one reaction this test puts there, in the store itself. */
const told = () =>
  psql(
    "select coalesce(shown_to_run, '-') from message_reactions where emoji = '🔥' limit 1",
  );

test("a reaction is told to the Bot on its next finished turn, once, and never by the screen", async () => {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
    storageState: adminState,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });

  // A first turn, so there is an answer to react to.
  await say(page, "diga oi");
  const answer = page
    .locator("[data-message-id]")
    .filter({ hasText: "modelo falso do e2e" })
    .last();
  await answer.waitFor({ timeout: 90_000 });
  await page.waitForTimeout(2000);

  // 1. REACTING STARTS NO TURN: the fixture is sent nothing at all.
  await resetFake();
  await answer.hover();
  /*
   * #630: the bar sits BESIDE the Bot's bubble, bottom-aligned to its last line. Measured on the
   * painted boxes, not on the CSS: a bar that overflowed the transcript would still be "visible"
   * in the DOM.
   */
  const bubbleBox = await answer
    .locator('[data-slot="bubble"]')
    .first()
    .boundingBox();
  const barBox = await answer
    .locator('[data-testid="message-actions"]')
    .first()
    .boundingBox();
  expect(bubbleBox).not.toBeNull();
  expect(barBox).not.toBeNull();
  if (bubbleBox && barBox) {
    expect(barBox.x).toBeGreaterThanOrEqual(bubbleBox.x + bubbleBox.width - 1);
    expect(
      Math.abs(barBox.y + barBox.height - (bubbleBox.y + bubbleBox.height)),
    ).toBeLessThanOrEqual(2);
  }
  await answer.getByRole("button", { name: /^(Reagir|React)$/ }).click();
  await page.getByRole("button", { name: /🔥/ }).click();
  await until(
    "the reaction to be stored",
    () => psql("select count(*) from message_reactions where emoji = '🔥'"),
    (count) => count === "1",
  );
  await page.waitForTimeout(2500);
  expect((await requests()).length).toBe(0);
  expect(told()).toBe("-");

  // 2. OPENING THE CONVERSATION CONSUMES NOTHING (the v4 defect), and shows nothing.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page
    .locator("[data-message-id]")
    .filter({ hasText: "modelo falso do e2e" })
    .last()
    .waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500);
  expect((await requests()).length).toBe(0);
  expect(told()).toBe("-");
  expect(await page.locator("body").innerText()).not.toContain(NOTE);

  // 3. A TURN THAT FAILS CONSUMES NOTHING. The fixture refuses this model, as a provider refuses a
  //    model outside the plan; the model was sent the note and nobody was told.
  await chooseModel(page, "gpt-6-astra");
  await resetFake();
  await say(page, "e agora?");
  const refused = await until(
    "the refused turn to reach the model",
    requests,
    (all) => all.length > 0,
  );
  expect(carrying(refused).length).toBeGreaterThan(0);
  await page.locator('[role="alert"]').last().waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1500);
  expect(told()).toBe("-");

  // 4. THE NEXT TURN THAT FINISHES TELLS IT, with the person, the emoji and the words it was on.
  await chooseModel(page, "gpt-6-luna");
  await resetFake();
  await say(page, "O que achaste da minha reação?");
  const first = await until(
    "the turn to reach the model",
    requests,
    (all) => carrying(all).length > 0,
  );
  const said = JSON.stringify(carrying(first)[0]?.body);
  expect(said).toContain("reacted 🔥");
  expect(said).toContain("Oi! Sou o modelo falso do e2e.");
  // The person's own words are what the model answers, and they stay the last thing it reads.
  const sent = JSON.stringify(carrying(first)[0]?.body);
  expect(sent.lastIndexOf("O que achaste da minha reação?")).toBeGreaterThan(
    sent.indexOf(NOTE),
  );
  const marked = await until(
    "the reaction to be marked told",
    told,
    (v) => v !== "-",
  );
  expect(marked).not.toBe("-");

  // 5. SAID ONCE: the turn after that does not carry it.
  await page.waitForTimeout(1500);
  await resetFake();
  await say(page, "E agora outra coisa.");
  await until(
    "the next turn to reach the model",
    requests,
    (all) => all.length > 0,
  );
  await page.waitForTimeout(2500);
  expect(carrying(await requests())).toHaveLength(0);

  // 6. NOTHING IS KEPT: not in the conversation the server stored, not on the screen.
  expect(
    psql(
      `select count(*) from local_thread_run where messages::text like '%${NOTE}%' or messages::text like '%not written by the person%'`,
    ),
  ).toBe("0");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page
    .locator("[data-message-id]")
    .filter({ hasText: "modelo falso do e2e" })
    .last()
    .waitFor({ timeout: 60_000 });
  const screen = await page.locator("body").innerText();
  expect(screen).not.toContain(NOTE);
  expect(screen).not.toContain("not written by the person");
  await page.screenshot({
    path: join(SHOTS, "reacao-dita-sem-nota-na-tela-1440-claro-pt.png"),
  });
  await context.close();
}, 420_000);
