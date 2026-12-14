import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { textHash } from "../../server/src/delivery/guards";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * The S1 delivery guards, end to end through the server that runs on main.
 *
 * No real number, token or provider is used. The account, contact and binding rows are fixtures in
 * the test database, and the server's own delivery worker sweeps the queued outbox; every case here
 * is refused BEFORE a provider is resolved, so the fake provider seam is the absence of a call.
 * The company risk acknowledgement is the one public HTTP route in the set: it answers 422 before
 * the WhatsApp bridge is touched.
 */
const BASE = e2eConfig.baseURL;
const RUN = Date.now().toString(36);
const sql = new SQL(process.env.DATABASE_URL ?? "");

// biome-ignore lint/suspicious/noExplicitAny: the body is JSON from the API under test, read field by field.
type Json = { status: number; body: any };

let browser: Browser;
let context: BrowserContext;
let adminPage: Page;
let adminId = "";
let agentId = "";
let channelId = "";
let threadId = "";
let sequence = 0;

async function api(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Json> {
  return page.evaluate(
    async ({ base, path, init }) => {
      const response = await fetch(`${base}${path}`, {
        method: init.method ?? "GET",
        headers:
          init.body === undefined ? {} : { "content-type": "application/json" },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: response.status, body };
    },
    { base: BASE, path, init },
  );
}

async function waitForGuard(outboxId: string, code: string): Promise<void> {
  const deadline = Date.now() + 25_000;
  let last: { state: string; error_code: string | null } | undefined;
  while (Date.now() < deadline) {
    [last] = await sql<
      { state: string; error_code: string | null }[]
    >`select state, error_code from delivery_outbox where id = ${outboxId}`;
    if (last?.state === "blocked") {
      expect(last.error_code).toBe(code);
      return;
    }
    if (last?.state === "failed") {
      throw new Error(
        `The worker failed the outbox instead of blocking it: ${JSON.stringify(last)}`,
      );
    }
    await Bun.sleep(250);
  }
  throw new Error(
    `The outbox did not reach a guard decision in 25s: ${JSON.stringify(last)}`,
  );
}

async function fixture(input: {
  transport: "whatsapp" | "telegram";
  text: string;
  firstInboundAt: Date | null;
  verifiedAt: Date | null;
  broadcastContacts?: number;
}): Promise<{ outboxId: string }> {
  sequence += 1;
  const prefix = `e2e-delivery-${RUN}-${sequence}`;
  const accountId = `${prefix}-account`;
  const contactId = `${prefix}-contact`;
  const bindingId = `${prefix}-binding`;
  const outboxId = `${prefix}-outbox`;
  const address =
    input.transport === "telegram"
      ? `chat-${prefix}`
      : `+5551${sequence}0000000`;

  await sql`
    insert into delivery_accounts
      (id, owner_user_id, owner_type, agent_id, transport, mode, external_id, label, status)
    values
      (${accountId}, ${adminId}, 'person', ${agentId}, ${input.transport}, 'personal',
       ${`external-${prefix}`}, ${`E2E ${input.transport}`}, 'connected')
  `;
  await sql`
    insert into delivery_contacts
      (id, account_id, owner_user_id, address, display_name, first_inbound_at, last_inbound_at, verified_at, opt_in_source)
    values
      (${contactId}, ${accountId}, ${adminId}, ${address}, ${"Contato E2E"},
       ${input.firstInboundAt}, ${input.firstInboundAt}, ${input.verifiedAt},
       ${input.firstInboundAt ? "inbound" : null})
  `;
  await sql`
    insert into delivery_bindings
      (id, owner_user_id, channel_id, agent_id, thread_id, transport, identity, realm, address, account_id, audience, enabled)
    values
      (${bindingId}, ${adminId}, ${channelId}, ${agentId}, ${threadId}, ${input.transport},
       ${`identity-${prefix}`}, ${`realm-${prefix}`}, ${address}, ${accountId}, 'owner', true)
  `;

  if (input.broadcastContacts) {
    const hash = textHash(input.text);
    for (let index = 0; index < input.broadcastContacts; index += 1) {
      const previousContact = `${prefix}-previous-contact-${index}`;
      await sql`
        insert into delivery_contacts
          (id, account_id, owner_user_id, address, display_name, first_inbound_at, last_inbound_at, verified_at, opt_in_source)
        values
          (${previousContact}, ${accountId}, ${adminId}, ${`+5551${sequence}9${String(index).padStart(5, "0")}`},
           ${"Contato anterior"}, now(), now(), now(), 'inbound')
      `;
      await sql`
        insert into delivery_outbox
          (id, owner_user_id, channel_id, agent_id, thread_id, dedupe_key, binding_id, account_id, contact_id,
           transport, text, kind, state, text_hash, guard_checked_at, sent_at)
        values
          (${`${prefix}-previous-outbox-${index}`}, ${adminId}, ${channelId}, ${agentId}, ${threadId},
           ${`${prefix}-dedupe-${index}`}, ${bindingId}, ${accountId}, ${previousContact},
           ${input.transport}, ${input.text}, 'reply', 'sent', ${hash}, now(), now())
      `;
    }
  }

  await sql`
    insert into delivery_outbox
      (id, owner_user_id, channel_id, agent_id, thread_id, dedupe_key, binding_id, account_id, contact_id,
       transport, text, kind, state, text_hash)
    values
      (${outboxId}, ${adminId}, ${channelId}, ${agentId}, ${threadId}, ${`${prefix}-dedupe`},
       ${bindingId}, ${accountId}, ${contactId}, ${input.transport}, ${input.text}, 'reply', 'queued',
       ${textHash(input.text)})
  `;
  await sql`
    insert into work_items (kind, key)
    values ('delivery.outbound', ${outboxId})
    on conflict do nothing
  `;
  return { outboxId };
}

beforeAll(async () => {
  if (!e2eConfig.adminPassword) {
    throw new Error(
      "E2E_ADMIN_PASSWORD is empty. e2e/run.ts sets it; do not run this file directly.",
    );
  }
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({
    viewport: e2eConfig.desktop,
    colorScheme: "light",
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
  });
  adminPage = await context.newPage();
  await signIn(adminPage, e2eConfig.adminEmail, e2eConfig.adminPassword);

  const me = await api(adminPage, "/api/me");
  adminId = me.body?.user?.id ?? "";
  expect(adminId).not.toBe("");

  const [agent] = await sql<{ id: string }[]>`
    select id from agents order by id limit 1
  `;
  expect(agent?.id).toBeTruthy();
  agentId = agent.id;

  const created = await api(adminPage, "/api/channels", {
    method: "POST",
    body: { agentIds: [agentId] },
  });
  expect(created.status).toBe(201);
  channelId = created.body.channel.id;
  const [mapping] = await sql<{ thread_id: string }[]>`
    select thread_id from intelligence_channel_mappings
    where channel_id = ${channelId} and user_id = ${adminId}
    order by created_at desc
    limit 1
  `;
  expect(mapping?.thread_id).toBeTruthy();
  threadId = mapping.thread_id;
}, 120_000);

afterAll(async () => {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await sql.close().catch(() => {});
});

test("Telegram: contato que nunca escreveu é recusado com delivery_contact_never_wrote", async () => {
  const { outboxId } = await fixture({
    transport: "telegram",
    text: `Mensagem Telegram ${RUN}`,
    firstInboundAt: null,
    verifiedAt: new Date(),
  });
  await waitForGuard(outboxId, "delivery_contact_never_wrote");
}, 60_000);

test("WhatsApp: mesmo texto para 20 contatos em 10 min é recusado com delivery_duplicate_broadcast", async () => {
  const { outboxId } = await fixture({
    transport: "whatsapp",
    text: `Mensagem de transmissão ${RUN}`,
    firstInboundAt: new Date(),
    verifiedAt: new Date(),
    broadcastContacts: 20,
  });
  await waitForGuard(outboxId, "delivery_duplicate_broadcast");
}, 60_000);

test("WhatsApp pessoal: número não verificado é recusado com delivery_personal_recipient", async () => {
  const { outboxId } = await fixture({
    transport: "whatsapp",
    text: `Mensagem pessoal ${RUN}`,
    firstInboundAt: new Date(),
    verifiedAt: null,
  });
  await waitForGuard(outboxId, "delivery_personal_recipient");
}, 60_000);

test("WhatsApp da empresa sem aceite de risco responde 422", async () => {
  const response = await api(
    adminPage,
    "/api/delivery/whatsapp/personal/start",
    {
      method: "POST",
      body: { channelId, agentId, mode: "company" },
    },
  );
  expect(response.status).toBe(422);
  expect(response.body.code).toBe("delivery_risk_ack_required");
}, 60_000);
