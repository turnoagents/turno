/**
 * The path a person walks, against the fake model: a plan connected, a new agent, a command with
 * approval, and an account that survives a restart.
 *
 * WHY IT RUNS LAST. It is the only file that connects a plan and creates an agent, and the other
 * files assert empty account and usage states. The runner keeps it at the end so those states stay
 * the ones a fresh database has.
 *
 * The plan is a real `openai-codex` pool entry with a fake key, added by the same helper the app
 * uses, and the proxy's upstream points at `e2e/support/fake-model.ts` through the preload. No
 * network, no key, no quota.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "bun";
import { type Browser, chromium, type Page, request } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
import {
  addFakePlanPoolEntry,
  insertFakePlanRow,
  psqlE2e,
  seedFakePlanForEmail,
  waitForDefaultModel,
  waitForFakePlanListed,
} from "../support/fake-plan";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const FAKE = process.env.E2E_FAKE_MODEL_URL ?? "";
const WORKSPACE = process.env.E2E_COMPUTER_WORKSPACE ?? "";
const ROOT = resolve(import.meta.dir, "../..");

let browser: Browser;
let page: Page;
let agentId = "";
let channelId = "";
/** A page served by the test itself, so scenario 3 opens something local and real. */
let localSite: ReturnType<typeof Bun.serve> | undefined;
let localSiteUrl = "";
const SITE_TITLE = "Página do caminho real";

async function fakeRequests(): Promise<
  Array<{ path: string; body: Record<string, unknown> }>
> {
  const response = await fetch(`${FAKE}/requests`);
  if (!response.ok) throw new Error(`fake model /requests: ${response.status}`);
  return ((await response.json()) as { requests: [] }).requests;
}

async function resetFake(): Promise<void> {
  const response = await fetch(`${FAKE}/reset`, { method: "POST" });
  if (!response.ok) throw new Error(`fake model /reset: ${response.status}`);
}

/**
 * Pin the fake plan account as the agent's own model.
 *
 * Scenario 1 proves the real default (#198). The later scenarios need the model to answer so that
 * what they measure is the tool path (#199) and the scheduler, not #198 again. This is the same
 * PATCH the Bot's model panel sends: provider, model and account id, never a key.
 */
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
        // The catalogue groups the ChatGPT plan under its vendor, "openai"; the account row keeps
        // the pool provider ("openai-codex") the proxy routes on. No effort: the fake account
        // lists no thinking levels, and the e2e measures the tool path, not the reasoning budget.
        provider: "openai",
        model: "gpt-6-luna",
        accountId: account.id,
      },
    },
  });
  if (!saved.ok())
    throw new Error(
      `the fake plan was not chosen for the agent: ${saved.status()} ${await saved.text()}`,
    );
}

async function send(prompt: string): Promise<void> {
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000,
  });
  await page.waitForTimeout(2200);
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 10_000 });
  await box.fill(prompt, { timeout: 10_000 });
  await page.keyboard.press("Enter");
}

/** The card's own word for a tool that never reached the computer, in the app's locale. */
function failedTool(): Promise<boolean> {
  return page
    .getByText("Não executou", { exact: true })
    .first()
    .isVisible()
    .catch(() => false);
}

async function waitForServer(url: string): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { redirect: "manual" });
      if (response.status < 500) return;
    } catch {
      // not up yet
    }
    await Bun.sleep(500);
  }
  throw new Error(`the second server did not answer ${url} within 45s`);
}

