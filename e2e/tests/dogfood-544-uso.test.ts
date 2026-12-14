/**
 * #544, THE SECOND HALF OF THE HEADER: a real send proves which account paid.
 *
 * THE DEFECT THE CAPTURE SHOWED. With the saved model on CommandCode, clicking the ChatGPT plan's
 * tab left the chip reading "DeepSeek V4.1 Flash · ChatGPT" — a model that plan does not serve.
 * Two readings were possible: the chip was only a label taken from the browsed column, or the pick
 * itself had moved to the wrong account and the request would go there.
 *
 * THIS FILE SETTLES IT. It creates two real pool accounts (CommandCode's key and a ChatGPT plan),
 * both served by the fake provider, pins the Bot to a CommandCode model, browses the ChatGPT tab
 * and then SENDS a message. The fake provider answers, and `model_calls` — the row the usage panel
 * reads, with the account that paid — names the CommandCode account and no call at all on the
 * ChatGPT one. The chip, in the same state, still names CommandCode.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "bun";
import { type Browser, type BrowserContext, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = process.env.CAPTURAS_544;
const MODEL = "gpt-6-luna";
const ANSWER = "Oi! Sou o modelo falso do e2e.";
const COMMANDCODE_LABEL = "CommandCode";
const CHATGPT_LABEL = "ChatGPT";

let browser: Browser;
let context: BrowserContext;
let signedIn: Awaited<ReturnType<BrowserContext["storageState"]>>;
let agentId = "";
let channelId = "";
let commandCodeAccountId = "";
let chatGptAccountId = "";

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
      "-q",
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

/** A fake pool entry in the person's profile home, added by the same helper the app uses. */
function addPoolEntry(
  identity: string,
  label: string,
  provider: "commandcode" | "openai-codex",
): string {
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
  const payload = JSON.stringify({ apiKey: "fake-544-key", label });
  const add = spawnSync({
    cmd: [
      "sh",
      "-c",
      `printf '%s' '${payload}' | HOME='${home}' HERMES_HOME='${home}' HERMES_DISABLE_LAZY_INSTALLS=1 '${python}' -I '${join(ROOT, "server/scripts/hermes-model-accounts.py")}' '${source}' ${provider} add`,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (add.exitCode !== 0)
    throw new Error(
      `the fake account was not added: ${add.stderr.toString().slice(0, 400)}`,
    );
  const parsed = JSON.parse(add.stdout.toString()) as { createdId?: string };
  if (!parsed.createdId)
    throw new Error(`the fake account returned no entry: ${add.stdout}`);
  return parsed.createdId;
}

function insertAccount(
  userId: string,
  provider: string,
  label: string,
  kind: "api_key" | "subscription",
  priority: number,
): string {
  const poolEntryId = addPoolEntry(
    `person:${userId}`,
    label,
    provider as "commandcode" | "openai-codex",
  );
  return psql(
    `insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, account_identifier, priority, status)
     values ('person', '${userId}', '${provider}', '${label}', '${kind}', '${poolEntryId}', null, ${priority}, 'ok')
     returning id`,
  );
}

/**
 * The person's catalogue after the accounts exist.
 *
 * The server holds a reading for 30 s (`MODEL_CATALOGUE_CACHE_MS`), and another file in this run may
 * have read it before these accounts were inserted. When the first poll does not see them, let the
 * window pass and poll again: the expired read starts the refresh, the next one sees it.
 */
type Catalogue = {
  accounts?: Array<{ provider?: string }>;
  models?: Array<{ id?: string; account?: { id?: string } }>;
};

/**
 * The catalogue until it says what the test needs.
 *
 * The server holds a reading for 30 s, and one may predate the account just inserted; when the
 * first polls do not see it, let the window pass and poll again. The accounts are inserted one at a
 * time on purpose: the profile proxy creates its token on the first listing, and two listings
 * racing that first start can answer `proxy_auth_failed` to one of them.
 */
async function pollCatalogue(
  page: Awaited<ReturnType<BrowserContext["newPage"]>>,
  ok: (body: Catalogue) => boolean,
  what: string,
) {
  const started = Date.now();
  let waitedForExpiry = false;
  while (Date.now() - started < 75_000) {
    const body = (await (
      await page.request.get(`${BASE}/api/models`)
    ).json()) as Catalogue;
    if (ok(body)) return body;
    if (!waitedForExpiry && Date.now() - started > 3_000) {
      waitedForExpiry = true;
      await Bun.sleep(31_000);
    } else {
      await Bun.sleep(1_000);
    }
  }
  throw new Error(`the catalogue never listed ${what}`);
}

const providersOf = (body: Catalogue) =>
  new Set((body.accounts ?? []).map((account) => account.provider));

const listsModelOn = (body: Catalogue, accountId: string) =>
  (body.models ?? []).some(
    (model) => model.id === MODEL && model.account?.id === accountId,
  );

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
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id;
  if (!userId) throw new Error("the admin session has no user id");

  /*
   * ONE ACCOUNT, THEN THE OTHER. The profile proxy creates its token on the first listing; two
   * listings racing that start make one of them answer `proxy_auth_failed`. Inserting one at a
   * time gives the proxy a first request of its own.
   */
  commandCodeAccountId = insertAccount(
    userId,
    "commandcode",
    COMMANDCODE_LABEL,
    "api_key",
    0,
  );
  await pollCatalogue(
    page,
    (body) => listsModelOn(body, commandCodeAccountId),
    "the CommandCode account's models",
  );
  chatGptAccountId = insertAccount(
    userId,
    "openai-codex",
    CHATGPT_LABEL,
    "subscription",
    1,
  );
  /*
   * The catalogue first: a model saved on an account is validated against the listing, so the
   * account has to be in it before the agent or the conversation names it.
   */
  await pollCatalogue(
    page,
    (body) =>
      providersOf(body).has("commandcode") &&
      providersOf(body).has("openai-codex"),
    "both accounts in the column",
  );

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: `QA-544-uso-${process.pid}`,
      title: "Agente da conta escolhida",
      roleDescription:
        "Agente de teste do uso por conta. Responda em português.",
      visibility: "private",
    },
  });
  if (!created.ok())
    throw new Error(
      `the agent was not created: ${created.status()} ${await created.text()}`,
    );
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;

  const saved = await page.request.patch(`${BASE}/api/agents/${agentId}`, {
    data: {
      model: {
        provider: "commandcode",
        model: MODEL,
        accountId: commandCodeAccountId,
      },
    },
  });
  if (!saved.ok())
    throw new Error(
      `the model was not saved: ${saved.status()} ${await saved.text()}`,
    );

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok())
    throw new Error(
      `the conversation was not created: ${channel.status()} ${await channel.text()}`,
    );
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;

  /*
   * The conversation's pick, through the same endpoint the picker saves with. It is not the
   * catalogue's default (that one is the account's first listing), so the row keeps the model and
   * the account it names — which is what the chip must show and the run must follow.
   */
  const picked = await page.request.put(
    `${BASE}/api/channels/${channelId}/model`,
    {
      data: { model: MODEL, effort: null, accountId: commandCodeAccountId },
    },
  );
  if (!picked.ok())
    throw new Error(
      `the conversation pick was not saved: ${picked.status()} ${await picked.text()}`,
    );
  const readBack = (await (
    await page.request.get(`${BASE}/api/channels/${channelId}/model`)
  ).json()) as { model?: string | null; accountId?: string | null };
  if (readBack.model !== MODEL || readBack.accountId !== commandCodeAccountId)
    throw new Error(
      `the pick did not read back as saved: ${JSON.stringify(readBack)}`,
    );
  signedIn = await context.storageState();
}, 420_000);

