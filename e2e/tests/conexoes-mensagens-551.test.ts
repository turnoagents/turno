import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { SQL } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { textHash } from "../../server/src/delivery/guards";
import { e2eConfig } from "../playwright.config";
import { acceptInvite, createInvite, signIn } from "../support/auth";

/**
 * Conexões › Mensagens (#551), in the mounted app.
 *
 * The personal numbers and the company's client channels used to be two Settings screens. They are
 * one tab now. The test opens both old addresses and proves they land on the tab, with the company
 * scope when the old address carried it; a member sees only their own numbers, and the server still
 * refuses the company routes to them.
 */
const BASE = e2eConfig.baseURL;
const RUN = Date.now().toString(36);
const MEMBER_EMAIL = `vertice.messages.${RUN}@turno.local`;
const MEMBER_NAME = "Vértice Mensagens";
const sql = new SQL(process.env.DATABASE_URL ?? "");

let browser: Browser;
let adminContext: BrowserContext;
let adminPage: Page;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let memberContext: BrowserContext;
let memberPage: Page;
let adminId = "";
let agentId = "";
let channelId = "";
let personalAccount = "";
let cloudAccount = "";
let unofficialAccount = "";
let contactId = "";
let refusedContactId = "";
let outboxId = "";
const prefix = `e2e-messages-${RUN}`;

async function firstRow<T>(query: SQL): Promise<T | undefined> {
  const rows = (await query) as T[];
  return rows[0];
}

async function fixture() {
  const admin = await firstRow<{ id: string }>(
    sql`select id from users where email = ${e2eConfig.adminEmail}`,
  );
  if (!admin) throw new Error("The e2e admin is missing.");
  adminId = admin.id;

  const agent = await firstRow<{ id: string }>(
    sql`select id from agents order by created_at limit 1`,
  );
  if (!agent) throw new Error("The e2e package has no agent.");
  agentId = agent.id;

  let channel = await firstRow<{ id: string }>(
    sql`select id from channels order by created_at limit 1`,
  );
  if (!channel) {
    channel = { id: `${prefix}-channel` };
    await sql`
      insert into channels (id, name, description)
      values (${channel.id}, ${"Atendimento"}, ${"Clientes"})
    `;
  }
  channelId = channel.id;

  personalAccount = `${prefix}-personal`;
  await sql`
    insert into delivery_accounts
      (id, owner_user_id, owner_type, agent_id, transport, mode, external_id, label, status)
    values
      (${personalAccount}, ${adminId}, 'person', ${agentId}, 'whatsapp', 'personal',
       ${`${prefix}-personal-external`}, ${"+55 11 91234-5678"}, 'connected')
  `;
  await sql`
    insert into delivery_bindings
      (id, owner_user_id, channel_id, agent_id, thread_id, transport, identity, realm, address,
       account_id, audience, enabled)
    values
      (${`${prefix}-binding`}, ${adminId}, ${channelId}, ${agentId}, ${`${prefix}-thread`},
       'whatsapp', ${`${prefix}-identity`}, ${`${prefix}-realm`}, ${"+5511912345678"},
       ${personalAccount}, 'owner', true)
  `;

  cloudAccount = `${prefix}-cloud`;
  await sql`
    insert into delivery_accounts
      (id, owner_user_id, owner_type, agent_id, transport, mode, external_id, label, status, config)
    values
      (${cloudAccount}, ${adminId}, 'company', ${agentId}, 'whatsapp_cloud', 'company',
       ${`${prefix}-cloud-external`}, ${"+55 11 4000-1234"}, 'connected',
       ${JSON.stringify({ displayPhoneNumber: "+55 11 4000-1234" })}::jsonb)
  `;
  unofficialAccount = `${prefix}-unofficial`;
  await sql`
    insert into delivery_accounts
      (id, owner_user_id, owner_type, agent_id, transport, mode, external_id, label, status, config)
    values
      (${unofficialAccount}, ${adminId}, 'company', ${agentId}, 'whatsapp', 'company',
       ${`${prefix}-unofficial-external`}, ${"+55 11 99999-0000"}, 'connected',
       ${JSON.stringify({
         riskAcceptedAt: new Date().toISOString(),
         riskAcceptedBy: adminId,
       })}::jsonb)
  `;

  contactId = `${prefix}-contact`;
  await sql`
    insert into delivery_contacts
      (id, account_id, owner_user_id, address, display_name, first_inbound_at, last_inbound_at,
       verified_at, opt_in_source)
    values
      (${contactId}, ${cloudAccount}, ${adminId}, ${"+551140001234"}, ${"Marina Costa"},
       now() - interval '6 hours', now() - interval '6 hours', now(), 'inbound')
  `;

  refusedContactId = `${prefix}-refused-contact`;
  await sql`
    insert into delivery_contacts
      (id, account_id, owner_user_id, address, display_name, first_inbound_at, last_inbound_at,
       verified_at, opt_in_source)
    values
      (${refusedContactId}, ${cloudAccount}, ${adminId}, ${"+551140005678"}, ${"Paulo Reis"},
       now() - interval '2 days', now() - interval '2 days', now(), 'inbound')
  `;

  outboxId = `${prefix}-outbox`;
  const text = "Seu pedido saiu para entrega.";
  await sql`
    insert into delivery_outbox
      (id, owner_user_id, channel_id, agent_id, thread_id, dedupe_key, account_id, contact_id,
       transport, text, kind, state, text_hash, error_code, guard_checked_at)
    values
      (${outboxId}, ${adminId}, ${channelId}, ${agentId}, ${`${prefix}-thread`},
       ${`${prefix}-dedupe`}, ${cloudAccount}, ${refusedContactId}, 'whatsapp_cloud', ${text},
       'reply', 'blocked', ${textHash(text)}, 'delivery_window_closed', now())
  `;
}