beforeAll(async () => {
  /*
   * Served on loopback, the one local address the computer's egress filter always allows. The API
   * refuses loopback as "the deployment's own network" unless the run opts in, and `run.ts` does
   * that for this isolated suite only. The machine's mDNS name cannot be used: on macOS it resolves
   * to a link-local address, which the egress filter refuses even with the opt-in.
   */
  localSite = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${SITE_TITLE}</title></head><body><h1>${SITE_TITLE}</h1><p>Servida pelo próprio e2e.</p></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });
  localSiteUrl = `http://127.0.0.1:${localSite.port}/`;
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
    localStorage.setItem("openbot-theme", "light");
  });
  page = await context.newPage();
  page.on("pageerror", (error) =>
    console.log("pageerror:", error.message.slice(0, 500)),
  );
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("console-error:", message.text().slice(0, 500));
  });
  // Seed person and company plans before sign-in so `/` never caches an empty catalogue (#700).
  const { accountId } = seedFakePlanForEmail(ADMIN_EMAIL, {
    includeCompany: true,
  });
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await waitForFakePlanListed(page, BASE, accountId);
  /*
   * THE COMPANY DEFAULT LEADS WITH THE MODEL THE FAKE SERVES (#700). The installation default is
   * GPT-6 Astra (#316), and the fake refuses that one on purpose to prove #381 — so a Bot that
   * inherits it would fail scenario 1 for a reason that is not #198. Saving the account's Luna as
   * the deployment default keeps scenario 1 about "a new Bot uses the connected plan, nobody picks
   * a model", not about which flagship the real plan would lead with.
   */
  const deployment = await page.request.put(
    `${BASE}/api/admin/model-settings`,
    { data: { provider: "openai-chatgpt", model: "gpt-6-luna" } },
  );
  if (!deployment.ok())
    throw new Error(
      `the deployment default was not saved: ${deployment.status()} ${await deployment.text()}`,
    );
  // The actor catalogue caches for 30 s; wait for the reload before the Bot inherits it.
  await waitForDefaultModel(page, BASE, "gpt-6-luna");

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "QA-caminho-real",
      title: "Agente do caminho real",
      roleDescription:
        "Agente de teste do caminho real. Responda em português e use as ferramentas quando pedido.",
      visibility: "private",
    },
  });
  if (!created.ok())
    throw new Error(
      `the agent was not created: ${created.status()} ${await created.text()}`,
    );
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  channelId = await newChannel(agentId);
}, 240_000);

async function newChannel(id: string): Promise<string> {
  const created = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [id] },
  });
  if (!created.ok())
    throw new Error(
      `the conversation was not created: ${created.status()} ${await created.text()}`,
    );
  return ((await created.json()) as { channel: { id: string } }).channel.id;
}

/**
 * A capture of the default-model screen, at one size and theme, in its own context.
 *
 * Opt-in: `E2E_SCREENSHOT_DIR` names the folder. A separate context keeps the suite's page at its
 * desktop size and light theme, and the saved default is on the server, so a fresh page shows it.
 */
async function captureDefaultModel(
  name: string,
  viewport: { width: number; height: number },
  theme: "light" | "dark",
): Promise<void> {
  const directory = process.env.E2E_SCREENSHOT_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const shotContext = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport,
  });
  await shotContext.addInitScript((value) => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", value);
  }, theme);
  const shot = await shotContext.newPage();
  await shot.goto(`${BASE}/admin/providers`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000,
  });
  await shot
    .getByRole("combobox", { name: "Modelo padrão" })
    .waitFor({ state: "visible", timeout: 30_000 });
  await shot.screenshot({ path: join(directory, `${name}.png`) });
  await shotContext.close();
}

/** The browser binary in the Playwright cache, whatever revision this machine has. */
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

afterAll(async () => {
  localSite?.stop(true);
  await browser?.close();
});

test("1. um agente novo responde com o plano falso, sem escolher modelo", async () => {
  await resetFake();
  await send("diga oi");
  /*
   * THE FIRST RUN OF A FRESH BOT PAYS THE WHOLE SETUP: the account proxy starts, the Hermes
   * profile is provisioned and the model is resolved. Twelve seconds was enough on an idle
   * machine and not on this one, so the request is polled for instead of guessed at (#700).
   */
  let requests = await fakeRequests();
  const deadline = Date.now() + 40_000;
  while (requests.length === 0 && Date.now() < deadline) {
    await Bun.sleep(1_000);
    requests = await fakeRequests();
  }
  expect(
    requests.length,
    "o plano não foi usado pelo agente novo — é a #198",
  ).toBeGreaterThan(0);
  await page
    .getByText(/modelo falso do e2e/i)
    .first()
    .waitFor({ state: "visible", timeout: 30_000 });
}, 180_000);

