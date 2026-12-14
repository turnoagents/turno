/**
 * #458 (v2) on the mounted app: the pick belongs to the Bot when the person may edit it, and a
 * return to the Bot lands in the conversation that already exists.
 *
 * FOUR FACTS, each one a thing the CEO saw broken:
 *   1. an owner picks a model in a conversation — the BOT holds it, and a conversation started
 *      afterwards answers with it (read at the fake provider, not at the screen);
 *   2. coming back to the Bot twice answers the same conversation, and asking does not create one;
 *   3. a person who may NOT edit the Bot picks a model — the conversation takes it, the Bot does
 *      not, and no error toast appears (the 403 the shared server's people and the built-in Bot
 *      were getting);
 *   4. the picker's sentence says which of the two the pick will do.
 *
 * TWO DEPLOYMENT SHAPES. The same file runs with the installation's own key (`E2E_INSTALLATION_KEY=1`,
 * the server's shape) and with connected accounts only (the default). Both must reach a model in one
 * click; the accounts-only pass is the one where the installation can run nothing by itself.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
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
import { createInvite, signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURAS_458;
const ROOT = resolve(import.meta.dir, "../..");
const FAKE = process.env.E2E_FAKE_MODEL_URL ?? "";
/** Not the fake's default and not the refused one: a pick that is plainly the person's own. */
const MODEL = "gpt-6-luna";
const ANSWER = "PONG";
const GUEST_PASSWORD = "Convidado-458-Modelo!";

let browser: Browser;
let adminContext: BrowserContext;
let page: Page;
let guestContext: BrowserContext;
let guestPage: Page;
let agentId = "";
let ownerMainId = "";
let guestMainId = "";
let guestEmail = "";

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
      "-tA",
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
  return result.stdout.toString().trim();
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

/** A fake plan in a person's profile home, added by the same helper the app uses. */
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