async function newPage(
  state?: Awaited<ReturnType<BrowserContext["storageState"]>>,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: e2eConfig.desktop,
    colorScheme: "light",
    locale: "pt-BR",
    ...(state ? { storageState: state } : {}),
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.setDefaultNavigationTimeout(120_000);
  return { context, page };
}

beforeAll(async () => {
  browser = await chromium.launch();
  const opened = await newPage();
  adminContext = opened.context;
  adminPage = opened.page;
  await signIn(adminPage, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await adminContext.storageState();
  await fixture();
}, 120_000);

afterAll(async () => {
  for (const id of [outboxId, contactId, refusedContactId]) {
    if (id)
      await sql`delete from delivery_outbox where id = ${id}`.catch(() => {});
    if (id)
      await sql`delete from delivery_contacts where id = ${id}`.catch(() => {});
  }
  for (const id of [personalAccount, cloudAccount, unofficialAccount]) {
    if (id)
      await sql`delete from delivery_bindings where account_id = ${id}`.catch(
        () => {},
      );
    if (id)
      await sql`delete from delivery_accounts where id = ${id}`.catch(() => {});
  }
  await memberContext?.close().catch(() => {});
  await adminContext?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await sql.close().catch(() => {});
}, 120_000);

test("Settings › Personal WhatsApp opens the Messages tab", async () => {
  await adminPage.goto(`${BASE}/settings/whatsapp`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.waitForURL(
    (url) =>
      url.pathname === "/connections" &&
      url.searchParams.get("tab") === "messages",
    { timeout: 30_000 },
  );
  expect(
    await adminPage
      .getByRole("tab", { name: "Mensagens" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  await adminPage.getByText("WhatsApp e Telegram").first().waitFor();
  await adminPage.getByText("+55 11 91234-5678").first().waitFor({
    timeout: 30_000,
  });
  expect(
    await adminPage.getByText("+55 11 91234-5678").count(),
  ).toBeGreaterThan(0);
  expect(await adminPage.getByText("Quem responde").count()).toBe(1);

  await adminPage.getByRole("tab", { name: "Apps" }).click();
  await adminPage.waitForURL(
    (url) =>
      url.pathname === "/connections" && url.searchParams.get("tab") === null,
    { timeout: 30_000 },
  );
  await adminPage.getByRole("tab", { name: "Mensagens" }).click();
  await adminPage.waitForURL(
    (url) =>
      url.pathname === "/connections" &&
      url.searchParams.get("tab") === "messages",
    { timeout: 30_000 },
  );
}, 60_000);

test("Admin › Client channels opens Empresa in the same tab", async () => {
  await adminPage.goto(`${BASE}/admin/client-channels`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.waitForURL(
    (url) =>
      url.pathname === "/connections" &&
      url.searchParams.get("tab") === "messages" &&
      url.searchParams.get("scope") === "company",
    { timeout: 30_000 },
  );
  expect(
    await adminPage
      .getByRole("button", { name: "Empresa" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  await adminPage.getByText("Contas da empresa").waitFor();
  await adminPage.getByText("+55 11 4000-1234").first().waitFor({
    timeout: 30_000,
  });
  expect(await adminPage.getByText("+55 11 4000-1234").count()).toBeGreaterThan(
    0,
  );
  await adminPage.getByText("Marina Costa").waitFor();
  await adminPage.getByText("Mensagens que o agente não enviou").waitFor();

  await adminPage.getByRole("button", { name: "Você" }).click();
  await adminPage.waitForURL(
    (url) =>
      url.pathname === "/connections" &&
      url.searchParams.get("tab") === "messages" &&
      url.searchParams.get("scope") === null,
    { timeout: 30_000 },
  );
  await adminPage.getByText("Quem responde").waitFor();
}, 60_000);

test("a member sees only their own numbers, and the server refuses the company routes", async () => {
  const link = await createInvite(adminPage, MEMBER_EMAIL);
  const opened = await newPage();
  memberContext = opened.context;
  memberPage = opened.page;
  await acceptInvite(memberPage, link, MEMBER_NAME, e2eConfig.inviteePassword);
  await signIn(memberPage, MEMBER_EMAIL, e2eConfig.inviteePassword);
  await memberContext.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  await memberPage.goto(`${BASE}/connections?tab=messages&scope=company`, {
    waitUntil: "domcontentloaded",
  });
  await memberPage.getByText("WhatsApp e Telegram").first().waitFor({
    timeout: 30_000,
  });
  expect(await memberPage.getByText("WhatsApp e Telegram").count()).toBe(1);
  expect(
    await memberPage.getByRole("button", { name: "Empresa" }).count(),
  ).toBe(0);
  const status = await memberPage.evaluate(async () => {
    const response = await fetch("/api/delivery/admin/accounts");
    return response.status;
  });
  expect(status).toBe(403);
}, 90_000);

/**
 * The mounted app with data, for the delivery's side-by-side board. Guarded: the normal e2e run
 * proves behaviour and keeps no files; `E2E_CAPTURE_551=<folder>` writes the board.
 */
test("captures the tab with data in both languages, themes and widths", async () => {
  const dir = process.env.E2E_CAPTURE_551?.trim();
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const grid = [
    {
      width: 1440,
      height: 900,
      theme: "claro",
      scheme: "light",
      lang: "pt-BR",
      tag: "pt",
    },
    {
      width: 1440,
      height: 900,
      theme: "escuro",
      scheme: "dark",
      lang: "pt-BR",
      tag: "pt",
    },
    {
      width: 1440,
      height: 900,
      theme: "claro",
      scheme: "light",
      lang: "en",
      tag: "en",
    },
    {
      width: 1440,
      height: 900,
      theme: "escuro",
      scheme: "dark",
      lang: "en",
      tag: "en",
    },
    {
      width: 390,
      height: 844,
      theme: "claro",
      scheme: "light",
      lang: "pt-BR",
      tag: "pt",
    },
    {
      width: 390,
      height: 844,
      theme: "escuro",
      scheme: "dark",
      lang: "pt-BR",
      tag: "pt",
    },
    {
      width: 390,
      height: 844,
      theme: "claro",
      scheme: "light",
      lang: "en",
      tag: "en",
    },
    {
      width: 390,
      height: 844,
      theme: "escuro",
      scheme: "dark",
      lang: "en",
      tag: "en",
    },
  ] as const;
  for (const item of grid) {
    const context = await browser.newContext({
      viewport: { width: item.width, height: item.height },
      colorScheme: item.scheme,
      locale: item.lang,
      storageState: adminState,
    });
    await context.addInitScript(
      ({ lang, theme }) => {
        localStorage.setItem("openbot.locale", lang);
        localStorage.setItem("openbot-theme", theme);
      },
      { lang: item.lang, theme: item.theme === "claro" ? "light" : "dark" },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    const suffix = `${item.width}--${item.theme}--${item.tag}`;
    await page.goto(`${BASE}/connections?tab=messages`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByText(/WhatsApp (e|and) Telegram/)
      .first()
      .waitFor();
    await page.screenshot({
      path: join(dir, `conexoes-mensagens--${suffix}.png`),
      fullPage: true,
    });

    const telegram = page
      .getByRole("button", { name: /^(Conectar|Connect)$/ })
      .last();
    if (await telegram.isEnabled().catch(() => false)) {
      await telegram.click();
      const telegramSheet = page.getByRole("dialog");
      await telegramSheet.waitFor();
      await telegramSheet.getByText("Telegram", { exact: true }).waitFor();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: join(dir, `conexoes-mensagens--conectar-telegram--${suffix}.png`),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
    }

    await page.goto(`${BASE}/connections?tab=messages&scope=company`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByText(/Contas da empresa|Company accounts/).waitFor();
    await page.screenshot({
      path: join(dir, `conexoes-mensagens--empresa--${suffix}.png`),
      fullPage: true,
    });

    const migrate = page
      .getByRole("button", {
        name: /Migrar para a API oficial|Migrate to the official API/,
      })
      .first();
    await migrate.click();
    const official = page.getByRole("dialog");
    await official.waitFor();
    await official
      .getByText(
        /WhatsApp oficial \(Cloud API\)|Official WhatsApp \(Cloud API\)/,
      )
      .first()
      .waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({
      path: join(
        dir,
        `conexoes-mensagens--empresa--whatsapp-oficial--${suffix}.png`,
      ),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");

    await context.close();
  }
}, 300_000);
