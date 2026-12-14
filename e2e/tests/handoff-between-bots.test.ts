/**
 * #193: one Bot asks another, the answer comes back, and the asking Bot can interrupt it.
 *
 * Against the fake model, so what is measured is the tool path and the transcript, not a provider.
 * It runs after `caminho-real` because it connects a fake plan and creates its own two Bots.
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
  type Locator,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const OUT = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-11-17/193ui-prisma/capturas",
);
const ROOT = resolve(import.meta.dir, "../..");
const FAKE = process.env.E2E_FAKE_MODEL_URL ?? "";

const A = "QA-193-Iris";
const B = "QA-193-Atlas";
let browser: Browser;
let context: BrowserContext;
let page: Page;
let channelId = "";
let secondChannelId = "";
let agentA = "";
let agentB = "";
let planAccountId = "";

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
  psql(
    `insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, priority, status)
     values ('person', '${userId}', 'openai-codex', 'Conta 1', 'subscription', '${addPoolEntry(`person:${userId}`, "Conta 1")}', 0, 'ok')`,
  );
}

async function createAgent(name: string): Promise<string> {
  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name,
      title: name,
      roleDescription:
        "Agente de teste da mensagem entre agentes. Responda em português.",
      visibility: "public",
    },
  });
  if (!created.ok())
    throw new Error(
      `agent ${name}: ${created.status()} ${await created.text()}`,
    );
  return ((await created.json()) as { agent: { id: string } }).agent.id;
}

async function pinFakePlan(agentId: string): Promise<void> {
  const saved = await page.request.patch(`${BASE}/api/agents/${agentId}`, {
    data: {
      model: {
        provider: "openai",
        model: "gpt-6-luna",
        accountId: planAccountId,
      },
    },
  });
  if (!saved.ok())
    throw new Error(`plan ${agentId}: ${saved.status()} ${await saved.text()}`);
}

/**
 * Approve the product's card when this person has "ask before making changes" on.
 *
 * `caminho-real` turns that preference on; a delegation is a change, so `message_bot` asks before
 * it is recorded. That is the product behaving, not a test leaking: the card is part of the flow.
 * With the preference off (the file alone), the answer arrives and no card is clicked.
 */
async function approveIfAsked(page: Page, done: Locator): Promise<void> {
  /*
   * The turn can ask more than once: a `message_bot` hand-off and then an `interrupt_agent` are
   * two decisions. Answer each card that appears until the sentence the test waits for lands; the
   * bound is only a guard against a card nobody can close.
   */
  for (let card = 0; card < 3; card += 1) {
    const approve = page
      .getByRole("button", { name: /Permitir uma vez/ })
      .first();
    const either = approve.or(done.first());
    await either.waitFor({ state: "visible", timeout: 90_000 });
    if (!(await approve.isVisible().catch(() => false))) return;
    const before = await page
      .getByRole("button", { name: /Permitir uma vez/ })
      .count();
    await approve.click();
    /*
     * The answered card disables and folds away before the next one (or the answer) is drawn.
     * Waiting for its removal, instead of clicking the same disabled button again, is what lets a
     * second decision in the same turn be answered.
     */
    await page.waitForFunction(
      (count) =>
        [...document.querySelectorAll("button")].filter(
          (button) => button.textContent?.trim() === "Permitir uma vez",
        ).length < count,
      before,
      { timeout: 30_000 },
    );
  }
  await done.first().waitFor({ state: "visible", timeout: 90_000 });
}

