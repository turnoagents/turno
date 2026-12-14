import { randomUUID } from "node:crypto";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppVariables } from "../auth/guards";
import type { AccountService } from "./accounts";
import type { InboundHandler } from "./inbound";
import { createOpenTagTransport, type OpenTagTransport } from "./opentag";
import {
  handleOpenTagRun,
  type OpenTagAgentDeps,
  type PairedApprovals,
} from "./opentag-agent";
import type { ExternalProvisioner } from "./provisioning";
import { createExpoPushTransport } from "./push";
import type { DeliveryRouter } from "./router";
import type { DeliveryStore } from "./store";
import { parseTelegramUpdate, verifyTelegramSecret } from "./telegram";
import {
  createTwilioTransport,
  smsOptKeyword,
  type TwilioTransport,
  verifyTwilioRequest,
} from "./twilio";
import {
  type DeliveryAccount,
  DeliveryNotFoundError,
  DeliveryProviderError,
  DeliveryRefusedError,
  type DeliveryScope,
} from "./types";
import { WHATSAPP_AGENT_MAX_ACCOUNTS_PER_USER } from "./whatsapp-agent";
import { parseCloudWebhook, verifyCloudSignature } from "./whatsapp-cloud";
export type DeliveryScopeResolver = (
  owner: string,
  channelId: string,
  agentId: string,
) => Promise<DeliveryScope | null>;
const targetSchema = z.strictObject({
  channelId: z.string().min(1),
  agentId: z.string().min(1),
});
async function ownedScope(
  resolve: DeliveryScopeResolver,
  owner: string,
  target: { channelId: string; agentId: string },
) {
  const scope = await resolve(owner, target.channelId, target.agentId);
  if (
    !scope ||
    scope.ownerUserId !== owner ||
    scope.channelId !== target.channelId ||
    scope.agentId !== target.agentId
  )
    throw new DeliveryRefusedError(
      "Choose an accessible Bot in your conversation.",
    );
  return scope;
}
function errorRoutes<E extends { Variables: AppVariables }>(routes: Hono<E>) {
  routes.onError((error, context) => {
    if (error instanceof DeliveryNotFoundError)
      return context.json({ error: error.message }, 404);
    if (error instanceof DeliveryRefusedError && error.code)
      return context.json(
        { error: error.message, code: error.code },
        error.status,
      );
    if (
      error instanceof DeliveryRefusedError ||
      error instanceof z.ZodError ||
      error instanceof SyntaxError
    )
      return context.json(
        {
          error:
            error instanceof DeliveryRefusedError
              ? error.message
              : "Supply a valid request.",
        },
        400,
      );
    if (error instanceof DeliveryProviderError)
      return context.json(
        error.provider === "Telegram" && error.code === "token_invalid"
          ? {
              error:
                "O Telegram não aceitou esse token. Copie de novo do BotFather.",
              code: "telegram_token_invalid",
            }
          : error.provider === "WhatsAppCloud" && error.code === "TOKEN_INVALID"
            ? {
                error:
                  "A Meta não aceitou o token. Confira se ele é permanente.",
                code: "whatsapp_cloud_token_invalid",
              }
            : error.provider === "WhatsAppAgent" &&
                error.code === "token_invalid"
              ? {
                  error:
                    "A Meta não aceitou essa chave de API. Confira a chave nas configurações do agente no WhatsApp.",
                  code: "whatsapp_agent_token_invalid",
                }
              : { error: error.message, code: error.code },
        error.uncertain ? 502 : 400,
      );
    console.error(
      JSON.stringify({ type: "delivery-route-error", errorType: error.name }),
    );
    return context.json({ error: "Delivery is unavailable. Try again." }, 503);
  });
}
/** The connection as the list and the admin's screen show it: nothing secret, no token. */
function connectionView(account: DeliveryAccount) {
  return {
    id: account.id,
    transport: account.transport,
    mode: account.mode,
    label: account.label,
    maskedExternalId: account.externalId
      ? `****${account.externalId.slice(-4)}`
      : null,
    status: account.status,
    errorCode: account.lastErrorCode,
    lastErrorAt: account.lastErrorAt,
  };
}
function stringOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
function riskAcceptedBy(account: DeliveryAccount): string | null {
  return stringOf(account.config.riskAcceptedBy);
}
/** The customer's link, only for a Cloud number the check has read. Nothing else has a number to link to. */
function waLinkOf(account: DeliveryAccount): string | null {
  const digits = (stringOf(account.config.displayPhoneNumber) ?? "").replace(
    /\D/g,
    "",
  );
  return account.transport === "whatsapp_cloud" && digits
    ? `https://wa.me/${digits}`
    : null;
}
/** A page size from the query: a number between 1 and 200, the fallback when the query is not one. */
function clampLimit(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed)
    ? Math.min(Math.max(parsed, 1), 200)
    : fallback;
}

