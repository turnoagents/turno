import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #481 on the mounted app: 👍 and ✅ on the Bot's last answer open one turn; the other six emoji,
 * an old message, the person's own, a retraction, a double click, a pending question and a failed
 * save do not.
 *
 * THE REPOSITORY'S FAKE MODEL, with one change of its own: each answer now has a message id of its
 * own (it used to reuse `msg_fake`, and the screen joined every answer into one row). Without that,
 * the answer to a reaction sits before the person's emoji and there is no old answer to react to —
 * the two shapes this ticket is about. Every model request is recorded, so "a turn opened" is read
 * from what the provider was sent and not inferred from a bubble. A reaction turn is the one whose
 * last person message is the emoji itself, or carries the reaction note the Bot is told (#474's
 * `reacted <emoji>` line).
 *
 * THE SCREEN IS THE THING UNDER TEST, so each case presses where a person presses: the emoji in the
 * message's picker, the emoji row in its "…" menu (the double click), and the chip under an answer
 * (the retraction). The conversation itself is real: the e2e server, the product's own account
 * proxy and the fixture behind it.
 */
const BASE = e2eConfig.baseURL;
const FAKE = process.env.E2E_FAKE_MODEL_URL ?? "";
const SHOTS = process.env.CAPTURES_481 ?? join(tmpdir(), "e2e-responde-481");
mkdirSync(SHOTS, { recursive: true });

const ROOT = join(import.meta.dir, "../..");
const BOT = "Responde";

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let botId = "";
let accountId = "";
let channelId = "";
let threadId = "";
let userId = "";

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

/** The last person message in a model request, in either shape the proxy speaks. */
function lastUserTextOf(body: Record<string, unknown>): string {
  const input = body.input;
  if (Array.isArray(input)) {
    for (let i = input.length - 1; i >= 0; i--) {
      const item = input[i] as Record<string, unknown>;
      if (item?.role !== "user") continue;
      const content = item.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content))
        return content
          .map((part) =>
            part && typeof part === "object" && "text" in part
              ? String((part as { text?: unknown }).text ?? "")
              : "",
          )
          .join("\n");
      return "";
    }
  }
  const messages = body.messages;
  if (Array.isArray(messages)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const item = messages[i] as Record<string, unknown>;
      if (item?.role !== "user") continue;
      const content = item.content;
      return typeof content === "string" ? content : "";
    }
  }
  return "";
}

/**
 * The requests that were a turn opened by a reaction: the person's last message is the emoji, or
 * carries the note #474 tells the Bot about it. Other model calls in the same turn (a step's
 * result) end on a tool row and are not counted.
 */
const reactionTurns = (all: Recorded[]) =>
  all.filter((one) => {
    const text = lastUserTextOf(one.body).trim();
    return text.includes("reacted ") || text === "👍" || text === "✅";
  });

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
  userId = session.user?.id ?? "";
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
  const body = (await channel.json()) as {
    channel: { id: string; threadId?: string };
  };
  channelId = body.channel.id;
  threadId = body.channel.threadId ?? "";
  if (!threadId)
    throw new Error("the channel answer carried no thread id for the test");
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

/** The rows of the transcript, by the id the store uses. */
const rows = (page: Page) => page.locator("[data-message-id]");
const botAnswers = (page: Page) =>
  rows(page).filter({ hasText: "modelo falso do e2e" });

/** Presses an emoji through the message's own picker, as a person does. */
async function react(page: Page, row: Locator, emoji: string) {
  await row.hover();
  await row.getByRole("button", { name: /^(Reagir|React)$/ }).click();
  await page
    .getByRole("group", { name: /^(Reactions|Reações)$/ })
    .getByRole("button", { name: new RegExp(emoji) })
    .click();
}

/** A second surface for the same press: the emoji row inside the "…" menu. */
async function reactViaMenu(page: Page, row: Locator, emoji: string) {
  await row.hover();
  await row
    .getByRole("button", {
      name: /^(Mais opções da mensagem|More message options)$/,
    })
    .click();
  await page
    .locator('[data-slot="dropdown-menu-content"]')
    .getByRole("button", { name: new RegExp(emoji) })
    .click();
}

/** The chip under one message, which is where a retraction is pressed. */
const chip = (row: Locator, emoji: string) =>
  row.locator(`button[aria-pressed]`).filter({ hasText: emoji });