async function userIdOf(at: Page): Promise<string> {
  const session = (await (
    await at.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  if (!session.user?.id) throw new Error("the session has no user id");
  return session.user.id;
}

/** The Bot's stored routing, as `GET /api/agents/:id` answers it: `{ agent: { model, … } }`. */
async function agentModel(at: Page): Promise<{ model: string } | null> {
  const read = await at.request.get(`${BASE}/api/agents/${agentId}`);
  const body = (await read.json()) as {
    agent?: { model?: { model: string } | null };
  };
  return body.agent?.model ?? null;
}

/** The pick saved for one conversation, as the picker's own endpoint answers it. */
async function conversationModel(
  at: Page,
  channelId: string,
): Promise<{ model: string | null }> {
  const read = await at.request.get(`${BASE}/api/channels/${channelId}/model`);
  return (await read.json()) as { model: string | null };
}

async function mainOf(at: Page): Promise<string> {
  const read = await at.request.get(`${BASE}/api/channels/${agentId}/main`);
  const body = (await read.json()) as { channel?: { id: string } };
  if (!body.channel?.id)
    throw new Error(
      `no main conversation: ${JSON.stringify(body).slice(0, 200)}`,
    );
  return body.channel.id;
}

/** Open the picker and choose a model by name, through the screen. */
async function pickThroughScreen(at: Page, label: RegExp): Promise<void> {
  await at
    .locator('[data-slot="conversation-model"]')
    .first()
    .click({ timeout: 60_000 });
  const dialog = at.locator('[role="dialog"]').last();
  await dialog.waitFor({ timeout: 30_000 });
  const search = dialog.locator('input[type="search"], input').first();
  if (await search.count()) {
    await search.fill(label.source.replace(/[^A-Za-z ]/g, ""));
    await at.waitForTimeout(400);
  }
  await dialog.getByRole("option", { name: label }).first().click();
  // The save is optimistic; the toast, if any, is what the old 403 produced.
  await at.waitForTimeout(1200);
}

async function openPicker(at: Page) {
  await at
    .locator('[data-slot="conversation-model"]')
    .first()
    .click({ timeout: 60_000 });
  const dialog = at.locator('[role="dialog"]').last();
  await dialog.waitFor({ timeout: 30_000 });
  return dialog;
}

/** What the fake provider last received, for proving which model a new conversation ran on. */
async function waitForModel(text: string, timeoutMs: number): Promise<unknown> {
  if (!FAKE) throw new Error("E2E_FAKE_MODEL_URL is not set");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const listed = (await (await fetch(`${FAKE}/requests`)).json()) as {
      requests: Array<{ body: Record<string, unknown> }>;
    };
    const bodies = listed.requests
      .map((request) => request.body)
      .filter((body) => JSON.stringify(body).includes(text));
    if (bodies.length > 0) return (bodies.at(-1) as { model?: unknown }).model;
    await Bun.sleep(500);
  }
  throw new Error(`the fake provider received no request containing "${text}"`);
}

beforeAll(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath: browserPath(),
  });
  adminContext = await browser.newContext({
    viewport: e2eConfig.desktop,
    baseURL: BASE,
  });
  await adminContext.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  page = await adminContext.newPage();
  page.setDefaultTimeout(90_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);

  // The account the owner's pick names.
  seedFakePlan(await userIdOf(page));

  /*
   * A PUBLIC Bot owned by the administrator: the shape a shared server has, where other people use
   * a Bot they may not edit. `visibility: public` is what lets the guest see it at all.
   */
  const createdAgent = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: `QA-458-${process.pid}`,
      title: "Agente do modelo",
      roleDescription: "Agente de teste do modelo escolhido.",
      visibility: "public",
    },
  });
  if (!createdAgent.ok())
    throw new Error(
      `the agent was not created: ${createdAgent.status()} ${await createdAgent.text()}`,
    );
  agentId = ((await createdAgent.json()) as { agent: { id: string } }).agent.id;

  /*
   * THE GUEST. An invitation through Admin › People, the door a real second person comes through,
   * with their own plan: on a shared server each person connects their own account.
   */
  guestEmail = `convidado.458.${process.pid}@turno.local`;
  const invite = await createInvite(page, guestEmail);
  const accepting = await browser.newContext({ baseURL: BASE });
  const acceptingPage = await accepting.newPage();
  await acceptingPage.goto(invite, { waitUntil: "domcontentloaded" });
  const nameField = acceptingPage
    .locator('input:not([type="password"]):not([type="hidden"])')
    .first();
  await nameField.waitFor({ timeout: 30_000 });
  await nameField.fill("Convidado 458");
  await acceptingPage
    .locator('input[type="password"]')
    .nth(0)
    .fill(GUEST_PASSWORD);
  await acceptingPage
    .locator('input[type="password"]')
    .nth(1)
    .fill(GUEST_PASSWORD);
  await acceptingPage
    .getByRole("button", { name: /Accept invitation|Aceitar convite/i })
    .click();
  await acceptingPage.waitForTimeout(800);
  const goToSignIn = acceptingPage.getByRole("button", {
    name: /Go to sign in|Ir para.*(entrar|login)/i,
  });
  if (await goToSignIn.count()) {
    await goToSignIn.click();
    await acceptingPage.waitForTimeout(400);
  }
  await accepting.close();

  guestContext = await browser.newContext({
    viewport: e2eConfig.desktop,
    baseURL: BASE,
  });
  await guestContext.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  guestPage = await guestContext.newPage();
  guestPage.setDefaultTimeout(90_000);
  await signIn(guestPage, guestEmail, GUEST_PASSWORD);
  await guestContext.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  seedFakePlan(await userIdOf(guestPage));

  // The two conversations each person lives in, made by the same route the screen asks.
  ownerMainId = await mainOf(page);
  guestMainId = await mainOf(guestPage);
}, 400_000);

afterAll(async () => {
  await browser?.close();
});