test("1b. um PDF e uma planilha chegam ao modelo e aparecem no balão e nos Arquivos", async () => {
  await resetFake();
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000,
  });
  await page.waitForTimeout(2200);
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 10_000 });
  await box.fill("diga oi", { timeout: 10_000 });

  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles([
      join(ROOT, "e2e/fixtures/233/contrato.pdf"),
      join(ROOT, "e2e/fixtures/233/planilha.xlsx"),
    ]);
  // The two uploads have to finish and become chips before Enter sends the turn.
  await page.getByText("contrato.pdf").first().waitFor({
    state: "visible",
    timeout: 20_000,
  });
  await page.getByText("planilha.xlsx").first().waitFor({
    state: "visible",
    timeout: 20_000,
  });
  await page.waitForTimeout(1500);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(12_000);

  // The sent row names both files under the person's own message.
  await page.getByText("contrato.pdf").first().waitFor({
    state: "visible",
    timeout: 20_000,
  });
  await page.getByText("planilha.xlsx").first().waitFor({
    state: "visible",
    timeout: 20_000,
  });

  /*
   * BOTH ATTACHMENTS REACH THE MODEL AS THE TEXT THEIR EXTRACTOR READ (#592, #593). This test used
   * to require the PDF as an `input_file` part; the product then stopped sending a PDF as a file
   * part, because a provider that takes the file still needs the text to answer from it. What
   * matters is that neither attachment is dropped: the PDF's own words and the spreadsheet's cells
   * are both in the recorded body.
   */
  const sent = JSON.stringify(await fakeRequests());
  expect(sent).toContain("Contrato de teste 233");
  expect(sent).toContain("Alfa Ltda");
  expect(sent).not.toContain("input_file");

  // The Files tab lists what the person attached, with the type the server stored.
  await page.goto(`${BASE}/channel/${channelId}?panel=files`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000,
  });
  const list = page.getByTestId("conversation-file-list");
  await list.waitFor({ timeout: 20_000 });
  await list.getByText("contrato.pdf").first().waitFor({ timeout: 20_000 });
  await list.getByText("planilha.xlsx").first().waitFor({ timeout: 20_000 });
  await list.getByText("PDF").first().waitFor({ timeout: 20_000 });
  await list.getByText("Excel").first().waitFor({ timeout: 20_000 });

  const directory = process.env.E2E_SCREENSHOT_DIR;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    const sizes = [
      ["1440", { width: 1440, height: 900 }],
      ["390", { width: 390, height: 844 }],
    ] as const;
    for (const [label, viewport] of sizes) {
      for (const theme of ["light", "dark"] as const) {
        const context = await browser.newContext({
          storageState: await page.context().storageState(),
          viewport,
        });
        await context.addInitScript((value) => {
          localStorage.setItem("openbot.locale", "pt-BR");
          localStorage.setItem("openbot-theme", value);
        }, theme);
        const shot = await context.newPage();
        await shot.goto(`${BASE}/channel/${channelId}`, {
          waitUntil: "domcontentloaded",
          timeout: 20_000,
        });
        await shot.getByText("contrato.pdf").first().waitFor({
          state: "visible",
          timeout: 20_000,
        });
        await shot.screenshot({
          path: join(directory, `233-balao-${label}-${theme}.png`),
        });
        await shot.goto(`${BASE}/channel/${channelId}?panel=files`, {
          waitUntil: "domcontentloaded",
          timeout: 20_000,
        });
        await shot.getByTestId("conversation-file-list").waitFor({
          timeout: 20_000,
        });
        await shot.getByText("contrato.pdf").first().waitFor({
          state: "visible",
          timeout: 20_000,
        });
        await shot.screenshot({
          path: join(directory, `233-arquivos-${label}-${theme}.png`),
        });
        // The preview panel, for the duplicate-name and row-count checks (#205).
        await shot.goto(`${BASE}/channel/${channelId}?panel=files`, {
          waitUntil: "domcontentloaded",
          timeout: 20_000,
        });
        const previewRows = shot.getByTestId("conversation-file-list");
        await previewRows.waitFor({ timeout: 20_000 });
        await previewRows.getByText("planilha.xlsx").first().click();
        await shot
          .getByText("Alfa Ltda")
          .first()
          .waitFor({ state: "visible", timeout: 20_000 });
        // The header is not a data row: two data rows must read "2 linhas", not "2 de 3".
        await shot
          .getByText("2 linhas")
          .first()
          .waitFor({ state: "visible", timeout: 20_000 });
        await shot.screenshot({
          path: join(directory, `233-previa-xlsx-${label}-${theme}.png`),
        });
        await context.close();
      }
    }
  }
}, 240_000);

