import { describe, expect, test } from "bun:test";
import {
  BROADCAST_CONTACT_LIMIT,
  evaluateDeliveryGuards,
  normalizeText,
  textHash,
} from "../src/delivery/guards";
import type {
  DeliveryAccount,
  DeliveryContact,
  DeliveryGuardCode,
  DeliveryOutbox,
} from "../src/delivery/types";

const now = new Date("2026-11-12T12:00:00.000Z");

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
    firstInboundAt: new Date("2026-11-12T11:00:00.000Z"),
    lastInboundAt: new Date("2026-11-12T11:00:00.000Z"),
    lastOutboundAt: null,
    lastTextHash: null,
    lastTextAt: null,
    verifiedAt: new Date("2026-11-12T11:00:00.000Z"),
    optedOutAt: null,
    optInSource: "inbound",
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

function outbox(
  over: Partial<DeliveryOutbox> = {},
): Pick<DeliveryOutbox, "kind" | "text" | "payload"> {
  return {
    kind: "reply",
    text: "Olá",
    payload: null,
    ...over,
  };
}

function guard(over: {
  account?: Partial<DeliveryAccount>;
  contact?: Partial<DeliveryContact> | null;
  outbox?: Partial<DeliveryOutbox>;
  paused?: boolean;
  sentLastHour?: number;
  sentLastDay?: number;
  accountSentLastDay?: number;
  hashContacts?: number;
  sameTextRecent?: boolean;
  now?: Date;
}) {
  const acc = account(over.account);
  const con =
    over.contact === null
      ? null
      : contact({ accountId: acc.id, ...over.contact });
  return evaluateDeliveryGuards({
    account: acc,
    binding: {
      id: "binding",
      ownerUserId: "owner",
      channelId: "channel",
      agentId: "bot",
      threadId: "thread",
      transport: acc.transport,
      identity: con?.address ?? "+5551999999999",
      realm: acc.externalId,
      address: con?.address ?? "+5551999999999",
      enabled: true,
      accountId: acc.id,
      audience: acc.mode === "company" ? "external" : "owner",
    },
    contact: con,
    outbox: outbox(over.outbox),
    now: over.now ?? now,
    paused: over.paused ?? false,
    sentLastHour: over.sentLastHour ?? 0,
    sentLastDay: over.sentLastDay ?? 0,
    accountSentLastDay: over.accountSentLastDay ?? 0,
    hashContacts: over.hashContacts ?? 0,
    sameTextRecent: over.sameTextRecent ?? false,
  });
}

function code(result: ReturnType<typeof guard>): DeliveryGuardCode | null {
  return result.ok ? null : result.code;
}

