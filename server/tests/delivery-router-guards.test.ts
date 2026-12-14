import { describe, expect, test } from "bun:test";
import { textHash } from "../src/delivery/guards";
import { createDeliveryRouter } from "../src/delivery/router";
import type {
  DeliveryAccount,
  DeliveryBinding,
  DeliveryContact,
  DeliveryOutbox,
} from "../src/delivery/types";

const now = new Date();
const scope = {
  ownerUserId: "owner",
  channelId: "channel",
  agentId: "bot",
  threadId: "thread",
};

function account(over: Partial<DeliveryAccount> = {}): DeliveryAccount {
  return {
    id: "da_1",
    ownerUserId: "owner",
    ownerType: "person",
    agentId: "bot",
    transport: "whatsapp",
    mode: "personal",
    externalId: "wa_1",
    label: "WhatsApp",
    credentialId: null,
    config: {},
    status: "connected",
    lastErrorCode: null,
    lastErrorAt: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

function contact(over: Partial<DeliveryContact> = {}): DeliveryContact {
  return {
    id: "dc_1",
    accountId: "da_1",
    ownerUserId: "owner",
    address: "+5551999999999",
    addressAlt: null,
    displayName: "Dono",
    firstInboundAt: now,
    lastInboundAt: now,
    lastOutboundAt: null,
    lastTextHash: null,
    lastTextAt: null,
    verifiedAt: now,
    optedOutAt: null,
    optInSource: "inbound",
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

const binding: DeliveryBinding = {
  ...scope,
  id: "binding",
  transport: "whatsapp",
  realm: "wa_1",
  identity: "+5551999999999",
  address: "+5551999999999",
  enabled: true,
  accountId: "da_1",
  audience: "owner",
  createdAt: now,
};

function fixture(
  over: {
    account?: Partial<DeliveryAccount>;
    contact?: Partial<DeliveryContact>;
    outbox?: Partial<DeliveryOutbox>;
  } = {},
) {
  const acc = account(over.account);
  const con = contact({ accountId: acc.id, ...over.contact });
  const outbox: DeliveryOutbox = {
    ...scope,
    id: "out",
    bindingId: "binding",
    deviceId: null,
    transport: "whatsapp",
    accountId: acc.id,
    contactId: con.id,
    text: "Olá",
    kind: "reply",
    requestId: null,
    state: "queued",
    providerId: null,
    error: null,
    textHash: null,
    errorCode: null,
    payload: null,
    ...over.outbox,
  };
  const statuses: Array<Record<string, unknown>> = [];
  const sends: unknown[] = [];
  const texts: Array<{ id: string; hash: string }> = [];
  const offered: unknown[] = [];
  const store = {
    findBinding: async () => binding,
    binding: async () => binding,
    bindingsFor: async () => [binding],
    bindingsByUse: async () => [binding],
    checkInConversations: async () => [],
    devices: async () => [],
    device: async () => null,
    removeDevice: async () => {},
    offerInbox: async () => ({ queued: false }),
    inbox: async () => null,
    setInbox: async () => {},
    offerOutbox: async (input: unknown) => {
      offered.push(input);
      return null;
    },
    outbox: async () => outbox,
    startOutbox: async () => outbox,
    setOutbox: async (
      _id: string,
      state: string,
      error?: string | null,
      providerId?: string,
      errorCode?: string | null,
    ) => {
      statuses.push({ state, error, providerId, errorCode });
    },
    offerReceipt: async () => {},
    recordInbox: async () => null,
    setSmsOptOut: async () => [],
    botIdentity: async () => null,
    account: async () => acc,
    contact: async () => con,
    contactById: async () => con,
    countOutbound: async () => 0,
    countAccountOutbound: async () => 0,
    countHashContacts: async () => 0,
    guardContext: async () => ({
      sentLastHour: 0,
      sentLastDay: 0,
      accountSentLastDay: 0,
      hashContacts: 0,
      sameTextRecent: false,
    }),
    recordContactText: async (id: string, hash: string) => {
      texts.push({ id, hash });
    },
    setContactOptOut: async () => 1,
    setAccountStatus: async () => {},
  };
  const router = createDeliveryRouter({
    store,
    queue: {
      claim: async ({ kind }: { kind: string }) => [
        {
          kind,
          key: kind === "delivery.inbound" ? "in" : "out",
          payload: {},
          attempts: 1,
        },
      ],
      renew: async () => true,
      finish: async () => true,
      release: async () => true,
    },
    owner: "worker",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    runTurn: async () => ({ replyText: "" }),
    providers: {},
    resolveProvider: async () => ({
      send: async (input) => {
        sends.push(input);
        return { id: "provider-1", status: "sent" };
      },
    }),
  });
  return { router, statuses, sends, texts, offered, acc, con };
}

describe("delivery router guards", () => {
  test("company Baileys cannot start with an imported opt-in and approved template", async () => {
    const f = fixture({
      account: {
        mode: "company",
        ownerType: "company",
        config: { approvedTemplates: ["boas_vindas"] },
      },
      contact: {
        firstInboundAt: null,
        lastInboundAt: null,
        optInSource: "admin",
      },
      outbox: {
        payload: { template: { name: "boas_vindas", language: "pt_BR" } },
      },
    });
    await f.router.sweep("delivery.outbound");
    expect(f.sends).toHaveLength(0);
    expect(f.statuses.at(-1)).toMatchObject({
      state: "blocked",
      errorCode: "delivery_contact_never_wrote",
    });
  });
  test("a verified personal contact reaches the provider and records the text", async () => {
    const f = fixture();
    await f.router.sweep("delivery.outbound");
    expect(f.sends).toHaveLength(1);
    expect(f.statuses.at(-1)).toMatchObject({
      state: "sent",
      providerId: "provider-1",
    });
    expect(f.texts[0]?.id).toBe("dc_1");
  });

  test("an unverified personal number is blocked before the provider", async () => {
    const f = fixture({ contact: { verifiedAt: null } });
    await f.router.sweep("delivery.outbound");
    expect(f.sends).toHaveLength(0);
    expect(f.statuses.at(-1)).toMatchObject({
      state: "blocked",
      errorCode: "delivery_personal_recipient",
    });
  });

  test("the same text again is blocked before the provider", async () => {
    const f = fixture({
      contact: { lastTextHash: textHash("Olá"), lastTextAt: now },
    });
    await f.router.sweep("delivery.outbound");
    expect(f.sends).toHaveLength(0);
    expect(f.statuses.at(-1)).toMatchObject({
      state: "blocked",
      errorCode: "delivery_duplicate",
    });
  });

  test("an external customer binding gets replies, never a question or an approval", async () => {
    const f = fixture();
    binding.audience = "external";
    await f.router.notify(scope, {
      id: "q1",
      text: "qual o pedido?",
      kind: "question",
    });
    await f.router.notify(scope, {
      id: "a1",
      text: "aprova o reembolso?",
      kind: "approval",
      requestId: "a1",
    });
    expect(f.offered).toHaveLength(0);
    await f.router.notify(scope, {
      id: "r1",
      text: "seu pedido saiu",
      kind: "reply",
    });
    expect(f.offered).toHaveLength(1);
    expect(f.offered[0]).toMatchObject({
      kind: "reply",
      transport: "whatsapp",
    });
  });
});
