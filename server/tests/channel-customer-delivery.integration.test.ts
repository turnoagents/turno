import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createChannelStore, customerDelivery } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  deliveryAccounts,
  deliveryBindings,
  deliveryContacts,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * A conversation a customer reaches through a company connection names the customer on the channel list,
 * and on Cloud carries the end of the 24-hour window. Every other conversation has no such field.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const store = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const prefix = `customer-delivery-${randomUUID()}`;
const userIds: string[] = [];
const agentIds: string[] = [];
const channelIds: string[] = [];
const accountIds: string[] = [];
const contactIds: string[] = [];
const bindingIds: string[] = [];

afterEach(async () => {
  for (const id of bindingIds.splice(0))
    await database.delete(deliveryBindings).where(eq(deliveryBindings.id, id));
  for (const id of contactIds.splice(0))
    await database.delete(deliveryContacts).where(eq(deliveryContacts.id, id));
  for (const id of accountIds.splice(0))
    await database.delete(deliveryAccounts).where(eq(deliveryAccounts.id, id));
  for (const id of channelIds.splice(0)) {
    await database
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of agentIds.splice(0)) {
    await database.delete(agentProfiles).where(eq(agentProfiles.agentId, id));
    await database.delete(agents).where(eq(agents.id, id));
  }
  for (const id of userIds.splice(0))
    await database.delete(users).where(eq(users.id, id));
});

afterAll(async () => {
  await database.$client.close();
});

async function owner(): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Owner" });
  userIds.push(id);
  return { id, role: "admin" };
}

async function agentFor(actor: AgentActor): Promise<string> {
  const profile = await profileStore.create(actor, {
    name: "Atendente",
    title: "Atendimento",
    roleDescription: "Answers customers.",
    visibility: "private",
  });
  agentIds.push(profile.id);
  return profile.id;
}

async function companyAccount(input: {
  owner: string;
  transport: "whatsapp_cloud" | "telegram";
  label: string;
}) {
  const id = `${prefix}-acc-${randomUUID()}`;
  await database.insert(deliveryAccounts).values({
    id,
    ownerUserId: input.owner,
    ownerType: "company",
    transport: input.transport,
    mode: "company",
    externalId: `ext-${id.slice(-6)}`,
    label: input.label,
    status: "connected",
  });
  accountIds.push(id);
  return id;
}

async function customerContact(input: {
  accountId: string;
  owner: string;
  address: string;
  name: string;
  lastInboundAt: Date | null;
}) {
  const id = `${prefix}-contact-${randomUUID()}`;
  await database.insert(deliveryContacts).values({
    id,
    accountId: input.accountId,
    ownerUserId: input.owner,
    address: input.address,
    displayName: input.name,
    lastInboundAt: input.lastInboundAt,
  });
  contactIds.push(id);
}

/** An external binding: the channel is this customer's conversation on that connection. */
async function customerBinding(input: {
  owner: string;
  channelId: string;
  agentId: string;
  transport: "whatsapp_cloud" | "telegram";
  accountId: string;
  address: string;
}) {
  const id = `${prefix}-binding-${randomUUID()}`;
  await database.insert(deliveryBindings).values({
    id,
    ownerUserId: input.owner,
    channelId: input.channelId,
    agentId: input.agentId,
    threadId: `${prefix}-thread-${randomUUID()}`,
    transport: input.transport,
    identity: `${id}-identity`,
    realm: input.accountId,
    address: input.address,
    accountId: input.accountId,
    audience: "external",
  });
  bindingIds.push(id);
}

describe("the channel list names a customer's conversation", () => {
  test("a Cloud customer carries their name and the window end; a Telegram customer carries no window; a person's own conversation carries nothing", async () => {
    const actor = await owner();
    const agentId = await agentFor(actor);
    const cloud = await companyAccount({
      owner: actor.id,
      transport: "whatsapp_cloud",
      label: "Vendas",
    });
    const telegram = await companyAccount({
      owner: actor.id,
      transport: "telegram",
      label: "Suporte",
    });
    const last = new Date("2026-11-12T09:00:00.000Z");
    await customerContact({
      accountId: cloud,
      owner: actor.id,
      address: "+5511988880000",
      name: "Ana",
      lastInboundAt: last,
    });
    await customerContact({
      accountId: telegram,
      owner: actor.id,
      address: "chat-7",
      name: "Bruno",
      lastInboundAt: last,
    });

    const cloudChannel = await store.create(actor, [agentId]);
    channelIds.push(cloudChannel.id);
    const telegramChannel = await store.create(actor, [agentId]);
    channelIds.push(telegramChannel.id);
    const own = await store.create(actor, [agentId]);
    channelIds.push(own.id);
    await customerBinding({
      owner: actor.id,
      channelId: cloudChannel.id,
      agentId,
      transport: "whatsapp_cloud",
      accountId: cloud,
      address: "+5511988880000",
    });
    await customerBinding({
      owner: actor.id,
      channelId: telegramChannel.id,
      agentId,
      transport: "telegram",
      accountId: telegram,
      address: "chat-7",
    });

    const page = await store.list(actor, { limit: 50 });
    const byId = new Map(page.channels.map((channel) => [channel.id, channel]));
    expect(byId.get(cloudChannel.id)?.delivery).toEqual({
      transport: "whatsapp_cloud",
      contactName: "Ana",
      windowEndsAt: "2026-11-13T09:00:00.000Z",
    });
    expect(byId.get(telegramChannel.id)?.delivery).toEqual({
      transport: "telegram",
      contactName: "Bruno",
      windowEndsAt: null,
    });
    expect(byId.get(own.id)?.delivery).toBeUndefined();
  });
});

describe("the customer view of a conversation", () => {
  test("only the customer transports qualify; the window is 24 hours from the last message on Cloud alone", () => {
    const last = new Date("2026-11-12T09:00:00.000Z");
    expect(
      customerDelivery("sms", { displayName: "X", lastInboundAt: last }),
    ).toBeNull();
    expect(customerDelivery("slack", null)).toBeNull();
    expect(customerDelivery("whatsapp", null)).toEqual({
      transport: "whatsapp",
      contactName: "",
      windowEndsAt: null,
    });
    expect(
      customerDelivery("whatsapp_cloud", {
        displayName: null,
        lastInboundAt: null,
      }),
    ).toEqual({
      transport: "whatsapp_cloud",
      contactName: "",
      windowEndsAt: null,
    });
    expect(
      customerDelivery("whatsapp_cloud", {
        displayName: "Ana",
        lastInboundAt: last,
      })?.windowEndsAt,
    ).toBe("2026-11-13T09:00:00.000Z");
  });
});
