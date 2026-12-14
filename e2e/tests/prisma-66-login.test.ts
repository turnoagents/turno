/**
 * #790 — the private sign-in card inside the open conversation, end to end.
 *
 * The fake model asks the Bot to open a page and then to request the person's sign-in. The card is
 * captured in its three states on the full grid (1440/390, light/dark, pt-BR/en): waiting for the
 * person, the private form open, and refused. No real site, no real credential, no network.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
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
  "../../../../turno/entregas/2026-12-09/prisma-66/capturas",
);
mkdirSync(SHOTS, { recursive: true });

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
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 800)}`);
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
    {
      mode: 0o600,
    },
  );
  const script = join(
    import.meta.dir,
    "../../server/scripts/hermes-model-accounts.py",
  );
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

let browser: Browser;
let agentId = "";
const channelByName: Record<string, string> = {};
let localSite: ReturnType<typeof Bun.serve> | undefined;
let storage: Awaited<ReturnType<BrowserContext["storageState"]>>;
let siteUrl = "";

function prompt(locale: "pt-BR" | "en"): string {
  return locale === "pt-BR"
    ? `Peça o acesso privado a ${siteUrl}.`
    : `Ask for the sign-in at ${siteUrl}.`;
}

const copy = {
  "pt-BR": {
    waiting: "Esperando você entrar",
    open: "Abrir acesso privado",
    form: "Digite seu login",
    decline: "Recusar",
    declined: "Você recusou o acesso",
    reply: "A pessoa não autorizou o login",
    working: "Trabalhando...",
    allow: "Permitir uma vez",
    closeComputer: "Fechar computador",
    closeScreen: "Fechar a tela do agente",
  },
  en: {
    waiting: "Waiting for you to sign in",
    open: "Open private sign-in",
    form: "Enter your login",
    decline: "Decline",
    declined: "You declined the sign-in",
    reply: "The person did not authorize the sign-in",
    working: "Working...",
    allow: "Allow once",
    closeComputer: "Close Computer",
    closeScreen: "Close the agent's screen",
  },
} as const;

beforeAll(async () => {
  localSite = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Página de login do teste</title></head><body><h1>Entre para continuar</h1><form><label>Usuário <input name="user"></label><label>Senha <input name="password" type="password"></label><button>Entrar</button></form></body></html>',
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });
  siteUrl = `http://127.0.0.1:${localSite.port}/`;

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: e2eConfig.desktop });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  storage = await context.storageState();
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id ?? "";
  if (!userId) throw new Error("the admin session has no user id");
  psql(
    `insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, priority, status)
     values ('person', '${userId}', 'openai-codex', 'Conta 1', 'subscription', '${addPoolEntry(`person:${userId}`, "Conta 1")}', 0, 'ok')`,
  );
  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Nina",
      title: "Pesquisa",
      roleDescription: "Abre páginas e pede o acesso da pessoa.",
      visibility: "private",
    },
  });
  if (!created.ok()) throw new Error(await created.text());
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  for (const [name] of VARIANTS) {
    const channel = await page.request.post(`${BASE}/api/channels`, {
      data: { agentIds: [agentId] },
    });
    if (!channel.ok()) throw new Error(await channel.text());
    channelByName[name] = (
      (await channel.json()) as { channel: { id: string } }
    ).channel.id;
  }
  const listed = (await (
    await page.request.get(`${BASE}/api/me/model-accounts`)
  ).json()) as { accounts?: Array<{ id: string; provider: string }> };
  const account = listed.accounts?.find(
    (candidate) => candidate.provider === "openai-codex",
  );
  if (!account) throw new Error("the fake plan account is not listed");
  let saved: Awaited<ReturnType<typeof page.request.patch>> | undefined;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    saved = await page.request.patch(`${BASE}/api/agents/${agentId}`, {
      data: {
        model: {
          provider: "openai",
          model: "gpt-6-luna",
          accountId: account.id,
        },
      },
    });
    if (saved.ok()) break;
    await Bun.sleep(2_000);
  }
  if (!saved?.ok()) throw new Error(await saved?.text());
  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
  localSite?.stop(true);
});

async function contextFor(
  viewport: { width: number; height: number },
  theme: "light" | "dark",
  locale: "pt-BR" | "en",
  channelId: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport, storageState: storage });
  await context.addInitScript(
    ([t, l]) => {
      localStorage.setItem("openbot-theme", t);
      localStorage.setItem("openbot.locale", l);
    },
    [theme, locale] as const,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .locator('[contenteditable="true"][role="textbox"], textarea')
    .first()
    .waitFor({ state: "visible" });
  return { context, page };
}

const VARIANTS = [
  ["1440-claro-pt", e2eConfig.desktop, "light", "pt-BR"],
  ["1440-claro-en", e2eConfig.desktop, "light", "en"],
  ["1440-escuro-pt", e2eConfig.desktop, "dark", "pt-BR"],
  ["1440-escuro-en", e2eConfig.desktop, "dark", "en"],
  ["390-claro-pt", e2eConfig.mobile, "light", "pt-BR"],
  ["390-claro-en", e2eConfig.mobile, "light", "en"],
  ["390-escuro-pt", e2eConfig.mobile, "dark", "pt-BR"],
  ["390-escuro-en", e2eConfig.mobile, "dark", "en"],
] as const;

/** The panel the browser tool opens sits over the chat; it is not part of the card. */
async function closeComputerPanel(
  page: Page,
  expected: { closeComputer: string; closeScreen: string },
) {
  for (const name of [expected.closeComputer, expected.closeScreen]) {
    const button = page.getByRole("button", { name, exact: true }).last();
    if (await button.isVisible().catch(() => false)) {
      await button.click();
      await Bun.sleep(300);
      return;
    }
  }
}