describe("delivery guards", () => {
  test("normalization collapses spaces and removes invisible characters", () => {
    expect(normalizeText("  oi\u200b   tudo\nbem ")).toBe("oi tudo bem");
    expect(textHash("oi  tudo")).toBe(textHash("oi tudo"));
  });

  test("A: a contact who never wrote starts nothing, except an approved template with opt-in", () => {
    expect(code(guard({ contact: { firstInboundAt: null } }))).toBe(
      "delivery_contact_never_wrote",
    );
    const approved = guard({
      account: {
        transport: "whatsapp_cloud",
        mode: "company",
        ownerType: "company",
      },
      contact: {
        firstInboundAt: null,
        lastInboundAt: null,
        optInSource: "admin",
        verifiedAt: null,
      },
      outbox: {
        payload: { template: { name: "boas_vindas", language: "pt_BR" } },
      },
    });
    expect(code(approved)).toBe("delivery_template_not_approved");
    expect(
      code(
        guard({
          account: {
            transport: "whatsapp_cloud",
            mode: "company",
            ownerType: "company",
            config: { approvedTemplates: ["boas_vindas"] },
          },
          contact: {
            firstInboundAt: null,
            lastInboundAt: null,
            optInSource: "admin",
            verifiedAt: null,
          },
          outbox: {
            payload: { template: { name: "boas_vindas", language: "pt_BR" } },
          },
        }),
      ),
    ).toBeNull();
  });

  test("templates cannot start a conversation on Baileys or Telegram", () => {
    for (const transport of ["whatsapp", "telegram"] as const) {
      expect(
        code(
          guard({
            account: {
              transport,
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
          }),
        ),
      ).toBe("delivery_contact_never_wrote");
    }
  });

  test("D: personal mode refuses an unverified number, and accepts the owner's", () => {
    expect(code(guard({ contact: { verifiedAt: null } }))).toBe(
      "delivery_personal_recipient",
    );
    expect(code(guard({ contact: {} }))).toBeNull();
    const company = guard({
      account: { mode: "company", ownerType: "company" },
      contact: { verifiedAt: null, ownerUserId: "someone-else" },
    });
    expect(code(company)).toBeNull();
  });

  test("B: the same text twice in 24h is refused; a new inbound makes a short reply legitimate", () => {
    const at = new Date(now.getTime() - 60_000);
    const hash = textHash("Olá");
    expect(
      code(
        guard({
          contact: { lastTextHash: hash, lastTextAt: at },
        }),
      ),
    ).toBe("delivery_duplicate");
    expect(
      code(
        guard({
          contact: {
            lastTextHash: hash,
            lastTextAt: at,
            lastInboundAt: new Date(now.getTime() - 10_000),
          },
        }),
      ),
    ).toBeNull();
    expect(code(guard({ sameTextRecent: true }))).toBe("delivery_duplicate");
    expect(
      code(
        guard({
          contact: {
            lastTextHash: hash,
            lastTextAt: new Date(now.getTime() - 25 * 60 * 60_000),
          },
        }),
      ),
    ).toBeNull();
  });

  test("B: the same text to many contacts is a broadcast, not a reply", () => {
    expect(code(guard({ hashContacts: BROADCAST_CONTACT_LIMIT }))).toBe(
      "delivery_duplicate_broadcast",
    );
    expect(
      code(
        guard({
          account: {
            transport: "whatsapp_cloud",
            mode: "company",
            ownerType: "company",
          },
          outbox: {
            payload: { template: { name: "aviso", language: "pt_BR" } },
          },
          hashContacts: BROADCAST_CONTACT_LIMIT,
        }),
      ),
    ).toBe("delivery_template_not_approved");
  });

  test("C: gap, hour, day and account ceiling", () => {
    expect(
      code(
        guard({
          contact: { lastTextAt: new Date(now.getTime() - 1_000) },
        }),
      ),
    ).toBe("delivery_rate_limited");
    expect(code(guard({ sentLastHour: 10 }))).toBe("delivery_rate_limited");
    expect(code(guard({ sentLastDay: 50 }))).toBe("delivery_rate_limited");
    expect(code(guard({ accountSentLastDay: 200 }))).toBe(
      "delivery_rate_limited",
    );
    expect(
      code(
        guard({
          account: { config: { dailyLimit: 5 } },
          accountSentLastDay: 5,
        }),
      ),
    ).toBe("delivery_rate_limited");
  });

  test("opt-out, paused Bot, disabled account and the 24h window", () => {
    expect(code(guard({ contact: { optedOutAt: now } }))).toBe(
      "delivery_opted_out",
    );
    expect(code(guard({ paused: true }))).toBe("delivery_agent_paused");
    expect(code(guard({ account: { status: "disabled" } }))).toBe(
      "delivery_account_disabled",
    );
    expect(
      code(
        guard({
          account: {
            transport: "whatsapp_cloud",
            mode: "company",
            ownerType: "company",
          },
          contact: {
            lastInboundAt: new Date(now.getTime() - 25 * 60 * 60_000),
            verifiedAt: null,
          },
        }),
      ),
    ).toBe("delivery_window_closed");
  });
});
