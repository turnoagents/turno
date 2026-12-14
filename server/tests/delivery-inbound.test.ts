import { describe, expect, test } from "bun:test";
import { createInboundHandler } from "../src/delivery/inbound";
import type {
  DeliveryAccount,
  DeliveryBinding,
  DeliveryContact,
} from "../src/delivery/types";

const now = new Date("2026-11-12T12:00:00.000Z");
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
    ownerType: "company",
    agentId: "bot",
    transport: "whatsapp_cloud",
    mode: "company",
    externalId: "phone-1",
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
    displayName: "Ana",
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

function fixture(
  over: {
    account?: Partial<DeliveryAccount>;
    binding?: Partial<DeliveryBinding> | null;
    challenge?: Record<string, unknown> | null;
    companyAllowed?: () => Promise<boolean>;
  } = {},
) {
  const acc = account(over.account);
  const con = contact({ accountId: acc.id });
  const received: unknown[] = [];
  const bindings: unknown[] = [];
  const optOuts: unknown[] = [];
  const confirmations: string[] = [];
  const provisioned: unknown[] = [];
  const store = {
    findBinding: async () =>
      over.binding === null
        ? null
        : { ...scope, id: "binding", ...over.binding },
    bind: async (input: unknown) => {
      bindings.push(input);
      return { id: "binding", ...(input as object) };
    },
    readChallenge: async () => over.challenge ?? null,
    consumeChallenge: async () => true,
    upsertContactInbound: async () => con,
    setContactOptOut: async (
      _accountId: string,
      _address: string,
      value: boolean,
    ) => {
      optOuts.push(value);
      return 1;
    },
    contact: async () => con,
  };
  const inbound = createInboundHandler({
    store: store as never,
    receive: async (input) => {
      received.push(input);
      return { queued: true };
    },
    accounts: {
      telegramTransport: async () => ({
        send: async (input: { text: string }) => {
          confirmations.push(input.text);
          return { id: "m", status: "sent" };
        },
      }),
      cloudTransport: async () => ({
        send: async () => ({ id: "m", status: "queued" }),
      }),
      bridgeClient: async () => null,
    } as never,
    ...(over.companyAllowed ? { companyAllowed: over.companyAllowed } : {}),
    provisionExternal: async ({
      contact: person,
    }: {
      contact: DeliveryContact;
    }) => {
      provisioned.push(person);
      return { id: "binding", ...scope, ...over.binding } as never;
    },
  });
  return {
    inbound,
    acc,
    con,
    received,
    bindings,
    optOuts,
    confirmations,
    provisioned,
  };
}