export function createDeliveryRoutes(deps: {
  store: DeliveryStore;
  router: Pick<DeliveryRouter, "receiveNative">;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  scopeFor: DeliveryScopeResolver;
  listConversations(
    owner: string,
    cursor?: string,
  ): Promise<{ channels: unknown[]; nextCursor: string | null }>;
  history(scope: DeliveryScope): Promise<unknown>;
  /** The OpenTag pairing. Named `slack` for the existing assembly; it serves Slack and Teams. */
  slack?: OpenTagTransport;
  twilio?: TwilioTransport;
  pushProjectId?: string;
  /** Whether this installation has a public address, which a Cloud or Telegram webhook needs. */
  publicUrl?: boolean;
  /** The WhatsApp/Telegram account flows; absent on a deployment without the bridge/runtime. */
  accounts?: AccountService;
  /** What the screen may offer. */
  available?: {
    whatsappPersonal?: boolean;
    whatsappCloud?: boolean;
    whatsappAgent?: boolean;
    telegram?: boolean;
  };
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser, bodyLimit({ maxSize: 64 * 1024 }));
  errorRoutes(routes);
  // The company's screens: the administrator sees every company connection, its failures and its
  // customers. A member never does, and the Solo gate refuses these paths as well (workspace-mode-gate).
  const adminRefused = (c: Context<{ Variables: AppVariables }>) =>
    c.json(
      {
        error: "Only an administrator can see the company's connections.",
        code: "delivery_admin_required",
      },
      403,
    );
  routes.get("/admin/accounts", async (c) => {
    if (c.var.actor.role !== "admin") return adminRefused(c);
    const accounts = await deps.store.companyAccounts();
    const people = [
      ...new Set(
        accounts.flatMap((account) => [
          account.ownerUserId,
          riskAcceptedBy(account),
        ]),
      ),
    ].filter((id): id is string => typeof id === "string" && id.length > 0);
    const names = await deps.store.userNames(people);
    // Named by the server: a number another administrator connected may answer through a Bot the
    // reader does not have in their own list.
    const bots = new Map(
      await Promise.all(
        [...new Set(accounts.flatMap((account) => account.agentId ?? []))].map(
          async (id) =>
            [id, (await deps.store.botIdentity(id))?.name ?? null] as const,
        ),
      ),
    );
    return c.json({
      accounts: accounts.map((account) => {
        const acceptedBy = riskAcceptedBy(account);
        return {
          ...connectionView(account),
          ownerUserId: account.ownerUserId,
          ownerId: account.ownerUserId,
          ownerName: names.get(account.ownerUserId) ?? null,
          agentId: account.agentId,
          agentName: account.agentId
            ? (bots.get(account.agentId) ?? null)
            : null,
          riskAcceptedAt: stringOf(account.config.riskAcceptedAt),
          riskAcceptedByName: acceptedBy
            ? (names.get(acceptedBy) ?? null)
            : null,
          waLink: waLinkOf(account),
        };
      }),
    });
  });
  routes.get("/admin/failures", async (c) => {
    if (c.var.actor.role !== "admin") return adminRefused(c);
    return c.json({
      failures: await deps.store.companyFailures(
        clampLimit(c.req.query("limit"), 50),
      ),
    });
  });
  routes.get("/admin/clients", async (c) => {
    if (c.var.actor.role !== "admin") return adminRefused(c);
    const rows = await deps.store.companyClients(
      clampLimit(c.req.query("limit"), 100),
    );
    return c.json({
      clients: rows.map((row) => ({
        id: row.id,
        accountId: row.accountId,
        transport: row.transport,
        accountLabel: row.accountLabel,
        contactName: row.contactName,
        lastInboundAt: row.lastInboundAt
          ? row.lastInboundAt.toISOString()
          : null,
        // The Cloud API answers free text for 24 hours after the customer's last message, then only a template.
        windowEndsAt:
          row.transport === "whatsapp_cloud" && row.lastInboundAt
            ? new Date(
                row.lastInboundAt.getTime() + 24 * 3600_000,
              ).toISOString()
            : null,
      })),
    });
  });
  routes.get("/", async (c) =>
    c.json({
      bindings: await deps.store.listBindings(c.var.actor.id),
      accounts: (await deps.store.accountsFor(c.var.actor.id)).map(
        (account) => ({
          id: account.id,
          transport: account.transport,
          mode: account.mode,
          label: account.label,
          maskedExternalId: account.externalId
            ? `****${account.externalId.slice(-4)}`
            : null,
          status: account.status,
          errorCode: account.lastErrorCode,
          lastErrorAt: account.lastErrorAt,
        }),
      ),
      devices: (await deps.store.devices(c.var.actor.id)).map(
        ({ token: _token, ...device }) => device,
      ),
      deliveries: await deps.store.history(c.var.actor.id),
      available: {
        slack: Boolean(deps.slack),
        teams: Boolean(deps.slack),
        sms: Boolean(deps.twilio),
        push: Boolean(deps.pushProjectId),
        whatsappPersonal: deps.available?.whatsappPersonal === true,
        whatsappCloud: deps.available?.whatsappCloud === true,
        whatsappAgent: deps.available?.whatsappAgent === true,
        telegram: deps.available?.telegram === true,
        publicUrl: deps.publicUrl === true,
      },
    }),
  );
  routes.delete("/bindings/:id", async (c) => {
    await deps.store.removeBinding(c.var.actor.id, c.req.param("id"));
    return c.body(null, 204);
  });
  /**
   * Link a Slack or Teams identity through OpenTag. The one-time code is the challenge id; the person
   * sends `link <code>` to the OpenTag app, and OpenTag's authenticated sender becomes the binding.
   * `/slack/start` is kept as the Slack spelling of the same call.
   */
  const startChatLink = async (
    c: Context<{ Variables: AppVariables }>,
    fixed?: "slack" | "teams",
  ) => {
    if (!deps.slack)
      throw new DeliveryRefusedError(
        "Slack and Teams are not paired with OpenTag on this deployment.",
      );
    const input = targetSchema
      .extend({ platform: z.enum(["slack", "teams"]).optional() })
      .parse(await c.req.json());
    const platform = fixed ?? input.platform ?? "slack";
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, input);
    const code = await deps.store.challenge(scope, platform, null);
    return c.json({
      platform,
      code,
      command: `link ${code}`,
      expiresInMinutes: 10,
    });
  };
  routes.post("/opentag/start", (c) => startChatLink(c));
  routes.post("/slack/start", (c) => startChatLink(c, "slack"));
  routes.post("/teams/start", (c) => startChatLink(c, "teams"));
  routes.post("/sms/start", async (c) => {
    if (!deps.twilio)
      throw new DeliveryRefusedError(
        "SMS is not configured on this deployment.",
      );
    const target = targetSchema
      .extend({ phone: z.string().regex(/^\+[1-9]\d{7,14}$/) })
      .parse(await c.req.json());
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, target);
    await deps.twilio.startVerification(target.phone);
    return c.json({
      challengeId: await deps.store.challenge(scope, "sms", target.phone),
    });
  });
  routes.post("/sms/confirm", async (c) => {
    if (!deps.twilio)
      throw new DeliveryRefusedError(
        "SMS is not configured on this deployment.",
      );
    const input = z
      .strictObject({
        challengeId: z.string().uuid(),
        code: z.string().regex(/^\d{4,10}$/),
      })
      .parse(await c.req.json());
    const challenge = await deps.store.readChallenge(
      input.challengeId,
      c.var.actor.id,
    );
    if (challenge?.transport !== "sms" || !challenge.address)
      throw new DeliveryRefusedError(
        "This phone verification expired or was already used.",
      );
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, challenge);
    if (scope.threadId !== challenge.threadId)
      throw new DeliveryRefusedError(
        "The conversation changed. Start verification again.",
      );
    if (!(await deps.twilio.checkVerification(challenge.address, input.code)))
      throw new DeliveryRefusedError("The verification code was not approved.");
    if (!(await deps.store.consumeChallenge(challenge.id, c.var.actor.id)))
      throw new DeliveryRefusedError(
        "This phone verification was already used.",
      );
    return c.json(
      {
        binding: await deps.store.bind({
          ...scope,
          transport: "sms",
          identity: challenge.address,
          realm: deps.twilio.config.accountSid,
          address: challenge.address,
        }),
      },
      201,
    );
  });
  const accountOf = async (owner: string, id: string) => {
    const account = await deps.store.account(id);
    if (!account || account.ownerUserId !== owner)
      throw new DeliveryNotFoundError("Connection not found.");
    return account;
  };
  routes.get("/telegram/:accountId/status", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "Telegram is not configured on this deployment.",
      );
    const account = await accountOf(c.var.actor.id, c.req.param("accountId"));
    return c.json(await deps.accounts.telegramStatus(account.id));
  });
  routes.post("/whatsapp/personal/start", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "WhatsApp is not configured on this deployment.",
      );
    const input = targetSchema
      .extend({
        mode: z.enum(["personal", "company"]).default("personal"),
        riskAccepted: z.boolean().optional(),
      })
      .parse(await c.req.json());
    if (input.mode === "company" && c.var.actor.role !== "admin")
      return c.json(
        {
          error: "Só administradores podem conectar canais da empresa.",
          code: "delivery_admin_required",
        },
        403,
      );
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, input);
    return c.json(
      await deps.accounts.startWhatsApp({
        scope,
        mode: input.mode,
        ...(input.riskAccepted !== undefined
          ? { riskAccepted: input.riskAccepted }
          : {}),
      }),
      201,
    );
  });
  routes.get("/whatsapp/personal/:accountId/status", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "WhatsApp is not configured on this deployment.",
      );
    const account = await accountOf(c.var.actor.id, c.req.param("accountId"));
    return c.json(await deps.accounts.personalStatus(account.id));
  });
  routes.post("/whatsapp-cloud/connect", async (c) => {
    if (c.var.actor.role !== "admin")
      return c.json(
        {
          error: "Só administradores podem conectar canais da empresa.",
          code: "delivery_admin_required",
        },
        403,
      );
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "WhatsApp Cloud is not configured on this deployment.",
      );
    const input = targetSchema
      .extend({
        phoneNumberId: z.string().trim().min(1).max(64),
        wabaId: z.string().trim().min(1).max(64),
        accessToken: z.string().trim().min(10),
        appSecret: z.string().trim().min(10),
        verifyToken: z.string().trim().min(8).max(256).optional(),
        apiVersion: z
          .string()
          .regex(/^v\d+\.\d+$/)
          .optional(),
      })
      .parse(await c.req.json());
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, input);
    return c.json(
      await deps.accounts.connectCloud({
        ownerUserId: c.var.actor.id,
        agentId: scope.agentId,
        phoneNumberId: input.phoneNumberId,
        wabaId: input.wabaId,
        accessToken: input.accessToken,
        appSecret: input.appSecret,
        ...(input.verifyToken ? { verifyToken: input.verifyToken } : {}),
        ...(input.apiVersion ? { apiVersion: input.apiVersion } : {}),
      }),
      201,
    );
  });
  routes.post("/whatsapp-cloud/:accountId/check", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "WhatsApp Cloud is not configured on this deployment.",
      );
    await accountOf(c.var.actor.id, c.req.param("accountId"));
    return c.json(await deps.accounts.checkCloud(c.req.param("accountId")));
  });
  const whatsappAgentView = (account: DeliveryAccount) => ({
    id: account.id,
    agentId: account.agentId,
    label: account.label,
    status: account.status,
    errorCode: account.lastErrorCode,
    lastErrorAt: account.lastErrorAt,
    hasKey: Boolean(account.credentialId),
  });
  routes.get("/whatsapp-agent/accounts", async (c) => {
    const all = (await deps.store.accountsFor(c.var.actor.id)).filter(
      (account) => account.transport === "whatsapp_agent",
    );
    const activeCount = all.filter(
      (account) => account.status !== "disabled",
    ).length;
    return c.json({
      accounts: all.map(whatsappAgentView),
      activeCount,
      maxAccounts: WHATSAPP_AGENT_MAX_ACCOUNTS_PER_USER,
    });
  });
  routes.post("/whatsapp-agent/connect", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "WhatsApp Agent is not configured on this deployment.",
      );
    const input = targetSchema
      .extend({
        apiKey: z.string().trim().min(10).max(512),
        label: z.string().trim().min(1).max(80).optional(),
      })
      .parse(await c.req.json());
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, input);
    const { account } = await deps.accounts.connectWhatsAppAgent({
      scope,
      apiKey: input.apiKey,
      ...(input.label ? { label: input.label } : {}),
    });
    return c.json({ account: whatsappAgentView(account) }, 201);
  });
  routes.put("/whatsapp-agent/:accountId/key", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "WhatsApp Agent is not configured on this deployment.",
      );
    const account = await accountOf(c.var.actor.id, c.req.param("accountId"));
    if (account.transport !== "whatsapp_agent")
      throw new DeliveryNotFoundError("Connection not found.");
    const input = z
      .strictObject({ apiKey: z.string().trim().min(10).max(512) })
      .parse(await c.req.json());
    const updated = await deps.accounts.rotateWhatsAppAgentKey(
      account.id,
      input.apiKey,
    );
    return c.json({ account: whatsappAgentView(updated) });
  });
  routes.delete("/whatsapp-agent/:accountId", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "WhatsApp Agent is not configured on this deployment.",
      );
    const account = await accountOf(c.var.actor.id, c.req.param("accountId"));
    if (account.transport !== "whatsapp_agent")
      throw new DeliveryNotFoundError("Connection not found.");
    await deps.accounts.disconnectWhatsAppAgent(account.id);
    return c.body(null, 204);
  });
  routes.post("/telegram/connect", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "Telegram is not configured on this deployment.",
      );
    const input = targetSchema
      .extend({
        botToken: z.string().trim().min(20),
        mode: z.enum(["personal", "company"]).default("personal"),
        webhook: z.boolean().optional(),
      })
      .parse(await c.req.json());
    if (input.mode === "company" && c.var.actor.role !== "admin")
      return c.json(
        {
          error: "Só administradores podem conectar canais da empresa.",
          code: "delivery_admin_required",
        },
        403,
      );
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, input);
    return c.json(
      await deps.accounts.connectTelegram({
        ownerUserId: c.var.actor.id,
        agentId: scope.agentId,
        botToken: input.botToken,
        mode: input.mode,
        ...(input.webhook !== undefined ? { webhook: input.webhook } : {}),
        scope,
      }),
      201,
    );
  });
  routes.post("/telegram/:accountId/check", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "Telegram is not configured on this deployment.",
      );
    await accountOf(c.var.actor.id, c.req.param("accountId"));
    return c.json(await deps.accounts.checkTelegram(c.req.param("accountId")));
  });
  /**
   * Change who answers on a connected account. The same two checks as connecting it: the account is
   * the person's own, and the conversation and Bot are ones they can reach right now.
   */
  routes.put("/accounts/:accountId/target", async (c) => {
    const account = await accountOf(c.var.actor.id, c.req.param("accountId"));
    if (account.mode === "company" && c.var.actor.role !== "admin")
      return c.json(
        {
          error: "Só administradores podem conectar canais da empresa.",
          code: "delivery_admin_required",
        },
        403,
      );
    if (account.status !== "connected")
      throw new DeliveryRefusedError(
        "Finish connecting this account before choosing who answers.",
        "delivery_account_not_connected",
      );
    const input = targetSchema.parse(await c.req.json());
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, input);
    await deps.store.retargetAccount(account, scope);
    return c.json({ agentId: scope.agentId, channelId: scope.channelId });
  });
  routes.delete("/accounts/:accountId", async (c) => {
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "This connection is not configured on this deployment.",
      );
    await accountOf(c.var.actor.id, c.req.param("accountId"));
    await deps.accounts.remove(c.req.param("accountId"));
    return c.body(null, 204);
  });
  routes.post("/accounts/:accountId/risk-accept", async (c) => {
    if (c.var.actor.role !== "admin")
      return c.json(
        {
          error: "Só administradores podem conectar canais da empresa.",
          code: "delivery_admin_required",
        },
        403,
      );
    if (!deps.accounts)
      throw new DeliveryRefusedError(
        "This connection is not configured on this deployment.",
      );
    await accountOf(c.var.actor.id, c.req.param("accountId"));
    const input = z
      .strictObject({ accepted: z.literal(true) })
      .parse(await c.req.json());
    const account = await deps.accounts.acceptRisk(
      c.req.param("accountId"),
      c.var.actor.id,
    );
    return c.json({
      accepted: input.accepted,
      riskAcceptedAt: account.config.riskAcceptedAt ?? null,
    });
  });
  routes.put("/accounts/:accountId/templates", async (c) => {
    if (c.var.actor.role !== "admin")
      return c.json(
        {
          error: "Só administradores podem conectar canais da empresa.",
          code: "delivery_admin_required",
        },
        403,
      );
    const account = await accountOf(c.var.actor.id, c.req.param("accountId"));
    if (account.transport !== "whatsapp_cloud")
      throw new DeliveryRefusedError(
        "Approved templates apply to the official WhatsApp API.",
      );
    const input = z
      .strictObject({
        templates: z
          .array(
            z.strictObject({
              name: z.string().trim().min(1).max(512),
              language: z.string().trim().min(2).max(16),
            }),
          )
          .max(100),
      })
      .parse(await c.req.json());
    const updated = await deps.store.updateAccount(account.id, {
      config: { ...account.config, approvedTemplates: input.templates },
    });
    return c.json({
      templates: Array.isArray(updated?.config.approvedTemplates)
        ? updated.config.approvedTemplates
        : [],
    });
  });
  routes.post("/devices", async (c) => {
    if (!deps.pushProjectId)
      throw new DeliveryRefusedError(
        "Native push is not configured on this deployment.",
      );
    const input = z
      .strictObject({
        id: z.string().uuid(),
        token: z.string().regex(/^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/),
        projectId: z.string().uuid(),
        platform: z.enum(["ios", "android"]),
      })
      .parse(await c.req.json());
    if (input.projectId !== deps.pushProjectId)
      throw new DeliveryRefusedError(
        "This device belongs to another push project.",
      );
    const device = await deps.store.registerDevice({
      ...input,
      ownerUserId: c.var.actor.id,
    });
    return c.json(
      { device: { id: device?.id, enabled: device?.enabled } },
      201,
    );
  });
  routes.delete("/devices/:id", async (c) => {
    await deps.store.removeDevice(c.var.actor.id, c.req.param("id"));
    return c.body(null, 204);
  });
  routes.get("/conversations", async (c) => {
    const page = await deps.listConversations(
      c.var.actor.id,
      c.req.query("cursor"),
    );
    return c.json({
      conversations: page.channels,
      nextCursor: page.nextCursor,
    });
  });
  routes.get("/conversations/:id/history", async (c) => {
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, {
      channelId: c.req.param("id"),
      agentId: z.string().min(1).parse(c.req.query("agentId")),
    });
    return c.json({ history: await deps.history(scope) });
  });
  routes.post("/conversations/:id/messages", async (c) => {
    const input = z
      .strictObject({
        agentId: z.string().min(1),
        text: z.string().trim().min(1).max(16_000),
        externalId: z.string().uuid().default(randomUUID),
      })
      .parse(await c.req.json());
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, {
      channelId: c.req.param("id"),
      agentId: input.agentId,
    });
    return c.json(
      await deps.router.receiveNative(scope, input.text, input.externalId),
      202,
    );
  });
  return routes;
}
export function createDeliveryWebhookRoutes(deps: {
  router: Pick<DeliveryRouter, "receive" | "converse" | "notify" | "smsOptOut">;
  store: Pick<
    DeliveryStore,
    | "readChallenge"
    | "consumeChallenge"
    | "bind"
    | "updateSmsStatus"
    | "findBinding"
    | "botIdentity"
    | "account"
    | "contact"
    | "upsertContactInbound"
    | "setContactOptOut"
  >;
  scopeFor: DeliveryScopeResolver;
  /** WhatsApp/Telegram account flows; absent on a deployment without them. */
  accounts?: AccountService;
  /** Cloud/Telegram/Baileys inbound, shared with the pollers. */
  inbound?: InboundHandler;
  /** Company first inbound: one Turno channel per customer. */
  provisionExternal?: ExternalProvisioner;
  /** The OpenTag pairing. Named `slack` for the existing assembly; it serves Slack and Teams. */
  slack?: OpenTagTransport;
  twilio?: TwilioTransport;
  /** Lets a Slack/Teams card decide an approval and a chat reply answer a Bot's question. */
  approvals?: PairedApprovals;
  /** Test seam; production uses the responsibilities lane's `ingestSlackEvent`. */
  ingestSlack?: OpenTagAgentDeps["ingestSlack"];
  /** Redeems OpenBot linked-account codes sent to the Slack app in a DM; cancels one posted in a channel. */
  identity?: OpenTagAgentDeps["identity"];
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  // A paired chat run carries its conversation's history, so it gets a larger envelope.
  const provider = bodyLimit({ maxSize: 256 * 1024 });
  const agentRun = bodyLimit({ maxSize: 4 * 1024 * 1024 });
  routes.use("*", (c, next) =>
    c.req.path.endsWith("/opentag/agent")
      ? agentRun(c, next)
      : provider(c, next),
  );
  errorRoutes(routes);
  if (deps.accounts) {
    routes.get("/whatsapp-cloud/:accountId", async (c) => {
      const account = await deps.store.account(c.req.param("accountId"));
      if (account?.transport !== "whatsapp_cloud")
        return c.text("not found", 404);
      const secret = await deps.accounts?.secretOf(account);
      if (!secret?.verifyToken) return c.text("not configured", 503);
      if (
        c.req.query("hub.mode") !== "subscribe" ||
        !verifyTelegramSecret(
          c.req.query("hub.verify_token") ?? null,
          secret.verifyToken,
        ) ||
        !c.req.query("hub.challenge")
      )
        return c.text("forbidden", 403);
      return c.text(c.req.query("hub.challenge") ?? "");
    });
    routes.post("/whatsapp-cloud/:accountId", async (c) => {
      const account = await deps.store.account(c.req.param("accountId"));
      if (account?.transport !== "whatsapp_cloud")
        return c.json({ error: "not found" }, 404);
      const secret = await deps.accounts?.secretOf(account);
      const raw = await c.req.text();
      if (
        !secret?.appSecret ||
        !verifyCloudSignature({
          rawBody: raw,
          signature: c.req.header("x-hub-signature-256") ?? null,
          appSecret: secret.appSecret,
        })
      )
        return c.json({ error: "invalid signature" }, 401);
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        return c.json({ error: "invalid json" }, 400);
      }
      const parsed = parseCloudWebhook(payload);
      if (parsed.phoneNumberId && parsed.phoneNumberId !== account.externalId)
        return c.json({ error: "unrecognised destination" }, 403);
      if (deps.inbound)
        for (const message of parsed.messages)
          await deps.inbound.cloudMessage(account, message);
      return c.json({ received: true });
    });
    routes.post("/telegram/:accountId", async (c) => {
      const account = await deps.store.account(c.req.param("accountId"));
      if (account?.transport !== "telegram")
        return c.json({ error: "not found" }, 404);
      const secret = await deps.accounts?.secretOf(account);
      if (
        !secret?.webhookSecret ||
        !verifyTelegramSecret(
          c.req.header("x-telegram-bot-api-secret-token") ?? null,
          secret.webhookSecret,
        )
      )
        return c.json({ error: "invalid secret" }, 401);
      let payload: unknown;
      try {
        payload = JSON.parse(await c.req.text());
      } catch {
        return c.json({ error: "invalid json" }, 400);
      }
      const update = parseTelegramUpdate(payload);
      if (update && !update.isBot && deps.inbound)
        await deps.inbound.telegramUpdate(account, update);
      return c.json({ ok: true });
    });
  }
  if (deps.slack) {
    const opentag = deps.slack;
    routes.post("/opentag/agent", (c) =>
      handleOpenTagRun(
        {
          opentag,
          router: deps.router,
          store: deps.store,
          scopeFor: deps.scopeFor,
          ...(deps.approvals ? { approvals: deps.approvals } : {}),
          ...(deps.ingestSlack ? { ingestSlack: deps.ingestSlack } : {}),
          ...(deps.identity ? { identity: deps.identity } : {}),
        },
        c.req.raw,
      ),
    );
  }
  if (deps.twilio) {
    const twilio = deps.twilio;
    async function signed(request: Request, url: string) {
      if (
        !request.headers
          .get("content-type")
          ?.startsWith("application/x-www-form-urlencoded")
      )
        throw new DeliveryRefusedError("Twilio must send form data.");
      const params = new URLSearchParams(await request.text());
      return verifyTwilioRequest({
        url,
        params,
        token: twilio.config.authToken,
        signature: request.headers.get("x-twilio-signature"),
      })
        ? params
        : null;
    }
    routes.post("/sms", async (c) => {
      const params = await signed(c.req.raw, twilio.config.webhookUrl);
      if (!params) return c.json({ error: "Invalid Twilio signature." }, 401);
      if (
        params.get("AccountSid") !== twilio.config.accountSid ||
        params.get("To") !== twilio.config.from
      )
        return c.json({ error: "Unrecognised Twilio destination." }, 403);
      const from = params.get("From"),
        id = params.get("MessageSid"),
        text = params.get("Body");
      // Twilio answers these keywords itself and blocks sends after STOP, so OpenBot records the
      // state, runs no turn and sends no second reply (Advanced Opt-Out guidance).
      const keyword = smsOptKeyword(params.get("OptOutType"), text);
      if (from && keyword) {
        if (keyword !== "HELP")
          await deps.router.smsOptOut(
            twilio.config.accountSid,
            from,
            keyword === "STOP",
          );
        return c.body("<Response/>", 200, { "content-type": "text/xml" });
      }
      if (from && id && text)
        await deps.router.receive({
          source: "sms",
          realm: twilio.config.accountSid,
          identity: from,
          externalId: id,
          text,
        });
      return c.body("<Response/>", 200, { "content-type": "text/xml" });
    });
    if (twilio.config.statusUrl)
      routes.post("/sms/status", async (c) => {
        const params = await signed(c.req.raw, twilio.config.statusUrl ?? "");
        if (!params) return c.json({ error: "Invalid Twilio signature." }, 401);
        if (params.get("AccountSid") !== twilio.config.accountSid)
          return c.json({ error: "Unrecognised account." }, 403);
        const id = params.get("MessageSid"),
          status = params.get("MessageStatus");
        if (
          id &&
          (status === "delivered" ||
            status === "sent" ||
            status === "failed" ||
            status === "undelivered")
        )
          await deps.store.updateSmsStatus(
            id,
            status === "undelivered" ? "failed" : status,
            params.get("ErrorCode"),
          );
        return c.body(null, 204);
      });
  }
  return routes;
}

