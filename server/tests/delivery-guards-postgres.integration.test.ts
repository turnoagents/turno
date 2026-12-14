import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, channels, users } from "../src/db/schema/core";
import {
  deliveryAccounts,
  deliveryBindings,
  deliveryContacts,
  deliveryOutbox,
} from "../src/db/schema/delivery";
import { textHash } from "../src/delivery/guards";
import { createDeliveryRouter } from "../src/delivery/router";
import { createDeliveryStore } from "../src/delivery/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

describe.skipIf(!enabled)("delivery guards with Postgres", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const store = createDeliveryStore(database);
  const prefix = `delivery-guards-${randomUUID()}`;
  const owner = `${prefix}-owner`;
  const bot = `${prefix}-bot`;
  const channel = `${prefix}-channel`;
  const account = `${prefix}-account`;
  const contact = `${prefix}-contact`;
  const binding = `${prefix}-binding`;
  const outboxA = `${prefix}-outbox-a`;
  const outboxB = `${prefix}-outbox-b`;
  const contactB = `${prefix}-contact-b`;
  const outboxC = `${prefix}-outbox-c`;

  beforeAll(async () => {
    await database.insert(users).values({
      id: owner,
      email: `${owner}@example.test`,
    });
    await database.insert(agents).values({
      id: bot,
      name: "Atendimento",
      type: "built_in",
      configuration: {},
    });
    await database.insert(channels).values({
      id: channel,
      name: "WhatsApp · Cliente",
      description: "Canal externo",
    });
    await database.insert(deliveryAccounts).values({
      id: account,
      ownerUserId: owner,
      ownerType: "person",
      agentId: bot,
      transport: "whatsapp",
      mode: "personal",
      externalId: `${prefix}-wa`,
      label: "WhatsApp",
      config: {},
      status: "connected",
    });
    await database.insert(deliveryContacts).values({
      id: contact,
      accountId: account,
      ownerUserId: owner,
      address: "+5551999999999",
      firstInboundAt: new Date(),
      lastInboundAt: new Date(),
      verifiedAt: new Date(),
      optInSource: "inbound",
    });
    await database.insert(deliveryContacts).values({
      id: contactB,
      accountId: account,
      ownerUserId: owner,
      address: "+5551888888888",
      firstInboundAt: new Date(),
      lastInboundAt: new Date(),
      verifiedAt: new Date(),
      optInSource: "inbound",
    });
    await database.insert(deliveryBindings).values({
      id: binding,
      ownerUserId: owner,
      channelId: channel,
      agentId: bot,
      threadId: "thread",
      transport: "whatsapp",
      identity: prefix,
      realm: prefix,
      address: "+5551999999999",
      accountId: account,
      audience: "owner",
    });
    await database.insert(deliveryOutbox).values([
      {
        id: outboxA,
        ownerUserId: owner,
        channelId: channel,
        agentId: bot,
        threadId: "thread",
        dedupeKey: `${prefix}-a`,
        bindingId: binding,
        deviceId: null,
        accountId: account,
        contactId: contact,
        transport: "whatsapp",
        text: "Olá",
        kind: "reply",
        requestId: null,
        textHash: "same-hash",
        state: "queued",
      },
      {
        id: outboxC,
        ownerUserId: owner,
        channelId: channel,
        agentId: bot,
        threadId: "thread",
        dedupeKey: `${prefix}-c`,
        bindingId: binding,
        deviceId: null,
        accountId: account,
        contactId: contactB,
        transport: "whatsapp",
        text: "Olá",
        kind: "reply",
        requestId: null,
        textHash: "same-hash",
        state: "queued",
      },
      {
        id: outboxB,
        ownerUserId: owner,
        channelId: channel,
        agentId: bot,
        threadId: "thread",
        dedupeKey: `${prefix}-b`,
        bindingId: binding,
        deviceId: null,
        accountId: account,
        contactId: contact,
        transport: "whatsapp",
        text: "Olá",
        kind: "reply",
        requestId: null,
        textHash: "same-hash",
        state: "queued",
      },
    ]);
  });

  afterAll(async () => {
    await database
      .delete(deliveryOutbox)
      .where(inArray(deliveryOutbox.id, [outboxA, outboxB, outboxC]));
    await database
      .delete(deliveryBindings)
      .where(eq(deliveryBindings.id, binding));
    await database
      .delete(deliveryAccounts)
      .where(eq(deliveryAccounts.id, account));
    await database.delete(channels).where(eq(channels.id, channel));
    await database.delete(agents).where(eq(agents.id, bot));
    await database.delete(users).where(eq(users.id, owner));
    await database.$client.close();
  });

  test("two replicas cannot both reserve the same send: the advisory lock serializes them", async () => {
    const first = store.guardContext({
      accountId: account,
      contactId: contact,
      outboxId: outboxA,
      textHash: "same-hash",
      now: new Date(),
    });
    const second = store.guardContext({
      accountId: account,
      contactId: contact,
      outboxId: outboxB,
      textHash: "same-hash",
      now: new Date(),
    });
    const [a, b] = await Promise.all([first, second]);
    const ordered = [a, b].sort(
      (left, right) => left.sentLastHour - right.sentLastHour,
    );
    expect(ordered[0]?.sentLastHour).toBe(0);
    expect(ordered[1]?.sentLastHour).toBeGreaterThanOrEqual(1);
    expect(a.sameTextRecent || b.sameTextRecent).toBe(true);
  });

  test("account-wide counters include reservations to different contacts", async () => {
    await database
      .update(deliveryOutbox)
      .set({ guardCheckedAt: null, state: "queued" })
      .where(inArray(deliveryOutbox.id, [outboxA, outboxB, outboxC]));
    const now = new Date();
    const results = await Promise.all([
      store.guardContext({
        accountId: account,
        contactId: contact,
        outboxId: outboxA,
        textHash: "same-hash",
        now,
      }),
      store.guardContext({
        accountId: account,
        contactId: contactB,
        outboxId: outboxC,
        textHash: "same-hash",
        now,
      }),
    ]);
    expect(results.map((r) => r.accountSentLastDay).sort()).toEqual([0, 1]);
    expect(results.map((r) => r.hashContacts).sort()).toEqual([0, 1]);
    await database
      .update(deliveryOutbox)
      .set({ guardCheckedAt: null, state: "queued" })
      .where(eq(deliveryOutbox.id, outboxC));
  });

  test("two routers cannot send different messages to one contact concurrently", async () => {
    await database
      .update(deliveryOutbox)
      .set({
        state: "queued",
        guardCheckedAt: null,
        text: "Primeira",
        textHash: textHash("Primeira"),
      })
      .where(eq(deliveryOutbox.id, outboxA));
    await database
      .update(deliveryOutbox)
      .set({
        state: "queued",
        guardCheckedAt: null,
        text: "Segunda",
        textHash: textHash("Segunda"),
      })
      .where(eq(deliveryOutbox.id, outboxB));
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sends = 0;
    const router = (key: string) =>
      createDeliveryRouter({
        store,
        queue: {
          claim: async ({ kind }) => [{ kind, key, payload: {}, attempts: 1 }],
          renew: async () => true,
          finish: async () => true,
          release: async () => true,
        },
        owner: key,
        authoriseScope: async () => true,
        scopeFor: async () => null,
        runTurn: async () => ({ replyText: "" }),
        providers: {},
        resolveProvider: async () => ({
          send: async () => {
            sends++;
            started();
            await hold;
            return { id: "fake", status: "sent" };
          },
        }),
      });
    const first = router(outboxA).sweep("delivery.outbound");
    await entered;
    await router(outboxB).sweep("delivery.outbound");
    release();
    await first;
    const [second] = await database
      .select()
      .from(deliveryOutbox)
      .where(eq(deliveryOutbox.id, outboxB));
    expect(sends).toBe(1);
    expect(second?.state).toBe("blocked");
    expect(second?.errorCode).toBe("delivery_rate_limited");
  });
});