test("2. o comando pede aprovação e chega ao computador", async () => {
  await resetFake();
  // Scenario 1 already proved the default; here the model is chosen on purpose, so a command
  // failure is #199 and not #198.
  await chooseFakePlanModel();
  // The default the product promises: a command on the computer is a person's decision. Setting
  // it here keeps the scenario about the approval path, not about a deployment default.
  const preferences = await page.request.patch(
    `${BASE}/api/approvals/preferences`,
    { data: { enabled: true, hostCommands: "ask" } },
  );
  expect(
    preferences.ok(),
    `the approval preferences were not saved: ${preferences.status()} ${await preferences.text()}`,
  ).toBe(true);
  channelId = await newChannel(agentId);
  await send("rode pwd");
  const approval = page
    .locator('section[aria-label="Aguardando sua aprovação"]')
    .first();
  let visible = false;
  const approvalDeadline = Date.now() + 40_000;
  while (Date.now() < approvalDeadline) {
    visible = await approval.isVisible().catch(() => false);
    if (visible || (await failedTool())) break;
    await Bun.sleep(500);
  }
  if (!visible) {
    await page.screenshot({
      path: join(ROOT, ".e2e-tmp", "approval-missing.png"),
      fullPage: true,
    });
  }
  expect(
    visible,
    (await failedTool())
      ? "o comando falhou antes do cartão de aprovação: não chegou ao computador — é a #199"
      : "o pedido de aprovação não apareceu: o comando não saiu do servidor — é a #199",
  ).toBe(true);
  await approval.getByRole("button", { name: /Permitir uma vez/ }).click();
  // The tool result goes back to the model, which answers with the command's output.
  let text = "";
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    text = JSON.stringify(await fakeRequests());
    if (text.includes("function_call_output")) break;
    await Bun.sleep(1_000);
  }
  expect(
    text,
    "o resultado do comando não voltou ao modelo: o computador não recebeu o pwd — é a #199",
  ).toContain("function_call_output");
  expect(text, "o pwd não trouxe a pasta de trabalho").toContain(WORKSPACE);
}, 180_000);