/** Deployment secrets come from its environment/vault injection; never return this object to UI. */
export function configuredDeliveryProviders(
  publicBaseUrl: string,
  env: Record<string, string | undefined> = process.env,
) {
  // Provider signatures (Twilio) are computed over the URL the provider was given, which is the
  // public webhook base (a tunnel or ingress), not necessarily the sign-in origin.
  const webhookBase = env.DELIVERY_PUBLIC_URL?.trim() || publicBaseUrl;
  if (!/^https?:\/\//.test(webhookBase))
    throw new Error("DELIVERY_PUBLIC_URL must be an http(s) URL.");
  const base = new URL(webhookBase).origin;
  function configured(names: string[]) {
    if (!names.some((name) => env[name]?.trim())) return null;
    const missing = names.filter((name) => !env[name]?.trim());
    if (missing.length)
      throw new Error(
        `Delivery configuration is incomplete: ${missing.join(", ")}.`,
      );
    return names.map((name) => env[name]?.trim() ?? "");
  }
  const legacySlack = [
    "SLACK_CLIENT_ID",
    "SLACK_CLIENT_SECRET",
    "SLACK_BOT_TOKEN",
    "SLACK_TEAM_ID",
    "SLACK_SIGNING_SECRET",
  ].filter((name) => env[name]?.trim());
  if (legacySlack.length)
    throw new Error(
      `Direct Slack delivery was replaced by the OpenTag pairing. Unset ${legacySlack.join(", ")} and set OPENTAG_SHARED_SECRET (and OPENTAG_URL for proactive messages).`,
    );
  const opentagSecret = env.OPENTAG_SHARED_SECRET?.trim();
  const opentagUrl = env.OPENTAG_URL?.trim();
  const opentagIcon = env.OPENTAG_BOT_ICON_URL_TEMPLATE?.trim();
  if ((opentagUrl || opentagIcon) && !opentagSecret)
    throw new Error(
      "Delivery configuration is incomplete: OPENTAG_SHARED_SECRET.",
    );
  if (opentagSecret && opentagSecret.length < 32)
    throw new Error("OPENTAG_SHARED_SECRET must be at least 32 characters.");
  if (opentagUrl && !/^https?:\/\//.test(opentagUrl))
    throw new Error("OPENTAG_URL must be an http(s) URL.");
  if (opentagIcon && !opentagIcon.startsWith("https://"))
    throw new Error("OPENTAG_BOT_ICON_URL_TEMPLATE must be an https URL.");
  const opentag = opentagSecret
    ? createOpenTagTransport({
        secret: opentagSecret,
        ...(opentagUrl ? { url: opentagUrl } : {}),
        ...(opentagIcon ? { iconUrlTemplate: opentagIcon } : {}),
      })
    : undefined;
  const smsValues = configured([
    "TWILIO_ACCOUNT_SID",
    "TWILIO_AUTH_TOKEN",
    "TWILIO_VERIFY_SERVICE_SID",
    "TWILIO_FROM_NUMBER",
  ]);
  const pushProjectId = env.EXPO_PROJECT_ID?.trim();
  if (pushProjectId && !z.uuid().safeParse(pushProjectId).success)
    throw new Error(
      "EXPO_PROJECT_ID must be the native app's EAS project UUID.",
    );
  return {
    // Slack and Teams share the OpenTag pairing: inbound turns, cards and proactive delivery.
    slack: opentag,
    teams: opentag,
    sms: smsValues
      ? createTwilioTransport({
          accountSid: smsValues[0] ?? "",
          authToken: smsValues[1] ?? "",
          verifyServiceSid: smsValues[2] ?? "",
          from: smsValues[3] ?? "",
          webhookUrl: `${base}/api/delivery/webhooks/sms`,
          statusUrl: `${base}/api/delivery/webhooks/sms/status`,
        })
      : undefined,
    push: pushProjectId
      ? createExpoPushTransport({
          projectId: pushProjectId,
          accessToken: env.EXPO_ACCESS_TOKEN,
        })
      : undefined,
    pushProjectId,
  };
}
