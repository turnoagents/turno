import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "bun";
import { type Browser, chromium } from "playwright-core";
import {
  approvalReply,
  decideByReply,
} from "../../server/src/delivery/approval-reply";
import type { DeliveryBinding } from "../../server/src/delivery/types";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #123 against the real database: the notice, and "1" deciding the request it belongs to.
 *
 * The WhatsApp bridge cannot pair a number in this environment, and the personal transports feed
 * the router from inside the server process rather than over an HTTP route. So the pieces are the
 * server's own — the real tables, the real approval store and the real `decideByReply` the router
 * calls — wired the way `index.ts` wires them. What is not exercised is the bridge process itself.
 *
 * NOTHING IS PAIRED and no number is contacted.
 */

const RUN = Date.now().toString(36);
let ownerUserId = "";
let agentId = "";
let channelId = "";
let browser: Browser;

/** An owner's WhatsApp binding, with an open approval on its thread. */
async function fixture(input: { audience?: "owner" | "external" } = {}) {
  const prefix = `e2e-approval-${RUN}-${Math.random().toString(36).slice(2, 8)}`;
  const address = `+55519${Math.floor(Math.random() * 1_000_000_000)}`;
  const threadId = `thread-${prefix}`;
  const bindingId = `${prefix}-binding`;
  const accountId = `${prefix}-account`;
  const approvalId = `${prefix}-approval`;
  await sql`
    insert into delivery_accounts
      (id, owner_user_id, owner_type, agent_id, transport, mode, external_id, label, status)
    values (${accountId}, ${ownerUserId}, 'person', ${agentId}, 'whatsapp', 'personal',
            ${`external-${prefix}`}, 'WhatsApp pessoal', 'connected')
  `;
  await sql`
    insert into delivery_bindings
      (id, owner_user_id, channel_id, agent_id, thread_id, transport, identity, realm, address, account_id, audience, enabled)
    values (${bindingId}, ${ownerUserId}, ${channelId}, ${agentId}, ${threadId}, 'whatsapp',
            ${`identity-${prefix}`}, 'wa', ${address}, ${accountId},
            ${input.audience ?? "owner"}, true)
  `;
  await sql`
    insert into approval_requests
      (id, owner_user_id, run_id, tool_call_id, status, action_digest, action)
    values (${approvalId}, ${ownerUserId}, ${`run-${prefix}`}, ${`call-${prefix}`},
            'pending', ${`digest-${prefix}`},
            ${sql.json({
              botId: agentId,
              threadId,
              toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
              scope: "composio-gmail",
              args: { to: "ana@example.com", subject: "Resumo semanal" },
              createdAt: new Date().toISOString(),
            })})
  `;
  const binding = {
    id: bindingId,
    ownerUserId,
    channelId,
    agentId,
    threadId,
    transport: "whatsapp",
    realm: "wa",
    identity: address,
    address,
    audience: input.audience ?? "owner",
  } as unknown as DeliveryBinding;
  return { prefix, binding, approvalId, threadId };
}