async function send(prompt: string, channel = channelId): Promise<void> {
  await page.goto(`${BASE}/channel/${channel}`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000,
  });
  await page.waitForTimeout(1800);
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 10_000 });
  await box.fill(prompt, { timeout: 10_000 });
  await page.keyboard.press("Enter");
}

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
  page = await context.newPage();
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);

  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id;
  if (!userId) throw new Error("the admin session has no user id");
  seedFakePlan(userId);
  const listed = (await (
    await page.request.get(`${BASE}/api/me/model-accounts`)
  ).json()) as { accounts?: Array<{ id: string; provider: string }> };
  const account = listed.accounts?.find(
    (candidate) => candidate.provider === "openai-codex",
  );
  if (!account) throw new Error("the fake plan is not listed");
  planAccountId = account.id;

  agentA = await createAgent(A);
  agentB = await createAgent(B);
  await pinFakePlan(agentA);
  await pinFakePlan(agentB);
  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentA] },
  });
  if (!channel.ok())
    throw new Error(`channel: ${channel.status()} ${await channel.text()}`);
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
  /*
   * THE STATE THIS TEST NEEDS. `caminho-real` turns "ask before making changes" on; a delegation
   * is a change, so the hand-off asks. Preparing it here makes the file the same alone and after
   * the other e2e, and the card is answered in the flow instead of the preference being turned off.
   */
  const preferences = await page.request.patch(
    `${BASE}/api/approvals/preferences`,
    { data: { enabled: true, hostCommands: "ask" } },
  );
  if (!preferences.ok())
    throw new Error(
      `approval preferences: ${preferences.status()} ${await preferences.text()}`,
    );
}, 240_000);

afterAll(async () => {
  await browser?.close();
});

test("A asks B, B answers asynchronously, and the markers name both", async () => {
  await send(`peça ao ${B} para responder PONG`);
  const pong = page.getByText("PONG", { exact: true }).first();
  await approveIfAsked(page, pong);
  await pong.waitFor({ timeout: 90_000 });
  console.log("BODY", (await page.locator("body").innerText()).slice(-2500));
  const requests = await fetch(`${FAKE}/requests`).then(
    (response) =>
      response.json() as Promise<{
        requests: Array<{ body: Record<string, unknown> }>;
      }>,
  );
  console.log(
    "TOOLS",
    JSON.stringify(
      requests.requests.map((request) =>
        (
          request.body.tools as
            | Array<{ name?: string; function?: { name?: string } }>
            | undefined
        )?.map((tool) => tool.name ?? tool.function?.name),
      ),
    ),
  );
  const text = await page.locator("body").innerText();
  expect(text).toContain("PONG");
  const request = page
    .getByRole("button", {
      name: new RegExp(`^Mensagem de ${A}, \\d{2}:\\d{2}$`),
    })
    .first();
  await request.waitFor({ timeout: 30_000 });
  expect(await request.getAttribute("aria-expanded")).toBe("false");
  await request.click();
  expect(await request.getAttribute("aria-expanded")).toBe("true");
  expect(
    await page
      .getByText("Responda apenas com a palavra PONG.", { exact: true })
      .first()
      .isVisible(),
  ).toBe(true);
  await request.click();
  expect(await request.getAttribute("aria-expanded")).toBe("false");

  const answer = page
    .getByRole("button", {
      name: new RegExp(`^Respondeu ${B}, \\d{2}:\\d{2}$`),
    })
    .first();
  await answer.waitFor({ timeout: 30_000 });
  expect(await answer.getAttribute("aria-expanded")).toBe("true");
  await answer.click();
  expect(await answer.getAttribute("aria-expanded")).toBe("false");
  await answer.click();
  expect(await answer.getAttribute("aria-expanded")).toBe("true");
  console.log(
    "FIRST_LABELS",
    JSON.stringify(
      await page
        .getByRole("button")
        .evaluateAll((elements) =>
          elements
            .map((element) => element.getAttribute("aria-label"))
            .filter(
              (label) =>
                label?.includes("Mensagem de") || label?.includes("Respondeu"),
            ),
        ),
    ),
  );
  console.log(
    "FIRST_TIMES",
    JSON.stringify(
      await page.evaluate(() =>
        Object.fromEntries(
          Object.entries(localStorage).filter(([key]) =>
            key.startsWith("openbot:activity-times:"),
          ),
        ),
      ),
    ),
  );
}, 120_000);