describe("delivery inbound", () => {
  test("paused Telegram and Baileys record STOP without sending", async () => {
    const telegram = fixture({
      account: { transport: "telegram" },
      companyAllowed: async () => false,
    });
    await telegram.inbound.telegramUpdate(telegram.acc, {
      updateId: 1,
      chatId: "42",
      userId: "42",
      username: "ana",
      displayName: "Ana",
      text: "STOP",
      isBot: false,
    });
    expect(telegram.optOuts).toEqual([true]);
    expect(telegram.confirmations).toHaveLength(0);
    const whatsapp = fixture({
      account: { transport: "whatsapp" },
      companyAllowed: async () => false,
    });
    let sends = 0;
    await whatsapp.inbound.bridgeMessage(
      whatsapp.acc,
      {
        id: "msg",
        chatId: "a@lid",
        senderId: "a@lid",
        senderAltId: null,
        text: "STOP",
        fromMe: false,
        isGroup: false,
        timestamp: null,
        pushName: null,
        media: false,
      },
      {
        send: async () => {
          sends++;
        },
      } as never,
    );
    expect(whatsapp.optOuts).toEqual([true]);
    expect(sends).toBe(0);
    expect(whatsapp.received).toHaveLength(0);
  });
  test("a paused company channel records STOP without a message or run", async () => {
    const f = fixture({ companyAllowed: async () => false });
    const message = {
      wamid: "wamid.1",
      from: "5551999999999",
      timestamp: null,
      type: "text",
      displayName: "Ana",
      text: "STOP",
    };
    await f.inbound.cloudMessage(f.acc, message);
    expect(f.optOuts).toEqual([true]);
    expect(f.received).toHaveLength(0);
    expect(f.provisioned).toHaveLength(0);
  });

  test("a paused company channel does not start a run for ordinary messages", async () => {
    const f = fixture({ companyAllowed: async () => false });
    await f.inbound.cloudMessage(f.acc, {
      wamid: "wamid.2",
      from: "5551999999999",
      timestamp: null,
      type: "text",
      displayName: "Ana",
      text: "hello",
    });
    expect(f.received).toHaveLength(0);
    expect(f.provisioned).toHaveLength(0);
    expect(f.optOuts).toHaveLength(0);
  });
  test("a company Cloud customer gets a binding and a turn", async () => {
    const f = fixture({ binding: null });
    await f.inbound.cloudMessage(f.acc, {
      wamid: "wamid.1",
      from: "5551999999999",
      timestamp: null,
      type: "text",
      text: "olá",
      displayName: "Ana",
    });
    expect(f.provisioned).toHaveLength(1);
    expect(f.received[0]).toMatchObject({
      source: "whatsapp_cloud",
      identity: "+5551999999999",
      externalId: "wamid.1",
      accountId: "da_1",
    });
  });

  test("a personal Cloud unknown number gets silence", async () => {
    const f = fixture({
      account: { mode: "personal", ownerType: "person" },
      binding: null,
    });
    await f.inbound.cloudMessage(f.acc, {
      wamid: "wamid.2",
      from: "5551888888888",
      timestamp: null,
      type: "text",
      text: "oi",
      displayName: null,
    });
    expect(f.received).toHaveLength(0);
    expect(f.provisioned).toHaveLength(0);
  });

  test("PARAR opts the contact out and starts no turn", async () => {
    const f = fixture();
    await f.inbound.cloudMessage(f.acc, {
      wamid: "wamid.3",
      from: "5551999999999",
      timestamp: null,
      type: "text",
      text: "PARAR",
      displayName: "Ana",
    });
    expect(f.optOuts).toEqual([true]);
    expect(f.received).toHaveLength(0);
  });

  test("START clears the opt-out without starting a turn", async () => {
    const f = fixture();
    await f.inbound.cloudMessage(f.acc, {
      wamid: "wamid.4",
      from: "5551999999999",
      timestamp: null,
      type: "text",
      text: "START",
      displayName: "Ana",
    });
    expect(f.optOuts).toEqual([false]);
    expect(f.received).toHaveLength(0);
  });

  test("Telegram /start code consumes the challenge, binds and confirms", async () => {
    const f = fixture({
      account: { transport: "telegram", mode: "personal", ownerType: "person" },
      binding: null,
      challenge: {
        ...scope,
        id: "code",
        transport: "telegram",
        accountId: "da_1",
        address: null,
      },
    });
    await f.inbound.telegramUpdate(f.acc, {
      updateId: 10,
      chatId: "42",
      userId: "42",
      username: "ana",
      displayName: "Ana",
      text: "/start code",
      isBot: false,
    });
    expect(f.bindings[0]).toMatchObject({
      transport: "telegram",
      identity: "42",
      realm: "phone-1",
      accountId: "da_1",
      audience: "owner",
    });
    expect(f.confirmations).toEqual(["Conectado ao Turno."]);
    expect(f.received).toHaveLength(0);
  });

  test("a company Telegram customer gets a channel and a turn", async () => {
    const f = fixture({
      account: { transport: "telegram", mode: "company" },
      binding: null,
    });
    await f.inbound.telegramUpdate(f.acc, {
      updateId: 11,
      chatId: "42",
      userId: "42",
      username: "ana",
      displayName: "Ana",
      text: "olá",
      isBot: false,
    });
    expect(f.provisioned).toHaveLength(1);
    expect(f.received[0]).toMatchObject({
      source: "telegram",
      identity: "42",
      externalId: "11",
    });
  });
});
