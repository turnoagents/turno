import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { Hono } from "hono";
import {
  createDeliveryRoutes,
  createDeliveryWebhookRoutes,
} from "../src/delivery/routes";
import {
  type DeliveryAccount,
  DeliveryProviderError,
  DeliveryRefusedError,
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
    label: "WhatsApp oficial",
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

function authenticated(
  overrides: {
    accounts?: Record<string, unknown>;
    store?: Record<string, unknown>;
    role?: "admin" | "member";
  } = {},
) {
  const routes = createDeliveryRoutes({
    store: {
      listBindings: async () => [],
      accountsFor: async () => [account()],
      devices: async () => [],
      history: async () => [],
      account: async () => account(),
      ...(overrides.store ?? {}),
    } as never,
    router: { receiveNative: async () => ({}) } as never,
    requireUser: (async (_c, next) => next()) as never,
    scopeFor: async () => scope,
    listConversations: async () => ({ channels: [], nextCursor: null }),
    history: async () => [],
    accounts: {
      startWhatsApp: async () => ({
        account: account(),
        pairing: {
          kind: "qr",
          value: "qr-value",
          expiresAt: now.toISOString(),
        },
        linkCommand: "link code",
      }),
      personalStatus: async () => ({
        account: account(),
        pairing: {
          kind: "qr",
          value: "qr-value",
          expiresAt: now.toISOString(),
        },
      }),
      connectCloud: async () => ({
        account: account(),
        webhookUrl:
          "https://example.test/api/delivery/webhooks/whatsapp-cloud/da_1",
        verifyToken: "verify",
      }),
      checkCloud: async () => ({ ok: true }),
      connectTelegram: async () => ({
        account: account({ transport: "telegram", externalId: "123" }),
        botUsername: "turno_bot",
        pairing: null,
        webhookUrl: null,
        secretToken: null,
      }),
      checkTelegram: async () => ({ ok: true }),
      remove: async () => undefined,
      acceptRisk: async () =>
        account({ config: { riskAcceptedAt: now.toISOString() } }),
      ...(overrides.accounts ?? {}),
    } as never,
    available: { whatsappPersonal: true, whatsappCloud: true, telegram: true },
  });
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("actor", { id: "owner", role: overrides.role ?? "admin" });
    await next();
  });
  app.route("/", routes);
  return app;
}

function webhooks(
  overrides: {
    account?: DeliveryAccount;
    secret?: Record<string, string>;
    inbound?: Record<string, unknown>;
    store?: Record<string, unknown>;
  } = {},
) {
  const acc = overrides.account ?? account();
  const routes = createDeliveryWebhookRoutes({
    router: {} as never,
    store: {
      account: async () => acc,
      ...(overrides.store ?? {}),
    } as never,
    scopeFor: async () => scope,
    accounts: {
      secretOf: async () =>
        overrides.secret ?? {
          accessToken: "token",
          appSecret: "app-secret",
          verifyToken: "verify",
          webhookSecret: "telegram-secret",
        },
    } as never,
    inbound: {
      cloudMessage: async () => undefined,
      telegramUpdate: async () => undefined,
      bridgeMessage: async () => undefined,
      ...(overrides.inbound ?? {}),
    } as never,
  });
  const app = new Hono();
  app.route("/", routes);
  return app;
}

