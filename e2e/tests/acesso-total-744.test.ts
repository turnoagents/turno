/**
 * #744 — the Full Access card in the conversation, end to end: the agent's request reaches the open
 * conversation live, "Allow in this conversation" turns it on with "End now", "End now" goes back,
 * and "Not now" closes the card. Screenshots in 1440 and 390, light and dark, pt-BR and en.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "bun";
import { type Browser, chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const SHOTS = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-12-08/744-atlas/capturas",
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
    { mode: 0o600 },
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
let channelId = "";
let threadId = "";
let storage: Awaited<
  ReturnType<Awaited<ReturnType<Browser["newContext"]>>["storageState"]>
>;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: e2eConfig.desktop });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  storage = await context.storageState();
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
      name: "Vega",
      title: "Comercial",
      roleDescription: "Agente de teste do Acesso total.",
      visibility: "private",
    },
  });
  if (!created.ok()) throw new Error(await created.text());
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok()) throw new Error(await channel.text());
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
  threadId = `thread-744-${Date.now()}`;
  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${channelId}', '${threadId}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;
     insert into local_thread (id, user_id, agent_id, name, archived)
     values ('${threadId}', '${userId}', '${agentId}', 'Proposta da Clínica', false)
     on conflict (id) do nothing;`,
  );
  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

async function open(
  viewport: { width: number; height: number },
  theme: "light" | "dark",
  locale: "pt-BR" | "en",
): Promise<Page> {
  const context = await browser.newContext({
    viewport,
    storageState: storage,
  });
  await context.addInitScript(
    ([t, l]) => {
      localStorage.setItem("openbot-theme", t);
      localStorage.setItem("openbot.locale", l);
    },
    [theme, locale] as const,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${BASE}/channel/${channelId}`);
  await page
    .locator("[data-slot='composer-drawer'], form, [role='textbox'], textarea")
    .first()
    .waitFor({ state: "attached" })
    .catch(async (error) => {
      await page.screenshot({ path: `${SHOTS}/erro-abrir.png` });
      throw error;
    });
  return page;
}

async function ask(page: Page) {
  const response = await page.request.post(
    `${BASE}/api/approvals/full-access/request`,
    {
      data: {
        threadId,
        channelId,
        botId: agentId,
        reason: "para instalar o pacote de relatórios no seu computador",
        blockedAction: "instalar um programa",
      },
    },
  );
  const body = await response.text();
  if (!response.ok()) throw new Error(body);
  return JSON.parse(body) as { request: { status: string } };
}

const VARIANTS = [
  ["390-escuro-pt", e2eConfig.mobile, "dark", "pt-BR"],
  ["1440-escuro-en", e2eConfig.desktop, "dark", "en"],
  ["390-claro-en", e2eConfig.mobile, "light", "en"],
  ["1440-escuro-pt", e2eConfig.desktop, "dark", "pt-BR"],
] as const;

test("the request appears live, is allowed, ended and declined", async () => {
  const page = await open(e2eConfig.desktop, "light", "pt-BR");
  const asked = await ask(page);
  const card = page.locator("[data-slot='full-access-card']");
  await card.waitFor();
  await page.screenshot({ path: `${SHOTS}/1-pedido-1440-claro-pt.png` });
  if (asked.request.status === "blocked_by_admin") {
    expect(await card.textContent()).toContain("pode liberar");
    return;
  }
  expect(await card.textContent()).toContain(
    "Vega pede Acesso total nesta conversa",
  );
  // The same pending request, read when the conversation opens, in the other looks.
  for (const [name, viewport, theme, locale] of VARIANTS) {
    const other = await open(viewport, theme, locale);
    await other.locator("[data-slot='full-access-card']").waitFor();
    await other.screenshot({ path: `${SHOTS}/1-pedido-${name}.png` });
    await other.context().close();
  }
  await page.getByRole("button", { name: "Liberar nesta conversa" }).click();
  const on = page.locator("[data-slot='full-access-on']");
  await on.waitFor();
  expect(await card.count()).toBe(0);
  await page.screenshot({ path: `${SHOTS}/3-liberado-1440-claro-pt.png` });
  for (const [name, viewport, theme, locale] of VARIANTS) {
    const other = await open(viewport, theme, locale);
    await other.locator("[data-slot='full-access-on']").waitFor();
    await other.screenshot({ path: `${SHOTS}/3-liberado-${name}.png` });
    await other.context().close();
  }
  await page.getByRole("button", { name: "Encerrar agora" }).click();
  await on.waitFor({ state: "detached" });
  await ask(page);
  await card.waitFor();
  await page.getByRole("button", { name: "Agora não" }).click();
  await card.waitFor({ state: "detached" });
  await page.screenshot({ path: `${SHOTS}/4-recusado-1440-claro-pt.png` });
  await page.context().close();
}, 600_000);