beforeAll(async () => {
  if (!e2eConfig.adminPassword)
    throw new Error(
      "E2E_ADMIN_PASSWORD is empty. e2e/run.ts sets it; do not run this file directly.",
    );
  /*
   * The channel is made through the API, as the app makes one: the table has more required columns
   * than a fixture should know about, and a channel written by hand is not the shape the app reads.
   */
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  const me = await page.request.get(`${e2eConfig.baseURL}/api/me`);
  ownerUserId =
    ((await me.json()) as { user?: { id?: string } }).user?.id ?? "";
  const [owner] = await sql<{ id: string }[]>`
    select id from users where id = ${ownerUserId}
  `;
  ownerUserId = owner?.id ?? "";
  expect(ownerUserId).not.toBe("");
  const [agent] = await sql<{ id: string }[]>`
    select id from agents order by id limit 1
  `;
  agentId = agent?.id ?? "";
  expect(agentId).not.toBe("");
  const created = await page.request.post(`${e2eConfig.baseURL}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  channelId =
    ((await created.json()) as { channel?: { id?: string } }).channel?.id ?? "";
  expect(channelId).not.toBe("");
  await context.close();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await sql`delete from approval_requests where owner_user_id = ${ownerUserId} and id like ${`e2e-approval-${RUN}%`}`;
  await sql`delete from delivery_bindings where id like ${`e2e-approval-${RUN}%`}`;
  await sql`delete from delivery_accounts where id like ${`e2e-approval-${RUN}%`}`;
});

test("the owner answers 1 and the request is decided once, with a short reply", async () => {
  const made = await fixture();
  const replies: { text: string; dedupeKey: string }[] = [];
  const decisions: string[] = [];
  const deps = {
    approvals: {
      store: {
        get: async (owner: string, id: string) => {
          const [row] = await sql<
            { action: { threadId: string }; status: string }[]
          >`
            select action, status from approval_requests
            where owner_user_id = ${owner} and id = ${id}
          `;
          if (!row) throw new Error("no such approval");
          return {
            id,
            status: row.status,
            expiresAt: null,
            action: row.action,
          };
        },
      },
      decide: async (owner: string, id: string, decision: string) => {
        decisions.push(decision);
        // The table's own vocabulary, as the real store writes it.
        await sql`
          update approval_requests set status = 'approved', decided_at = now()
          where owner_user_id = ${owner} and id = ${id}
        `;
      },
    },
    botName: async () => "Assistente",
    offerReply: async (input: { text: string; dedupeKey: string }) => {
      replies.push(input);
    },
    locale: "pt-BR" as const,
    store: {
      openApprovals: async (scope: {
        ownerUserId: string;
        threadId: string;
      }) => {
        // The thread lives in the action, not in a column of its own.
        const rows = await sql<{ id: string }[]>`
          select id from approval_requests
          where owner_user_id = ${scope.ownerUserId}
            and action->>'threadId' = ${scope.threadId}
            and status = 'pending'
        `;
        return rows.map((row) => row.id);
      },
    },
    now: () => Date.now(),
  };

  const answer = await decideByReply(deps as never, {
    binding: made.binding,
    text: "1",
    externalId: `${made.prefix}-msg-1`,
  });

  expect(answer.handled).toBe(true);
  expect(decisions).toEqual(["allow_once"]);
  expect(replies).toHaveLength(1);
  expect(replies[0]?.text).toContain("Permitido uma vez");
  expect(replies[0]?.dedupeKey).toContain(`approval-reply:${made.approvalId}`);
});

test("a customer's binding decides nothing", async () => {
  const made = await fixture({ audience: "external" });
  const decisions: string[] = [];
  const answer = await decideByReply(
    {
      store: {
        openApprovals: async () => [made.approvalId],
      },
      approvals: {
        store: {
          get: async () => {
            throw new Error("must not be read");
          },
        },
        decide: async (_o: string, _i: string, decision: string) => {
          decisions.push(decision);
        },
      },
      botName: async () => "Assistente",
      offerReply: async () => true,
      locale: "pt-BR",
    } as never,
    { binding: made.binding, text: "1", externalId: `${made.prefix}-msg-2` },
  );
  expect(answer.handled).toBe(false);
  expect(decisions).toEqual([]);
  const [record] = await sql<{ status: string }[]>`
    select status from approval_requests where id = ${made.approvalId}
  `;
  expect(record?.status).toBe("pending");
});

test("a request past its deadline decides nothing and says so", async () => {
  /*
   * The approval table keeps no deadline, so the window here is the one a store that keeps one would
   * pass: `expiresAt` on the record. This is the domain rule, exercised through the same function the
   * router calls, with a real row behind it.
   */
  const made = await fixture();
  const replies: string[] = [];
  const decisions: string[] = [];
  const answer = await decideByReply(
    {
      store: { openApprovals: async () => [made.approvalId] },
      approvals: {
        store: {
          get: async () => ({
            id: made.approvalId,
            status: "pending",
            // The deadline came and went a second ago.
            expiresAt: new Date(Date.now() - 1000).toISOString(),
            action: {
              botId: agentId,
              threadId: made.threadId,
              toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
              scope: "composio-gmail",
            },
          }),
        },
        decide: async (_o: string, _i: string, decision: string) => {
          decisions.push(decision);
        },
      },
      botName: async () => "Assistente",
      offerReply: async (input: { text: string }) => {
        replies.push(input.text);
      },
      locale: "pt-BR",
    } as never,
    { binding: made.binding, text: "2", externalId: `${made.prefix}-msg-3` },
  );
  expect(answer.handled).toBe(true);
  expect(decisions).toEqual([]);
  expect(replies[0]).toContain("venceu");
  // And the row is untouched: nothing was decided.
  const [record] = await sql<{ status: string }[]>`
    select status from approval_requests where id = ${made.approvalId}
  `;
  expect(record?.status).toBe("pending");
});

test("the notice the person receives is in Portuguese with its three answers", () => {
  const text = approvalReply({
    botName: "Assistente",
    action: {
      botId: agentId,
      threadId: "thread",
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      scope: "composio-gmail",
      createdAt: new Date().toISOString(),
    },
    locale: "pt-BR",
    options: { always: true },
  });
  expect(text).toContain("Assistente quer enviar e-mail no Gmail");
  expect(text).toContain("Responsável: Assistente");
  expect(text).toContain("Quando:");
  expect(text).toContain('"1" Permitir uma vez');
  expect(text).toContain('"2" Negar');
  expect(text).toContain('"3" Sempre permitir para');
});
