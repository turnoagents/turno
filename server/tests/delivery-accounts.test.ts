import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeliveryAccountService } from "../src/delivery/accounts";
import type { DeliveryAccount, DeliveryScope } from "../src/delivery/types";

const now = new Date("2026-11-12T12:00:00.000Z");
const scope: DeliveryScope = {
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

function service(
  over: {
    fetch?: typeof fetch;
    account?: Partial<DeliveryAccount>;
    clock?: Date;
    bridgeError?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "delivery-accounts-"));
  const created: DeliveryAccount[] = [];
  const credentials: unknown[] = [];
  const challenges: unknown[] = [];
  const store = {
    accountsFor: async () => [],
    openChallengeFor: async () => null,
    createAccount: async (input: Partial<DeliveryAccount>) => {
      const row = account(input);
      created.push(row);
      return row;
    },
    updateAccount: async (id: string, patch: Partial<DeliveryAccount>) =>
      account({ id, ...patch }),
    account: async () => account(over.account),
    challenge: async (...args: unknown[]) => {
      challenges.push(args);
      return "code";
    },
    disableBindingsForAccount: async () => 0,
    setAccountStatus: async () => {},
    activeAccounts: async () => [],
    contact: async () => null,
    contactById: async () => null,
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
    recordContactText: async () => {},
    setContactOptOut: async () => 0,
    findBinding: async () => null,
    bind: async () => account(),
    readChallenge: async () => null,
    consumeChallenge: async () => true,
    upsertContactInbound: async () => null,
  };
  const accounts = createDeliveryAccountService({
    store: store as never,
    credentials: {
      create: async (input: unknown) => {
        credentials.push(input);
        return { id: "cred_1", revokedAt: null };
      },
      updateSecret: async () => {},
      revoke: async () => now,
      readSecret: async () => null,
    } as never,
    encryptionKey: Buffer.alloc(32).toString("base64"),
    sessionRoot: root,
    publicUrl: "https://turno.example.test",
    bridge: {
      ensure: async () => {
        if (over.bridgeError) throw new Error("offline");
        return {
          baseUrl: "http://127.0.0.1:5555",
          token: "bridge-token",
          qr: { value: "qr", expiresAt: now },
        };
      },
      qr: () => ({ value: "qr", expiresAt: now }),
      stop: () => true,
      clearQr: () => true,
    } as never,
    node: "node",
    bridgeScript: "/bridge.js",
    cloudFetch: over.fetch,
    now: () => over.clock ?? new Date(now.getTime() - 1_000),
  });
  return {
    accounts,
    created,
    credentials,
    challenges,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("delivery account service", () => {
  test("expired QR is no longer returned and has a stable code", async () => {
    const f = service({
      account: { status: "pairing" },
      clock: new Date(now.getTime() + 1),
    });
    try {
      expect(await f.accounts.personalStatus("da_1")).toMatchObject({
        pairing: null,
        pairingErrorCode: "whatsapp_pairing_expired",
      });
    } finally {
      f.cleanup();
    }
  });
  test("a bridge that cannot start has a stable unavailable code", async () => {
    const f = service({ bridgeError: true });
    try {
      await expect(
        f.accounts.startWhatsApp({ scope, mode: "personal" }),
      ).rejects.toMatchObject({
        code: "whatsapp_bridge_unavailable",
        status: 503,
      });
    } finally {
      f.cleanup();
    }
  });
  test("a company WhatsApp number needs the risk acceptance before the bridge starts", async () => {
    const f = service();
    try {
      await expect(
        f.accounts.startWhatsApp({
          scope,
          mode: "company",
          riskAccepted: false,
        }),
      ).rejects.toThrow("Confirme o aviso de risco antes de ligar.");
      expect(f.created).toHaveLength(0);
      const started = await f.accounts.startWhatsApp({
        scope,
        mode: "company",
        riskAccepted: true,
      });
      expect(started.account.mode).toBe("company");
      expect(started.account.config).toMatchObject({
        riskAcceptedBy: "owner",
        riskAcceptedAt: expect.any(String),
      });
      expect(started.pairing).toMatchObject({ kind: "qr", value: "qr" });
      expect(f.challenges).toHaveLength(0);
    } finally {
      f.cleanup();
    }
  });

  test("a personal number gets a QR, a link command and the challenge scoped to the conversation", async () => {
    const f = service();
    try {
      const started = await f.accounts.startWhatsApp({
        scope,
        mode: "personal",
      });
      expect(started.pairing).toMatchObject({ kind: "qr", value: "qr" });
      expect(started.linkCommand).toBe("link code");
      expect(f.challenges[0]).toEqual([
        scope,
        "whatsapp",
        null,
        started.account.id,
      ]);
    } finally {
      f.cleanup();
    }
  });

  test("Cloud connect checks the number, stores the secrets and returns the webhook URL", async () => {
    const calls: string[] = [];
    const f = service({
      fetch: async (url, init) => {
        calls.push(
          `${String(url)} ${new Headers(init?.headers).get("authorization")}`,
        );
        return Response.json({
          display_phone_number: "+55 51 0000-0000",
          quality_rating: "GREEN",
        });
      },
    });
    try {
      const connected = await f.accounts.connectCloud({
        ownerUserId: "owner",
        agentId: "bot",
        phoneNumberId: "phone-1",
        wabaId: "waba-1",
        accessToken: "access-token",
        appSecret: "app-secret",
      });
      expect(calls[0]).toContain("Bearer access-token");
      expect(connected.account.externalId).toBe("phone-1");
      expect(connected.webhookUrl).toContain(
        "/api/delivery/webhooks/whatsapp-cloud/da_1",
      );
      expect(connected.verifyToken.length).toBeGreaterThan(20);
      expect(f.credentials[0]).toMatchObject({
        kind: "connector",
        provider: "whatsapp_cloud",
      });
    } finally {
      f.cleanup();
    }
  });
});