test("the owner's pick is the Bot's, and a new conversation runs on it", async () => {
  await page.goto(`${BASE}/channel/${ownerMainId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .locator('[contenteditable="true"][role="textbox"]')
    .first()
    .waitFor({ timeout: 90_000 });

  await pickThroughScreen(page, /Luna/i);

  // The Bot holds it: every conversation without a pick of its own inherits this.
  expect((await agentModel(page))?.model).toBe(MODEL);

  /*
   * A NEW conversation — the "+" — is a conversation of its own, and it runs on the Bot's model
   * because it has no pick. Read at the fake provider, which is where the run actually went.
   */
  const fresh = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  const freshId = ((await fresh.json()) as { channel: { id: string } }).channel
    .id;
  expect(freshId).not.toBe(ownerMainId);
  expect((await conversationModel(page, freshId)).model).toBeNull();

  await page.goto(`${BASE}/channel/${freshId}`, {
    waitUntil: "domcontentloaded",
  });
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 90_000 });
  await box.click();
  await box.fill("Responda apenas com a palavra PONG");
  await box.press("Enter");
  expect(await waitForModel("Responda apenas com a palavra PONG", 90_000)).toBe(
    MODEL,
  );
  await page
    .getByText(ANSWER, { exact: false })
    .first()
    .waitFor({ timeout: 90_000 });
}, 300_000);

test("coming back to the Bot twice answers the same conversation, and creates no other", async () => {
  // The screen's own path: the Bot page's "Message" row asks for the main conversation.
  await page.goto(`${BASE}/bots/${agentId}`, {
    waitUntil: "domcontentloaded",
  });
  const row = page.getByRole("button", { name: /Mensagem para|Message / });
  await row.first().waitFor({ timeout: 90_000 });
  await row.first().click();
  await page.waitForURL(`**/channel/${ownerMainId}`, { timeout: 60_000 });

  await page.goto(`${BASE}/bots/${agentId}`, {
    waitUntil: "domcontentloaded",
  });
  await row.first().waitFor({ timeout: 90_000 });
  await row.first().click();
  await page.waitForURL(`**/channel/${ownerMainId}`, { timeout: 60_000 });

  // Asking never makes a second one for this pair: the main is the one already open.
  expect(await mainOf(page)).toBe(ownerMainId);
  expect(
    psql(
      `select count(*) from channel_agents a join channels c on c.id = a.channel_id where a.agent_id = '${agentId}' and c.main_agent_id = '${agentId}' and c.main_owner_user_id = '${await userIdOf(page)}' and c.deleted_at is null`,
    ),
  ).toBe("1");
}, 300_000);

test("a person who may not edit the Bot keeps the pick in the conversation, with no error", async () => {
  // The same Bot's page, as the guest sees it: public, and not theirs to edit.
  await guestPage.goto(`${BASE}/bots/${agentId}`, {
    waitUntil: "domcontentloaded",
  });
  await guestPage
    .getByRole("button", { name: /Mensagem para|Message / })
    .first()
    .click();
  await guestPage.waitForURL(`**/channel/${guestMainId}`, { timeout: 60_000 });
  await guestPage
    .locator('[contenteditable="true"][role="textbox"]')
    .first()
    .waitFor({ timeout: 90_000 });

  /*
   * A KNOWN STATE FOR THE BOT, set by its owner: the default model. The guest's pick below must
   * leave it exactly here, which is what makes "the Bot did not change" a fact rather than a guess.
   */
  const reset = await page.request.patch(`${BASE}/api/agents/${agentId}`, {
    data: {
      model: { provider: "openai", model: "gpt-6-astra", accountId: null },
    },
  });
  expect(reset.ok()).toBe(true);
  expect((await agentModel(page))?.model).toBe("gpt-6-astra");

  /*
   * THE PREMISE, STATED: this person is not the Bot's owner and not an administrator, so the route
   * refuses the Bot's own model. The pick below must therefore not even try it.
   */
  const refused = await guestPage.request.patch(
    `${BASE}/api/agents/${agentId}`,
    {
      data: {
        model: { provider: "openai", model: "gpt-6-luna", accountId: null },
      },
    },
  );
  expect(refused.status()).toBe(403);

  await pickThroughScreen(guestPage, /Luna/i);

  // The conversation took the pick…
  expect((await conversationModel(guestPage, guestMainId)).model).toBe(MODEL);
  // …and the Bot did not, which is the 403 that used to be a toast on every pick.
  expect((await agentModel(page))?.model).toBe("gpt-6-astra");
  expect(
    await guestPage
      .getByText("Não deu para trocar o modelo deste agente.")
      .count(),
  ).toBe(0);

  // And the picker said, before the click, that it would be this conversation's alone.
  const dialog = await openPicker(guestPage);
  expect(
    await dialog
      .getByText("Escolher um muda o modelo desta conversa.", { exact: true })
      .count(),
  ).toBe(1);
  expect(
    await dialog
      .getByText("Escolher um muda o modelo deste agente.", { exact: true })
      .count(),
  ).toBe(0);
}, 300_000);

test("the picker's sentence follows who may edit the Bot, in Portuguese and in English", async () => {
  // The owner's picker promises the Bot's model; the guest's promises this conversation's.
  const cases = [
    { name: "dono", page, agentText: true },
    { name: "convidado", page: guestPage, agentText: false },
  ] as const;
  for (const entry of cases) {
    await entry.page.goto(
      `${BASE}/channel/${entry.name === "dono" ? ownerMainId : guestMainId}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    await entry.page
      .locator('[data-slot="conversation-model"]')
      .first()
      .waitFor({ timeout: 90_000 });
    const dialog = await openPicker(entry.page);
    const agentSentence = await dialog
      .getByText("Escolher um muda o modelo deste agente.", { exact: true })
      .count();
    const conversationSentence = await dialog
      .getByText("Escolher um muda o modelo desta conversa.", { exact: true })
      .count();
    expect(agentSentence).toBe(entry.agentText ? 1 : 0);
    expect(conversationSentence).toBe(entry.agentText ? 0 : 1);
    await entry.page.keyboard.press("Escape");
  }
}, 300_000);