test("A interrupts the task it asked B to do", async () => {
  // A fresh conversation: the previous test's handed-over hop is still in this one's history,
  // and the fake reads the last ask as if it were new.
  const created = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentA] },
  });
  if (!created.ok())
    throw new Error(
      `second channel: ${created.status()} ${await created.text()}`,
    );
  const second = ((await created.json()) as { channel: { id: string } }).channel
    .id;
  secondChannelId = second;
  await send(`peça ao ${B} para demorar e interrompa`, second);
  const interruptedAnswer = page
    .getByText("Interrompi o outro agente.", { exact: true })
    .first();
  await approveIfAsked(page, interruptedAnswer);
  await interruptedAnswer.waitFor({ timeout: 90_000 });
  const informed = page
    .getByRole("button", {
      name: new RegExp(`^Informou ${B}, \\d{2}:\\d{2}$`),
    })
    .first();
  await informed.waitFor({ timeout: 30_000 });
  const interrupted = page
    .getByRole("button", {
      // The approval resumes the run after the page stopped watching the call, so this marker can
      // have no watched hour; the interruption itself is what this test proves.
      name: new RegExp(`^Interrompeu ${B}(, \\d{2}:\\d{2})?$`),
    })
    .first();
  await interrupted.waitFor({ timeout: 30_000 });
  await informed.click();
  expect(
    await page
      .getByText("Demore 10 segundos e então responda.", { exact: true })
      .first()
      .isVisible(),
  ).toBe(true);
}, 120_000);

test("the markers are readable at 1440 and 390, light and dark", async () => {
  mkdirSync(OUT, { recursive: true });
  for (const width of [1440, 390]) {
    for (const scheme of ["light", "dark"] as const) {
      /*
       * THE SAME CONTEXT, so the timeline's watched hours are the live page's own. A copied
       * `storageState` is a snapshot, and a capture read before its last write drew a marker with
       * no hour.
       */
      const page2 = await context.newPage();
      await page2.setViewportSize({
        width,
        height: width === 390 ? 844 : 900,
      });
      await page2.emulateMedia({ colorScheme: scheme });
      await page2.addInitScript((theme) => {
        localStorage.setItem("openbot.locale", "pt-BR");
        localStorage.setItem("openbot.theme", theme);
      }, scheme);
      for (const [name, id, opener] of [
        [
          "conversa",
          channelId,
          new RegExp(`^Mensagem de ${A}, \\d{2}:\\d{2}$`),
        ],
        [
          "interrupcao",
          secondChannelId,
          new RegExp(`^Informou ${B}, \\d{2}:\\d{2}$`),
        ],
      ] as const) {
        await page2.goto(`${BASE}/channel/${id}`, {
          waitUntil: "domcontentloaded",
        });
        await page2.waitForTimeout(2500);
        if (name === "conversa") {
          console.log("CAPTURE_URL", page2.url());
          console.log(
            "CAPTURE_LABELS",
            JSON.stringify(
              await page2
                .getByRole("button")
                .evaluateAll((elements) =>
                  elements
                    .map((element) => element.getAttribute("aria-label"))
                    .filter(
                      (label) =>
                        label?.includes("Mensagem de") ||
                        label?.includes("Respondeu"),
                    ),
                ),
            ),
          );
          console.log(
            "CAPTURE_TIMES",
            JSON.stringify(
              await page2.evaluate(() =>
                Object.fromEntries(
                  Object.entries(localStorage).filter(([key]) =>
                    key.startsWith("openbot:activity-times:"),
                  ),
                ),
              ),
            ),
          );
        }
        const marker = page2.getByRole("button", { name: opener }).first();
        await marker.scrollIntoViewIfNeeded();
        await page2.screenshot({
          path: `${OUT}/193ui-${name}-${width}-${scheme}-fechado.png`,
          fullPage: false,
        });
        await marker.click();
        await page2.waitForTimeout(400);
        await page2.screenshot({
          path: `${OUT}/193ui-${name}-${width}-${scheme}-aberto.png`,
          fullPage: false,
        });
      }
      await page2.close();
    }
  }
}, 120_000);
