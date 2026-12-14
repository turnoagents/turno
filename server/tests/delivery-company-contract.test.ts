import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agents,
  channels,
  deliveryAccounts,
  deliveryBindings,
  deliveryContacts,
  deliveryOutbox,
  users,
} from "../src/db/schema";
import {
  createDeliveryRoutes,
  type DeliveryScopeResolver,
} from "../src/delivery/routes";
import { createDeliveryStore } from "../src/delivery/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * The administrator's screens for company connections: every company connection with who owns and who
 * accepted the risk, the failed and blocked sends, the customers with their 24-hour window, and whether
 * this installation has a public address. A member gets none of them.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createDeliveryStore(database);
const prefix = `s1-contract-${randomUUID()}`;
const userIds: string[] = [];
const accountIds: string[] = [];
const contactIds: string[] = [];
const outboxIds: string[] = [];
const channelIds: string[] = [];
const agentIds: string[] = [];

afterEach(async () => {
  for (const id of outboxIds.splice(0))
    await database.delete(deliveryOutbox).where(eq(deliveryOutbox.id, id));
  for (const id of contactIds.splice(0))
    await database.delete(deliveryContacts).where(eq(deliveryContacts.id, id));
  for (const id of accountIds.splice(0))
    await database.delete(deliveryAccounts).where(eq(deliveryAccounts.id, id));
  for (const id of channelIds.splice(0))
    await database.delete(channels).where(eq(channels.id, id));
  for (const id of agentIds.splice(0))
    await database.delete(agents).where(eq(agents.id, id));
  for (const id of userIds.splice(0))
    await database.delete(users).where(eq(users.id, id));
});

afterAll(async () => {
  await database.$client.close();
});