afterAll(async () => {
  /*
   * The scenario's own Bot and conversation go away, so a capture file that runs after this one
   * does not show the test's "QA-544-uso" row in the sidebar. The accounts and the usage rows stay:
   * they are the evidence.
   */
  if (channelId)
    await context.request
      .delete(`${BASE}/api/channels/${channelId}`)
      .catch(() => undefined);
  if (agentId)
    await context.request
      .delete(`${BASE}/api/agents/${agentId}`)
      .catch(() => undefined);
  await context.close();
  await browser?.close();
});

test(
  "with the ChatGPT tab open, the message pays the saved CommandCode account",
  async () => {
    const opened = await browser.newContext({
      viewport: e2eConfig.desktop,
      baseURL: BASE,
      storageState: signedIn,
    });
    const at = await opened.newPage();
    at.setDefaultTimeout(120_000);
    await at.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });

    const chip = at.locator('[data-slot="conversation-model"]').first();
    await chip.waitFor({ timeout: 90_000 });
    // The Bot's saved pair, before the popover opens.
    expect(await chip.innerText()).toContain(COMMANDCODE_LABEL);

    await chip.click();
    const popup = at.locator('[role="dialog"]').last();
    await popup.waitFor({ timeout: 30_000 });
    const chatGptTab = popup.getByRole("tab", { name: CHATGPT_LABEL }).first();
    await chatGptTab.waitFor({ timeout: 30_000 });
    await chatGptTab.click();
    // The column follows the choice, so the ChatGPT panel is the one on screen.
    await popup.getByText(CHATGPT_LABEL).first().waitFor({ timeout: 30_000 });
    expect(await chip.innerText()).toContain(COMMANDCODE_LABEL);
    expect(await chip.innerText()).not.toContain(CHATGPT_LABEL);

    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await at.screenshot({
        path: join(SHOTS, "544-uso-1440-claro-pt.png"),
      });
    }
    /*
     * Close the popover without picking anything, so what the run inherits is the saved pair and
     * not a click on the ChatGPT panel.
     */
    await at.keyboard.press("Escape");

    const box = at.locator('[contenteditable="true"][role="textbox"]').first();
    await box.waitFor({ timeout: 60_000 });
    await box.click();
    await box.fill("diga oi");
    await at.keyboard.press("Enter");
    await at.getByText(ANSWER, { exact: false }).first().waitFor({
      timeout: 120_000,
    });

    /*
     * WHERE THE USAGE ROSE. One row per answered call, with the account that paid; the run is
     * recorded at the end of the turn, so the row may land a moment after the answer.
     */
    let row = "";
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      row = psql(
        "select coalesce(account_id::text, '') || '|' || provider || '|' || model || '|' || outcome from model_calls order by created_at desc limit 1",
      );
      if (row.includes(commandCodeAccountId)) break;
      await Bun.sleep(1_000);
    }
    expect(row.split("|")[0]).toBe(commandCodeAccountId);
    expect(row.split("|")[1]).toBe("commandcode");
    expect(row.split("|")[2]).toBe(MODEL);
    expect(row.split("|")[3]).toBe("ok");

    const onChatGpt = psql(
      `select count(*) from model_calls where account_id = '${chatGptAccountId}'`,
    );
    expect(onChatGpt).toBe("0");

    await opened.close();
  },
  { timeout: 300_000 },
);