/** Waits for the screen to be idle again: the send button is no longer a Stop. */
async function settle(page: Page) {
  await page
    .getByRole("button", { name: /^(Parar o agente|Stop the agent)$/ })
    .waitFor({ state: "hidden", timeout: 90_000 })
    .catch(() => undefined);
  await page.waitForTimeout(700);
}

const reactionCount = (emoji: string) =>
  psql(
    `select count(*) from message_reactions where thread_id = '${threadId}' and emoji = '${emoji}'`,
  );

const clearReactions = () =>
  psql(`delete from message_reactions where thread_id = '${threadId}'`);

test("👍 and ✅ open one turn; the other emoji, an old message, a retraction, a double click and a pending question do not", async () => {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
    storageState: adminState,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });

  // A first turn, so there is an answer to react to.
  await say(page, "diga oi");
  await botAnswers(page).last().waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1500);
  const firstId =
    (await botAnswers(page).last().getAttribute("data-message-id")) ?? "";
  expect(firstId).not.toBe("");
  const first = page.locator(`[data-message-id="${firstId}"]`);

  /*
   * 1. 🔥 IS A REMARK, NOT A REQUEST. The reaction is stored and told to the Bot on its next turn
   * (#474); nothing is sent now.
   */
  await resetFake();
  await react(page, first, "🔥");
  await until(
    "the 🔥 reaction to be stored",
    () => reactionCount("🔥"),
    (n) => n === "1",
  );
  await page.waitForTimeout(2000);
  expect(reactionTurns(await requests())).toHaveLength(0);
  await clearReactions();

  /*
   * 2. 👍 ON THE LAST ANSWER IS "CARRY ON". One turn, the emoji as the person's message, and the
   *    note that says what it was on. The bubble that appears is the reason the Bot answered.
   */
  await resetFake();
  await react(page, first, "👍");
  await until(
    "the 👍 reaction to be stored",
    () => reactionCount("👍"),
    (n) => n === "1",
  );
  const opened = await until(
    "the reaction turn to reach the model",
    requests,
    (all) => reactionTurns(all).length > 0,
  );
  expect(reactionTurns(opened)).toHaveLength(1);
  const sent = JSON.stringify(reactionTurns(opened)[0]?.body);
  expect(sent).toContain("👍");
  expect(sent).toContain("reacted 👍");
  /*
   * The answer to the 👍 is a row of its own: the fixture gives every response a fresh message id,
   * as a real provider does. What proves the turn is the model request above; the screen has to
   * show the person's emoji and the Bot's answer after it.
   */
  await settle(page);
  const second = botAnswers(page).last();
  await second.waitFor({ timeout: 30_000 });
  expect(await second.getAttribute("data-message-id")).not.toBe(firstId);
  // The bubble is the person's own words, on the person's side, and it is why the Bot answered.
  const emojiBubble = page
    .locator('[data-align="end"]')
    .filter({ hasText: "👍" });
  await emojiBubble.last().waitFor({ timeout: 15_000 });

  /*
   * THE FOUR CAPTURES, taken here, with the canonical state: the Bot's answer, the person's 👍 and
   * the Bot's answer to it. Each in its own context so the theme and the language are the app's.
   */
  const shots: Array<{
    width: number;
    theme: "light" | "dark";
    locale: "pt-BR" | "en";
    name: string;
  }> = [
    { width: 1440, theme: "light", locale: "pt-BR", name: "1440-claro-pt" },
    { width: 1440, theme: "dark", locale: "en", name: "1440-escuro-en" },
    { width: 390, theme: "light", locale: "pt-BR", name: "390-claro-pt" },
    { width: 390, theme: "dark", locale: "en", name: "390-escuro-en" },
  ];
  for (const shot of shots) {
    const shotContext = await browser.newContext({
      baseURL: BASE,
      viewport: shot.width === 390 ? e2eConfig.mobile : e2eConfig.desktop,
      storageState: adminState,
      ...(shot.width === 390 ? { hasTouch: true, isMobile: true } : {}),
    });
    await shotContext.addInitScript(
      (settings: { theme: string; locale: string }) => {
        localStorage.setItem("openbot.locale", settings.locale);
        localStorage.setItem("openbot-theme", settings.theme);
      },
      { theme: shot.theme, locale: shot.locale },
    );
    const shotPage = await shotContext.newPage();
    await shotPage.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await shotPage
      .locator("[data-message-id]")
      .filter({ hasText: "modelo falso do e2e" })
      .last()
      .waitFor({ timeout: 60_000 });
    // The font has to be the real one before the pixels are read.
    await shotPage.evaluate(() => document.fonts.ready);
    await shotPage.waitForTimeout(1500);
    await shotPage.screenshot({
      path: join(SHOTS, `responde-481-${shot.name}.png`),
    });
    await shotContext.close();
  }

  /*
   * 3. AN OLD ANSWER IS A REMARK. A is no longer the conversation's last message.
   */
  await resetFake();
  await react(page, first, "✅");
  await until(
    "the ✅ on the old answer",
    () => reactionCount("✅"),
    (n) => n === "1",
  );
  await page.waitForTimeout(2000);
  expect(reactionTurns(await requests())).toHaveLength(0);
  await clearReactions();

  /*
   * 4. THE PERSON'S OWN MESSAGE IS NOT THE BOT'S. A remark on "diga oi" opens nothing.
   */
  await resetFake();
  const person = page
    .locator('[data-align="end"]')
    .filter({ hasText: "diga oi" });
  await react(page, person.first(), "👍");
  await page.waitForTimeout(2000);
  expect(reactionTurns(await requests())).toHaveLength(0);
  await clearReactions();

  /*
   * 5. TAKING IT BACK IS NOT ASKING FOR ANYTHING. A 👍 already on the last answer (put there by the
   *    store, so this is a real retraction) leaves no turn behind.
   */
  await clearReactions();
  const latestId =
    (await botAnswers(page).last().getAttribute("data-message-id")) ?? "";
  psql(
    `insert into message_reactions (thread_id, message_id, user_id, emoji)
     values ('${threadId}', '${latestId}', '${userId}', '👍')`,
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  const latest = botAnswers(page).last();
  await latest.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await resetFake();
  await chip(latest, "👍").click();
  await until(
    "the reaction to be taken back",
    () => reactionCount("👍"),
    (n) => n === "0",
  );
  await page.waitForTimeout(2000);
  expect(reactionTurns(await requests())).toHaveLength(0);

  /*
   * 6. A DOUBLE CLICK IS ONE TURN. Two presses before the first one is stored — a person who
   *    clicks, sees nothing yet and clicks again. The store is slowed down so both presses really
   *    overlap; the screen's own guard is what keeps it to one turn.
   */
  await page.route("**/reactions**", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await new Promise((done) => setTimeout(done, 1200));
    return route.continue();
  });
  await resetFake();
  const forDouble = botAnswers(page).last();
  const puts: string[] = [];
  const notePut = (request: { method: () => string; url: () => string }) => {
    if (request.method() === "PUT" && request.url().includes("/reactions"))
      puts.push(request.url());
  };
  page.on("request", notePut);
  await react(page, forDouble, "👍");
  await reactViaMenu(page, forDouble, "👍");
  await until(
    "both presses to leave the screen",
    () => puts.length,
    (n) => n === 2,
    15_000,
  );
  page.off("request", notePut);
  await until(
    "the two presses to be stored",
    () => reactionCount("👍"),
    (n) => n === "1",
    15_000,
  );
  await until(
    "the double click's single turn",
    requests,
    (all) => reactionTurns(all).length > 0,
  );
  await page.unroute("**/reactions**");
  await settle(page);
  await page.waitForTimeout(1500);
  expect(reactionTurns(await requests())).toHaveLength(1);
  await clearReactions();

  /*
   * 7. A QUESTION WAITING ON THE PERSON IS NOT ANSWERED WITH A TURN. The store holds one for this
   *    conversation, as a Bot's `ask_person` would; the reaction is only a chip until it is answered.
   */
  await resetFake();
  const questionKey = randomUUID();
  psql(
    `insert into work_items (kind, key, payload)
     values ('person.question', '${questionKey}', '${JSON.stringify({
       actorId: userId,
       botId,
       threadId,
       runId: "run-481",
       question: "Posso seguir com a próxima etapa?",
       mode: "completed_question",
       channelId,
     }).replaceAll("'", "''")}'::jsonb)`,
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await page
    .getByText("Posso seguir com a próxima etapa?")
    .first()
    .waitFor({ timeout: 60_000 });
  const whileWaiting = botAnswers(page).last();
  await whileWaiting.waitFor({ timeout: 30_000 });
  await react(page, whileWaiting, "👍");
  await page.waitForTimeout(2500);
  expect(reactionTurns(await requests())).toHaveLength(0);
  psql(
    `update work_items set finished_at = now() where kind = 'person.question' and key = '${questionKey}'`,
  );
  await clearReactions();
  await page.reload({ waitUntil: "domcontentloaded" });
  await botAnswers(page).last().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);

  /*
   * 8. AN APPROVAL THE SERVER ANSWERS IS ALSO A WAIT (#481 review). The request waits in the
   *    inbox, not in the agent's interrupts; the card being open must stop the turn. Inserted as
   *    `wa-approvals.test.ts` does, then decided and finished so the same reaction opens one turn.
   */
  await resetFake();
  const approvalId = `e2e-481-${randomUUID()}`;
  psql(
    `insert into approval_requests
       (id, owner_user_id, run_id, tool_call_id, status, action_digest, action)
     values ('${approvalId}', '${userId}', 'run-481-approval', 'call-481-approval', 'pending', 'digest-481-approval',
       '${JSON.stringify({
         botId,
         threadId,
         toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
         scope: "composio-gmail",
         args: { to: "ana@example.com" },
         createdAt: new Date().toISOString(),
       }).replaceAll("'", "''")}'::jsonb)`,
  );
  const withApproval = botAnswers(page).last();
  await withApproval.waitFor({ timeout: 30_000 });
  await react(page, withApproval, "👍");
  await page.waitForTimeout(2500);
  expect(reactionTurns(await requests())).toHaveLength(0);
  psql(
    `update approval_requests
     set status = 'completed', decided_at = now(), completed_at = now()
     where id = '${approvalId}'`,
  );
  await clearReactions();
  await react(page, withApproval, "✅");
  const afterDecision = await until(
    "the turn after the approval was decided",
    requests,
    (all) => reactionTurns(all).length > 0,
  );
  expect(reactionTurns(afterDecision)).toHaveLength(1);
  await settle(page);
  await clearReactions();
  await page.reload({ waitUntil: "domcontentloaded" });
  await botAnswers(page).last().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);

  /*
   * 9. AN INBOX READ THAT FAILS OPENS NOTHING. The request cannot be read, so the screen cannot
   *    know whether a card waits; the safe direction is no turn.
   */
  await page.route("**/api/approvals**", (route) => route.abort());
  await resetFake();
  const unreadable = botAnswers(page).last();
  await react(page, unreadable, "👍");
  await page.waitForTimeout(2500);
  expect(reactionTurns(await requests())).toHaveLength(0);
  await page.unroute("**/api/approvals**");
  await clearReactions();
  await page.reload({ waitUntil: "domcontentloaded" });
  await botAnswers(page).last().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);

  /*
   * 10. A REACTION THAT COULD NOT BE SAVED ASKS FOR NOTHING. The route answers with a network error,
   *     the screen says so in its own notice, and no turn leaves.
   */
  await page.route("**/reactions**", (route) =>
    route.request().method() === "PUT" ? route.abort() : route.continue(),
  );
  await resetFake();
  const unfiled = botAnswers(page).last();
  await react(page, unfiled, "✅");
  await page.waitForTimeout(2500);
  expect(reactionTurns(await requests())).toHaveLength(0);
  await page.unroute("**/reactions**");

  /*
   * 11. A TURN THAT FAILS KEEPS THE REACTION AND SHOWS THE APP'S OWN SEND ERROR. The model is
   *     refused by the fake plan, as a real provider refuses one outside the plan.
   */
  await chooseModel(page, "gpt-6-astra");
  await resetFake();
  const lastForFailure = botAnswers(page).last();
  await react(page, lastForFailure, "✅");
  const attempted = await until(
    "the failed turn to reach the model",
    requests,
    (all) => reactionTurns(all).length > 0,
  );
  expect(reactionTurns(attempted)).toHaveLength(1);
  await page.locator('[role="alert"]').last().waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1000);
  // The seal stays: the reaction was stored, the answer is what failed.
  await chip(lastForFailure, "✅").waitFor({ timeout: 15_000 });
  expect(await chip(lastForFailure, "✅").getAttribute("aria-pressed")).toBe(
    "true",
  );
  await chooseModel(page, "gpt-6-luna");
  await clearReactions();

  await context.close();
}, 600_000);