async function user(name: string, role: "admin" | "user") {
  const id = `${prefix}-${name}-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name });
  userIds.push(id);
  return { id, role, email: `${id}@example.test` };
}

async function account(input: {
  owner: string;
  ownerType: "person" | "company";
  mode: "personal" | "company";
  transport: "whatsapp_cloud" | "telegram";
  label: string;
  config?: Record<string, unknown>;
}) {
  const id = `${prefix}-acc-${randomUUID()}`;
  await database.insert(deliveryAccounts).values({
    id,
    ownerUserId: input.owner,
    ownerType: input.ownerType,
    transport: input.transport,
    mode: input.mode,
    externalId: `ext-${id.slice(-6)}`,
    label: input.label,
    config: input.config ?? {},
    status: "connected",
  });
  accountIds.push(id);
  return id;
}

async function contact(input: {
  accountId: string;
  owner: string;
  name: string;
  lastInboundAt: Date | null;
}) {
  const id = `${prefix}-contact-${randomUUID()}`;
  await database.insert(deliveryContacts).values({
    id,
    accountId: input.accountId,
    ownerUserId: input.owner,
    address: `+5511${randomUUID().replace(/\D/g, "").slice(0, 8)}`,
    displayName: input.name,
    lastInboundAt: input.lastInboundAt,
  });
  contactIds.push(id);
  return id;
}

async function outbox(input: {
  accountId: string;
  contactId?: string;
  owner: string;
  transport: "whatsapp_cloud" | "telegram";
  state: "failed" | "blocked" | "sent";
  errorCode?: string;
}) {
  const id = `${prefix}-out-${randomUUID()}`;
  // A send belongs to a conversation and a Bot, so the fixture makes both.
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "Atendimento", description: "Clientes" });
  channelIds.push(channelId);
  const agentId = `${prefix}-agent-${randomUUID()}`;
  await database.insert(agents).values({
    id: agentId,
    name: "Atendente",
    type: "built_in",
    configuration: {},
  });
  agentIds.push(agentId);
  await database.insert(deliveryOutbox).values({
    id,
    channelId,
    agentId,
    threadId: `${prefix}-thread-${randomUUID()}`,
    dedupeKey: `${prefix}-${randomUUID()}`,
    ownerUserId: input.owner,
    accountId: input.accountId,
    contactId: input.contactId ?? null,
    transport: input.transport,
    text: "Pedido em atraso?",
    kind: "reply",
    state: input.state,
    errorCode: input.errorCode ?? null,
  });
  outboxIds.push(id);
  return id;
}

/** The routes with real storage, and the reader's identity set by a stub sign-in. */
function appFor(
  reader: { id: string; role: "admin" | "user"; email: string },
  publicUrl = false,
  scopeFor: DeliveryScopeResolver = async () => ({}) as never,
) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", reader as never);
    await next();
  };
  const routes = createDeliveryRoutes({
    store,
    router: { receiveNative: async () => ({}) } as never,
    requireUser,
    scopeFor,
    listConversations: async () => ({ channels: [], nextCursor: null }),
    history: async () => [],
    publicUrl,
  });
  return new Hono<{ Variables: AppVariables }>().route("/api/delivery", routes);
}

describe("the administrator's company screens", () => {
  test("the company list names the owner and who accepted the risk, and links only a Cloud number that was read", async () => {
    const admin = await user("admin", "admin");
    const member = await user("member", "user");
    const cloud = await account({
      owner: admin.id,
      ownerType: "company",
      mode: "company",
      transport: "whatsapp_cloud",
      label: `${prefix} vendas`,
      config: {
        displayPhoneNumber: "+55 (11) 99999-0000",
        riskAcceptedAt: "2026-11-12T10:00:00.000Z",
        riskAcceptedBy: member.id,
        webhookSecret: "must-not-leave",
      },
    });
    await account({
      owner: member.id,
      ownerType: "person",
      mode: "personal",
      transport: "telegram",
      label: `${prefix} pessoal`,
    });

    const response = await appFor(admin).request(
      "/api/delivery/admin/accounts",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      accounts: Array<Record<string, unknown>>;
    };
    const mine = body.accounts.find((item) => item.id === cloud);
    expect(mine).toMatchObject({
      transport: "whatsapp_cloud",
      mode: "company",
      ownerUserId: admin.id,
      ownerName: "admin",
      riskAcceptedAt: "2026-11-12T10:00:00.000Z",
      riskAcceptedByName: "member",
      waLink: "https://wa.me/5511999990000",
    });
    expect(JSON.stringify(mine)).not.toContain("must-not-leave");
    expect(body.accounts.every((item) => item.mode === "company")).toBe(true);
  });

  test("a company connection without a read number has no link", async () => {
    const admin = await user("admin", "admin");
    const telegram = await account({
      owner: admin.id,
      ownerType: "company",
      mode: "company",
      transport: "telegram",
      label: `${prefix} suporte`,
    });
    const body = (await (
      await appFor(admin).request("/api/delivery/admin/accounts")
    ).json()) as {
      accounts: Array<{ id: string; waLink: string | null }>;
    };
    expect(
      body.accounts.find((item) => item.id === telegram)?.waLink,
    ).toBeNull();
  });

  test("failed and blocked company sends are listed, newest first, within the limit; sent ones and personal ones are not", async () => {
    const admin = await user("admin", "admin");
    const member = await user("member", "user");
    const cloud = await account({
      owner: admin.id,
      ownerType: "company",
      mode: "company",
      transport: "whatsapp_cloud",
      label: `${prefix} vendas`,
    });
    const personal = await account({
      owner: member.id,
      ownerType: "person",
      mode: "personal",
      transport: "telegram",
      label: `${prefix} pessoal`,
    });
    const client = await contact({
      accountId: cloud,
      owner: admin.id,
      name: "Ana",
      lastInboundAt: new Date(),
    });
    const failed = await outbox({
      accountId: cloud,
      contactId: client,
      owner: admin.id,
      transport: "whatsapp_cloud",
      state: "failed",
      errorCode: "provider_window_closed",
    });
    const blocked = await outbox({
      accountId: cloud,
      owner: admin.id,
      transport: "whatsapp_cloud",
      state: "blocked",
      errorCode: "delivery_consent_required",
    });
    await outbox({
      accountId: cloud,
      owner: admin.id,
      transport: "whatsapp_cloud",
      state: "sent",
    });
    await outbox({
      accountId: personal,
      owner: member.id,
      transport: "telegram",
      state: "failed",
    });

    const response = await appFor(admin).request(
      "/api/delivery/admin/failures?limit=50",
    );
    const body = (await response.json()) as {
      failures: Array<{
        id: string;
        accountLabel: string;
        contactName: string | null;
        errorCode: string | null;
      }>;
    };
    const ids = body.failures.map((item) => item.id);
    expect(ids).toContain(failed);
    expect(ids).toContain(blocked);
    expect(
      body.failures.every((item) => item.accountLabel !== `${prefix} pessoal`),
    ).toBe(true);
    expect(body.failures.find((item) => item.id === failed)).toMatchObject({
      accountLabel: `${prefix} vendas`,
      contactName: "Ana",
      errorCode: "provider_window_closed",
    });

    const one = (await (
      await appFor(admin).request("/api/delivery/admin/failures?limit=1")
    ).json()) as {
      failures: unknown[];
    };
    expect(one.failures).toHaveLength(1);
  });

  test("customers show their 24-hour window on Cloud only; the window is the customer's last message plus 24 hours", async () => {
    const admin = await user("admin", "admin");
    const member = await user("member", "user");
    const cloud = await account({
      owner: admin.id,
      ownerType: "company",
      mode: "company",
      transport: "whatsapp_cloud",
      label: `${prefix} vendas`,
    });
    const telegram = await account({
      owner: admin.id,
      ownerType: "company",
      mode: "company",
      transport: "telegram",
      label: `${prefix} suporte`,
    });
    const personal = await account({
      owner: member.id,
      ownerType: "person",
      mode: "personal",
      transport: "telegram",
      label: `${prefix} pessoal`,
    });
    const last = new Date("2026-11-12T09:00:00.000Z");
    await contact({
      accountId: cloud,
      owner: admin.id,
      name: "Ana",
      lastInboundAt: last,
    });
    await contact({
      accountId: telegram,
      owner: admin.id,
      name: "Bruno",
      lastInboundAt: last,
    });
    await contact({
      accountId: personal,
      owner: member.id,
      name: "Caio",
      lastInboundAt: last,
    });
    await contact({
      accountId: cloud,
      owner: admin.id,
      name: "Dora",
      lastInboundAt: null,
    });

    const body = (await (
      await appFor(admin).request("/api/delivery/admin/clients")
    ).json()) as {
      clients: Array<{
        contactName: string | null;
        windowEndsAt: string | null;
        transport: string;
      }>;
    };
    const names = body.clients.map((item) => item.contactName);
    expect(names).toContain("Ana");
    expect(names).toContain("Bruno");
    expect(names).not.toContain("Caio");
    expect(names).not.toContain("Dora");
    expect(
      body.clients.find((item) => item.contactName === "Ana"),
    ).toMatchObject({
      transport: "whatsapp_cloud",
      windowEndsAt: "2026-11-13T09:00:00.000Z",
    });
    expect(
      body.clients.find((item) => item.contactName === "Bruno")?.windowEndsAt,
    ).toBeNull();
  });

  test("a member gets none of the company screens", async () => {
    const member = await user("member", "user");
    for (const path of [
      "/api/delivery/admin/accounts",
      "/api/delivery/admin/failures",
      "/api/delivery/admin/clients",
    ]) {
      const response = await appFor(member).request(path);
      expect(response.status, path).toBe(403);
    }
  });

  test("the delivery state says whether this installation has a public address", async () => {
    const member = await user("member", "user");
    const withAddress = await appFor(member, true).request("/api/delivery");
    expect(
      ((await withAddress.json()) as { available: { publicUrl: boolean } })
        .available.publicUrl,
    ).toBe(true);
    const without = await appFor(member, false).request("/api/delivery");
    expect(
      ((await without.json()) as { available: { publicUrl: boolean } })
        .available.publicUrl,
    ).toBe(false);
  });
});

describe("changing who answers on a connected account", () => {
  /** A Bot and a conversation it answers in. */
  async function place(name: string) {
    const channelId = `${prefix}-channel-${randomUUID()}`;
    await database
      .insert(channels)
      .values({ id: channelId, name, description: name });
    channelIds.push(channelId);
    const agentId = `${prefix}-agent-${randomUUID()}`;
    await database
      .insert(agents)
      .values({ id: agentId, name, type: "built_in", configuration: {} });
    agentIds.push(agentId);
    return { channelId, agentId, threadId: `${prefix}-thread-${randomUUID()}` };
  }
  type Place = Awaited<ReturnType<typeof place>>;
  /** Only the places named are reachable, and only by their owner. */
  const reach =
    (owner: string, places: Place[]): DeliveryScopeResolver =>
    async (ownerUserId, channelId, agentId) => {
      const found = places.find(
        (item) => item.channelId === channelId && item.agentId === agentId,
      );
      return found && ownerUserId === owner ? { ownerUserId, ...found } : null;
    };
  const bind = (
    owner: string,
    accountId: string,
    at: Place,
    audience: "owner" | "external",
  ) =>
    store.bind({
      ownerUserId: owner,
      ...at,
      transport: "telegram",
      identity: randomUUID(),
      realm: accountId,
      address: randomUUID(),
      accountId,
      audience,
    });
  const put = (
    app: ReturnType<typeof appFor>,
    accountId: string,
    at: { channelId: string; agentId: string },
  ) =>
    app.request(`/api/delivery/accounts/${accountId}/target`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelId: at.channelId, agentId: at.agentId }),
    });
  const bindingOf = async (id: string) =>
    (
      await database
        .select()
        .from(deliveryBindings)
        .where(eq(deliveryBindings.id, id))
    )[0];

  test("a personal account moves with its one conversation", async () => {
    const owner = await user("owner", "user");
    const [before, after] = [await place("Atlas"), await place("Iris")];
    const id = await account({
      owner: owner.id,
      ownerType: "person",
      mode: "personal",
      transport: "telegram",
      label: "Meu Telegram",
    });
    const binding = await bind(owner.id, id, before, "owner");
    const response = await put(
      appFor(owner, false, reach(owner.id, [before, after])),
      id,
      after,
    );
    expect(response.status).toBe(200);
    expect(await bindingOf(binding.id)).toMatchObject(after);
    expect((await store.account(id))?.agentId).toBe(after.agentId);
  });

  test("a company account changes new customers only, and the list names the new agent", async () => {
    const admin = await user("admin", "admin");
    const [before, after] = [await place("Suporte"), await place("Vega")];
    const id = await account({
      owner: admin.id,
      ownerType: "company",
      mode: "company",
      transport: "telegram",
      label: `${prefix} suporte`,
    });
    const customer = await bind(admin.id, id, before, "external");
    const app = appFor(admin, false, reach(admin.id, [before, after]));
    expect((await put(app, id, after)).status).toBe(200);
    expect(await bindingOf(customer.id)).toMatchObject(before);
    const body = (await (
      await app.request("/api/delivery/admin/accounts")
    ).json()) as { accounts: Array<Record<string, unknown>> };
    expect(body.accounts.find((item) => item.id === id)).toMatchObject({
      agentId: after.agentId,
      agentName: "Vega",
    });
  });

  test("somebody else's account, a conversation out of reach, a demoted administrator and a half-made pairing are refused and change nothing", async () => {
    const owner = await user("owner", "admin");
    const other = await user("other", "admin");
    const [before, after] = [await place("Atlas"), await place("Iris")];
    const id = await account({
      owner: owner.id,
      ownerType: "company",
      mode: "company",
      transport: "telegram",
      label: `${prefix} loja`,
    });
    const binding = await bind(owner.id, id, before, "owner");
    const all = reach(owner.id, [before, after]);
    expect((await put(appFor(other, false, all), id, after)).status).toBe(404);
    expect(
      (await put(appFor(owner, false, reach(owner.id, [before])), id, after))
        .status,
    ).toBe(400);
    expect(
      (await put(appFor({ ...owner, role: "user" }, false, all), id, after))
        .status,
    ).toBe(403);
    await store.setAccountStatus(id, "pairing");
    const pairing = await put(appFor(owner, false, all), id, after);
    expect(pairing.status).toBe(422);
    expect(((await pairing.json()) as { code: string }).code).toBe(
      "delivery_account_not_connected",
    );
    expect(await bindingOf(binding.id)).toMatchObject(before);
    expect((await store.account(id))?.agentId).toBeNull();
  });
});