for (const [name, viewport, theme, locale] of VARIANTS) {
  test(`sign-in card ${name}`, async () => {
    const expected = copy[locale];
    const { context, page } = await contextFor(
      viewport,
      theme,
      locale,
      channelByName[name],
    );
    const seen: string[] = [];
    page.on("response", (response) => {
      if (response.url().includes("/api/sign-in-requests"))
        seen.push(
          `${response.status()} ${response.request().method()} ${response.url()}`,
        );
    });
    page.on("console", (message) => {
      if (message.type() === "error") seen.push(`console: ${message.text()}`);
    });
    try {
      const box = page
        .locator('[contenteditable="true"][role="textbox"], textarea')
        .first();
      await box.fill(prompt(locale));
      await page.keyboard.press("Enter");

      const deadline = Date.now() + 90_000;
      let drew = false;
      while (Date.now() < deadline) {
        const approval = page.getByRole("button", {
          name: expected.allow,
          exact: true,
        });
        if (
          await approval
            .last()
            .isVisible()
            .catch(() => false)
        ) {
          await approval.last().click();
        }
        await closeComputerPanel(page, expected);
        if (
          await page
            .getByRole("button", { name: expected.open, exact: true })
            .last()
            .isVisible()
            .catch(() => false)
        ) {
          drew = true;
          break;
        }
        await Bun.sleep(500);
      }
      if (!drew) {
        writeFileSync(
          `${SHOTS}/debug-${name}.json`,
          JSON.stringify(seen, null, 2),
        );
        writeFileSync(`${SHOTS}/debug-${name}.html`, await page.content());
        await page.screenshot({ path: `${SHOTS}/debug-${name}.png` });
      }
      await page
        .getByRole("button", { name: expected.open, exact: true })
        .last()
        .waitFor({ state: "visible", timeout: 30_000 });
      await closeComputerPanel(page, expected);
      await page.screenshot({ path: `${SHOTS}/66-pendente-${name}.png` });

      await page
        .getByRole("button", { name: expected.open, exact: true })
        .last()
        .click();
      const dialog = page.locator('[role="dialog"]').last();
      await dialog.waitFor({ state: "visible", timeout: 30_000 });
      await dialog
        .locator('input[name="password"]')
        .last()
        .waitFor({ state: "visible", timeout: 30_000 });
      expect(
        await dialog
          .getByText(expected.form, { exact: false })
          .first()
          .isVisible(),
      ).toBe(true);
      await page.waitForTimeout(900); // the dialog's fade in, settled
      await page.screenshot({ path: `${SHOTS}/66-aberto-${name}.png` });

      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      await closeComputerPanel(page, expected);
      await page
        .getByRole("button", { name: expected.decline, exact: true })
        .last()
        .click();
      await page
        .getByText(expected.declined, { exact: true })
        .last()
        .waitFor({ state: "visible", timeout: 30_000 });
      // The turn's closing line and the end of work, so the state is not caught mid-stream.
      await page
        .getByText(expected.reply, { exact: false })
        .last()
        .waitFor({ state: "visible", timeout: 30_000 })
        .catch(() => {});
      await page
        .getByText(expected.working, { exact: true })
        .last()
        .waitFor({ state: "hidden", timeout: 20_000 })
        .catch(() => {});
      await page.screenshot({ path: `${SHOTS}/66-recusado-${name}.png` });
    } finally {
      await context.close();
    }
  }, 240_000);
}