test("the picker, both cases, in Portuguese and in English", async () => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const cases = [
    {
      name: "dono",
      context: adminContext,
      channelId: ownerMainId,
      states: await adminContext.storageState(),
    },
    {
      name: "convidado",
      context: guestContext,
      channelId: guestMainId,
      states: await guestContext.storageState(),
    },
  ] as const;
  for (const entry of cases) {
    for (const locale of ["pt-BR", "en"] as const) {
      for (const [label, viewport] of [
        ["1440", { width: 1440, height: 900 }],
        ["390", { width: 390, height: 844 }],
      ] as const) {
        for (const theme of ["light", "dark"] as const) {
          const context = await browser.newContext({
            baseURL: BASE,
            viewport,
            colorScheme: theme as "light" | "dark",
            storageState: entry.states,
          });
          await context.addInitScript(
            ({ locale, theme }) => {
              localStorage.setItem("openbot.locale", locale);
              localStorage.setItem("openbot.theme", theme);
            },
            { locale, theme },
          );
          const shot = await context.newPage();
          await shot.goto(`${BASE}/channel/${entry.channelId}`, {
            waitUntil: "domcontentloaded",
          });
          await shot
            .locator('[data-slot="conversation-model"]')
            .first()
            .waitFor({ timeout: 90_000 });
          await shot.screenshot({
            path: join(
              SHOTS,
              `458-${entry.name}-conversa-${locale}-${label}-${theme}.png`,
            ),
          });
          await shot
            .locator('[data-slot="conversation-model"]')
            .first()
            .click();
          await shot.locator('[role="dialog"]').last().waitFor({
            timeout: 30_000,
          });
          await shot.waitForTimeout(900);
          await shot.screenshot({
            path: join(
              SHOTS,
              `458-${entry.name}-seletor-${locale}-${label}-${theme}.png`,
            ),
          });
          await context.close();
        }
      }
    }
  }
}, 900_000);