test("5. recriar o servidor mantém a conta conectada", async () => {
  const port = Number(process.env.E2E_SECOND_SERVER_PORT ?? "3939");
  const second = spawn({
    cmd: [
      "bun",
      "--preload",
      "../e2e/support/fake-upstreams.ts",
      "src/index.ts",
    ],
    cwd: join(ROOT, "server"),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      SERVER_PORT: String(port),
      BETTER_AUTH_URL: `http://127.0.0.1:${port}`,
      OPENBOT_PUBLIC_URL: `http://127.0.0.1:${port}`,
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    await waitForServer(`http://127.0.0.1:${port}/health`);
    const api = await request.newContext({
      baseURL: `http://127.0.0.1:${port}`,
    });
    try {
      const login = await api.post("/api/auth/sign-in/email", {
        data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(login.ok(), "the second server refused the admin login").toBe(
        true,
      );
      const accounts = (await (
        await api.get("/api/me/model-accounts")
      ).json()) as { accounts?: Array<{ label?: string }> };
      expect(
        accounts.accounts?.some((account) => account.label === "Conta 1"),
        "a conta sumiu quando o servidor foi recriado — é a #197",
      ).toBe(true);
    } finally {
      await api.dispose();
    }
  } finally {
    second.kill();
    await second.exited;
  }
}, 120_000);

test("3. o navegador abre uma página local e o título volta", async () => {
  await resetFake();
  // Chosen on purpose, so a browser failure is #199 and not #198.
  await chooseFakePlanModel();
  channelId = await newChannel(agentId);
  await send(`abra a página ${localSiteUrl}`);
  const approval = page
    .locator('section[aria-label="Aguardando sua aprovação"]')
    .first();
  let text = "";
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (await approval.isVisible().catch(() => false))
      await approval.getByRole("button", { name: /Permitir uma vez/ }).click();
    text = JSON.stringify(await fakeRequests());
    if (text.includes(SITE_TITLE) || (await failedTool())) break;
    await Bun.sleep(1_000);
  }
  expect(
    text,
    "o navegador não abriu a página local: o pedido não saiu do servidor — é a #199",
  ).toContain(SITE_TITLE);
  // The panel that reported "Waiting for the Bot's screen…" must show a frame of that page.
  await page
    .getByAltText(/O que o agente está vendo|O que estava aberto nesta vez/)
    .first()
    .waitFor({ state: "visible", timeout: 30_000 });
}, 180_000);

test("7. o modelo padrão da empresa troca pela tela", async () => {
  await page.goto(`${BASE}/admin/providers`, {
    waitUntil: "domcontentloaded",
    timeout: 20_000,
  });
  const trigger = page.getByRole("combobox", { name: "Modelo padrão" });
  await trigger.waitFor({ state: "visible", timeout: 30_000 });
  const before = (await trigger.textContent()) ?? "";
  const wanted = /Luna/.test(before) ? "GPT-6 Astra" : "GPT-6 Luna";
  await trigger.click();
  const list = page.getByRole("listbox");
  await list.waitFor({ state: "visible", timeout: 10_000 });
  const option = list.getByRole("option", { name: new RegExp(wanted) }).first();
  await option.waitFor({ state: "visible", timeout: 10_000 });
  await option.click();
  await page.waitForTimeout(4_000);
  await page.reload({ waitUntil: "domcontentloaded" });
  const after = page.getByRole("combobox", { name: "Modelo padrão" });
  await after.waitFor({ state: "visible", timeout: 30_000 });
  const text = (await after.textContent()) ?? "";
  console.log("DEFAULT_BEFORE", before);
  console.log("DEFAULT_AFTER", text, "WANTED", wanted);
  expect(text).toContain(wanted);
  await captureDefaultModel("213-1440-light", e2eConfig.desktop, "light");
  await captureDefaultModel("213-1440-dark", e2eConfig.desktop, "dark");
  await captureDefaultModel(
    "213-390-light",
    { width: 390, height: 844 },
    "light",
  );
  await captureDefaultModel(
    "213-390-dark",
    { width: 390, height: 844 },
    "dark",
  );
}, 180_000);

test("4. uma rotina com horário próximo dispara sozinha", async () => {
  await resetFake();
  await chooseFakePlanModel();
  const routineChannel = await newChannel(agentId);
  const created = await page.request.post(`${BASE}/api/routines`, {
    data: {
      agentId,
      channelId: routineChannel,
      title: "Rotina do caminho real",
      instruction: "diga oi",
      cron: "*/15 * * * *",
      timezone: "UTC",
    },
  });
  expect(
    created.ok(),
    `a rotina não foi criada: ${created.status()} ${await created.text()}`,
  ).toBe(true);
  const routineId = ((await created.json()) as { routine: { id: string } })
    .routine.id;
  // The floor is one firing every 15 minutes, so the test brings the stored moment due instead
  // of waiting for a quarter-hour boundary. The sweep below is the real one, through the worker.
  psqlE2e(
    `update routines set next_run_at = now() - interval '1 second' where id = '${routineId}'`,
  );
  let status = "not-run";
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const runs = (await (
      await page.request.get(`${BASE}/api/routines/${routineId}/runs`)
    ).json()) as { runs?: Array<{ status?: string }> };
    status = runs.runs?.[0]?.status ?? "not-run";
    if (status !== "running" && status !== "not-run") break;
    await Bun.sleep(2_000);
  }
  expect(
    status,
    "a rotina não disparou sozinha: o worker não pegou o horário vencido",
  ).toBe("succeeded");
  expect(
    (await fakeRequests()).length,
    "a rotina rodou sem chamar o modelo",
  ).toBeGreaterThan(0);
}, 180_000);

test("6. a barra de uso mostra uma conta só para a mesma conta nos dois escopos", async () => {
  // The same real account (same e-mail) in both scopes is the state #201 is about. The company
  // entry is real too, in the company home, so the screen is not reading a hand-written row.
  const identifier = "qa-plan@turno.local";
  const companyEntry = addFakePlanPoolEntry("company", "Conta 1");
  insertFakePlanRow({
    ownerType: "company",
    poolEntryId: companyEntry,
    label: "Conta 1",
    accountIdentifier: identifier,
  });
  psqlE2e(
    `update model_accounts set account_identifier = '${identifier}' where owner_type = 'person' and provider = 'openai-codex'`,
  );

  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  // "Conta 1" is a generated label, so the ring is named by the identifier the account carries.
  // The ring's label is "<name> · <identifier>: <usage>", so the identifier is a contains, not a prefix.
  const rings = page.locator(`[aria-label*="${identifier}"]`);
  await rings.first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(2_500);
  expect(
    await rings.count(),
    "a mesma conta aparece como dois indicadores de uso — é a #201",
  ).toBe(1);
}, 120_000);