describe("delivery routes contract", () => {
  test("members cannot create company channels", async () => {
    const app = authenticated({ role: "member" });
    for (const [path, payload] of [
      [
        "/whatsapp/personal/start",
        {
          channelId: "channel",
          agentId: "bot",
          mode: "company",
          riskAccepted: true,
        },
      ],
      [
        "/telegram/connect",
        {
          channelId: "channel",
          agentId: "bot",
          mode: "company",
          botToken: "x".repeat(30),
        },
      ],
      ["/whatsapp-cloud/connect", {}],
    ] as const) {
      const response = await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "delivery_admin_required",
      });
    }
  });
  test("risk refusal exposes its approved code and 422", async () => {
    const app = authenticated({
      accounts: {
        startWhatsApp: async () => {
          throw new DeliveryRefusedError(
            "Confirme o aviso de risco antes de ligar.",
            "delivery_risk_ack_required",
          );
        },
      },
    });
    const response = await app.request("/whatsapp/personal/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channelId: "channel",
        agentId: "bot",
        mode: "company",
      }),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "delivery_risk_ack_required",
    });
  });
  test("invalid Telegram token returns the approved code", async () => {
    const app = authenticated({
      accounts: {
        connectTelegram: async () => {
          throw new DeliveryProviderError("Telegram", "token_invalid");
        },
      },
    });
    const response = await app.request("/telegram/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channelId: "channel",
        agentId: "bot",
        botToken: "x".repeat(30),
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "telegram_token_invalid",
    });
  });
  test("invalid Cloud token returns the approved code", async () => {
    const app = authenticated({
      accounts: {
        connectCloud: async () => {
          throw new DeliveryProviderError("WhatsAppCloud", "TOKEN_INVALID");
        },
      },
    });
    const response = await app.request("/whatsapp-cloud/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channelId: "channel",
        agentId: "bot",
        phoneNumberId: "123",
        wabaId: "456",
        accessToken: "test-token-123",
        appSecret: "test-secret-123",
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "whatsapp_cloud_token_invalid",
    });
  });
  test("templates cannot be configured for non-Cloud accounts", async () => {
    for (const transport of ["whatsapp", "telegram"] as const) {
      let updated = false;
      const app = authenticated({
        store: {
          account: async () => account({ transport }),
          updateAccount: async () => {
            updated = true;
          },
        },
      });
      const response = await app.request("/accounts/da_1/templates", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templates: [{ name: "welcome", language: "pt_BR" }],
        }),
      });
      expect(response.status).not.toBe(200);
      expect(updated).toBe(false);
    }
  });
  test("GET /api/delivery lists accounts and what the screen may offer", async () => {
    const app = authenticated();
    const response = await app.request("/");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      accounts: Array<{ id: string; maskedExternalId: string }>;
      available: Record<string, boolean>;
    };
    expect(body.accounts[0]).toMatchObject({
      id: "da_1",
      maskedExternalId: "****ne-1",
    });
    expect(body.available).toMatchObject({
      whatsappPersonal: true,
      whatsappCloud: true,
      telegram: true,
    });
  });

  test("personal WhatsApp returns the QR and the link command", async () => {
    const app = authenticated();
    const response = await app.request("/whatsapp/personal/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelId: "channel", agentId: "bot" }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      pairing: { kind: "qr", value: "qr-value" },
      linkCommand: "link code",
    });
  });

  test("Cloud connect returns the webhook URL and the verify token once", async () => {
    const app = authenticated();
    const response = await app.request("/whatsapp-cloud/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channelId: "channel",
        agentId: "bot",
        phoneNumberId: "phone-1",
        wabaId: "waba-1",
        accessToken: "access-token",
        appSecret: "app-secret",
      }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      verifyToken: "verify",
      webhookUrl: expect.stringContaining("/whatsapp-cloud/da_1"),
    });
  });

  test("a Cloud webhook verifies the signature and hands every message to the inbound handler", async () => {
    const handled: unknown[] = [];
    const app = webhooks({
      inbound: {
        cloudMessage: async (_account: unknown, message: unknown) => {
          handled.push(message);
        },
      },
    });
    const body = JSON.stringify({
      entry: [
        {
          id: "waba",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "phone-1" },
                contacts: [
                  { profile: { name: "Ana" }, wa_id: "5551999999999" },
                ],
                messages: [
                  {
                    from: "5551999999999",
                    id: "wamid.1",
                    type: "text",
                    text: { body: "oi" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const signature = `sha256=${createHmac("sha256", "app-secret").update(body).digest("hex")}`;
    const response = await app.request("/whatsapp-cloud/da_1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signature,
      },
      body,
    });
    expect(response.status).toBe(200);
    expect(handled).toHaveLength(1);
    expect((handled[0] as { wamid: string }).wamid).toBe("wamid.1");
  });

  test("a Cloud webhook with a bad signature is refused before the handler", async () => {
    let called = false;
    const app = webhooks({
      inbound: {
        cloudMessage: async () => {
          called = true;
        },
      },
    });
    const response = await app.request("/whatsapp-cloud/da_1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": "sha256=00",
      },
      body: "{}",
    });
    expect(response.status).toBe(401);
    expect(called).toBe(false);
  });

  test("the Telegram webhook checks its secret and hands the update over", async () => {
    const handled: unknown[] = [];
    const app = webhooks({
      account: account({ transport: "telegram", externalId: "123" }),
      inbound: {
        telegramUpdate: async (_account: unknown, update: unknown) => {
          handled.push(update);
        },
      },
    });
    const response = await app.request("/telegram/da_1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": "telegram-secret",
      },
      body: JSON.stringify({
        update_id: 10,
        message: {
          text: "oi",
          chat: { id: 42, type: "private" },
          from: { id: 42, is_bot: false, first_name: "Ana" },
        },
      }),
    });
    expect(response.status).toBe(200);
    expect(handled).toHaveLength(1);
    expect((handled[0] as { chatId: string }).chatId).toBe("42");
  });
});
