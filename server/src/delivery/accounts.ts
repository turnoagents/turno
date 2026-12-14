/**
 * Connecting an outside account: the QR/code flow, the Meta credentials, the Telegram bot token,
 * and the lifecycle after that. The secrets go to the encrypted credential store; the account row
 * keeps only what the screen may show.
 *
 * The actual HTTP work lives in `whatsapp-cloud.ts`, `telegram.ts` and `whatsapp-bridge.ts`; this
 * module decides who owns the account, which Bot is responsible, and what a pairing returns.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import type { CredentialSecretReader, CredentialStore } from "../credentials";
import { decryptSecret, encryptSecret } from "../credentials";
import type { DeliveryStore } from "./store";
import { createTelegramTransport, type TelegramTransport } from "./telegram";
import type { DeliveryAccount, DeliveryMode, DeliveryScope } from "./types";
import { DeliveryRefusedError } from "./types";
import {
  createWhatsAppAgentTransport,
  WHATSAPP_AGENT_MAX_ACCOUNTS_PER_USER,
  type WhatsAppAgentTransport,
} from "./whatsapp-agent";
import type { WhatsAppBridgeSupervisor } from "./whatsapp-bridge";
import {
  createBridgeClient,
  createBridgeTextTransport,
} from "./whatsapp-bridge";
import { createWhatsAppCloudTransport } from "./whatsapp-cloud";

export type AccountPairing =
  | {
      kind: "qr";
      value: string;
      expiresAt: string | null;
    }
  | {
      kind: "code";
      command: string;
      expiresAt: string;
    };

export type AccountService = ReturnType<typeof createDeliveryAccountService>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function verifyToken(): string {
  return randomBytes(24).toString("base64url");
}

export function createDeliveryAccountService(deps: {
  store: DeliveryStore;
  credentials: CredentialStore & CredentialSecretReader;
  encryptionKey: string;
  sessionRoot: string;
  publicUrl: string;
  bridge: WhatsAppBridgeSupervisor;
  node: string;
  bridgeScript: string;
  cloudFetch?: typeof fetch;
  telegramFetch?: typeof fetch;
  whatsappAgentFetch?: typeof fetch;
  whatsappAgentBaseUrl?: string;
  whatsappAgentAllowedMediaHosts?: readonly string[];
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function secretOf(
    account: DeliveryAccount,
  ): Promise<Record<string, string>> {
    if (!account.credentialId)
      throw new DeliveryRefusedError("The connection has no credential.");
    const row = await deps.credentials.readSecret(account.credentialId);
    if (!row || row.revokedAt)
      throw new DeliveryRefusedError("The connection credential was revoked.");
    return JSON.parse(
      await decryptSecret(deps.encryptionKey, row.encryptedValue),
    ) as Record<string, string>;
  }

  async function saveCredential(
    account: DeliveryAccount,
    provider: "whatsapp_cloud" | "telegram" | "whatsapp_agent",
    payload: Record<string, string>,
    metadata: Record<string, unknown>,
  ): Promise<string> {
    const encryptedValue = await encryptSecret(
      deps.encryptionKey,
      JSON.stringify(payload),
    );
    const created = await deps.credentials.create({
      kind: "connector",
      provider,
      keyId: account.id,
      metadata: { transport: account.transport, ...metadata },
      encryptedValue,
    });
    await deps.store.updateAccount(account.id, { credentialId: created.id });
    return created.id;
  }

  async function startWhatsApp(input: {
    scope: DeliveryScope;
    mode: DeliveryMode;
    riskAccepted?: boolean;
  }): Promise<{
    account: DeliveryAccount;
    pairing: AccountPairing | null;
    linkCommand: string | null;
  }> {
    const existing = (
      await deps.store.accountsFor(input.scope.ownerUserId)
    ).find(
      (account) =>
        account.transport === "whatsapp" &&
        account.mode === input.mode &&
        account.status !== "disabled",
    );
    if (
      input.mode === "company" &&
      input.riskAccepted !== true &&
      !existing?.config.riskAcceptedAt
    )
      throw new DeliveryRefusedError(
        "Confirme o aviso de risco antes de ligar.",
        "delivery_risk_ack_required",
      );
    let account =
      existing ??
      (await deps.store.createAccount({
        ownerUserId: input.scope.ownerUserId,
        ownerType: input.mode === "personal" ? "person" : "company",
        agentId: input.scope.agentId,
        transport: "whatsapp",
        mode: input.mode,
        externalId: `wa_${randomUUID()}`,
        label:
          input.mode === "personal"
            ? "WhatsApp pessoal"
            : "WhatsApp da empresa",
        config:
          input.mode === "company" && input.riskAccepted === true
            ? {
                riskAcceptedAt: now().toISOString(),
                riskAcceptedBy: input.scope.ownerUserId,
              }
            : {},
        status: "pairing",
      }));
    if (
      input.mode === "company" &&
      input.riskAccepted === true &&
      !account.config.riskAcceptedAt
    ) {
      const updated = await deps.store.updateAccount(account.id, {
        config: {
          ...account.config,
          riskAcceptedAt: now().toISOString(),
          riskAcceptedBy: input.scope.ownerUserId,
        },
      });
      if (!updated)
        throw new DeliveryRefusedError(
          "Não consegui registrar o aceite de risco. Tente de novo.",
        );
      account = updated;
    }
    if (account.status === "action_required")
      await deps.store.setAccountStatus(account.id, "pairing", null);
    await mkdir(`${deps.sessionRoot}/${account.id}`, {
      recursive: true,
      mode: 0o700,
    });
    const tokenFile = `${deps.sessionRoot}/${account.id}/bridge-token`;
    const token = randomBytes(32).toString("base64url");
    await writeFile(tokenFile, token, { mode: 0o600 });
    await chmod(tokenFile, 0o600);
    const previousQr = deps.bridge.qr(account.id);
    if (previousQr && previousQr.expiresAt.getTime() <= now().getTime()) {
      deps.bridge.stop(account.id);
      deps.bridge.clearQr(account.id);
    }
    try {
      await deps.bridge.ensure(account.id);
    } catch {
      throw new DeliveryRefusedError(
        "Não consegui ligar o WhatsApp neste computador. Tente de novo.",
        "whatsapp_bridge_unavailable",
        503,
      );
    }
    let qr = deps.bridge.qr(account.id);
    for (let index = 0; index < 20 && !qr; index += 1) {
      await sleep(250);
      qr = deps.bridge.qr(account.id);
    }
    // Personal: the QR pairs the agent's number; the owner then sends `link <code>` from their
    // own number. Company: the QR is the company number; the first customer makes the channel.
    const qrPairing: AccountPairing | null = qr
      ? {
          kind: "qr",
          value: qr.value,
          expiresAt: qr.expiresAt.toISOString(),
        }
      : null;
    if (input.mode === "personal") {
      const code = await deps.store.challenge(
        input.scope,
        "whatsapp",
        null,
        account.id,
      );
      return {
        account: { ...account, status: "pairing" },
        pairing: qrPairing,
        linkCommand: `link ${code}`,
      };
    }
    return {
      account: { ...account, status: "pairing" },
      pairing: qrPairing,
      linkCommand: null,
    };
  }

  async function personalStatus(accountId: string) {
    const account = await deps.store.account(accountId);
    if (!account) throw new DeliveryRefusedError("Connection not found.");
    const qr = deps.bridge.qr(accountId);
    const open =
      account.status === "pairing"
        ? await deps.store.openChallengeFor(accountId, "whatsapp")
        : null;
    const expired =
      account.status === "pairing" &&
      !!qr &&
      qr.expiresAt.getTime() <= now().getTime();
    return {
      account,
      pairingErrorCode: expired ? "whatsapp_pairing_expired" : null,
      // The same `link <code>` the start returned, while its code is still open, so a reopened sheet resumes.
      linkCommand: open ? `link ${open.id}` : null,
      pairing:
        account.status === "pairing" && qr && !expired
          ? {
              kind: "qr" as const,
              value: qr.value,
              expiresAt: qr.expiresAt.toISOString(),
            }
          : null,
    };
  }

  async function connectCloud(input: {
    ownerUserId: string;
    agentId: string;
    phoneNumberId: string;
    wabaId: string;
    accessToken: string;
    appSecret: string;
    verifyToken?: string;
    apiVersion?: string;
  }): Promise<{
    account: DeliveryAccount;
    webhookUrl: string;
    verifyToken: string;
  }> {
    if (!deps.publicUrl)
      throw new DeliveryRefusedError(
        "The Cloud API needs a public HTTPS URL. On a desktop install, use a tunnel.",
      );
    const transport = createWhatsAppCloudTransport({
      phoneNumberId: input.phoneNumberId,
      accessToken: input.accessToken,
      apiVersion: input.apiVersion,
      fetch: deps.cloudFetch,
    });
    await transport.checkPhoneNumber();
    const token = input.verifyToken || verifyToken();
    const account = await deps.store.createAccount({
      ownerUserId: input.ownerUserId,
      ownerType: "company",
      agentId: input.agentId,
      transport: "whatsapp_cloud",
      mode: "company",
      externalId: input.phoneNumberId,
      label: "WhatsApp oficial",
      config: {
        wabaId: input.wabaId,
        apiVersion: input.apiVersion ?? "v20.0",
        approvedTemplates: [],
      },
      status: "connected",
    });
    await saveCredential(
      account,
      "whatsapp_cloud",
      {
        accessToken: input.accessToken,
        appSecret: input.appSecret,
        verifyToken: token,
      },
      { phoneNumberId: input.phoneNumberId, wabaId: input.wabaId },
    );
    return {
      account,
      webhookUrl: `${deps.publicUrl.replace(/\/$/, "")}/api/delivery/webhooks/whatsapp-cloud/${account.id}`,
      verifyToken: token,
    };
  }

  async function cloudTransport(account: DeliveryAccount) {
    const secret = await secretOf(account);
    return createWhatsAppCloudTransport({
      phoneNumberId: account.externalId,
      accessToken: secret.accessToken ?? "",
      apiVersion:
        typeof account.config.apiVersion === "string"
          ? account.config.apiVersion
          : undefined,
      fetch: deps.cloudFetch,
    });
  }

  async function checkCloud(accountId: string) {
    const account = await deps.store.account(accountId);
    if (account?.transport !== "whatsapp_cloud")
      throw new DeliveryRefusedError("Connection not found.");
    const transport = await cloudTransport(account);
    const check = await transport.checkPhoneNumber();
    if (check.displayPhoneNumber)
      await deps.store.updateAccount(account.id, {
        config: {
          ...account.config,
          displayPhoneNumber: check.displayPhoneNumber,
        },
      });
    await deps.store.setAccountStatus(account.id, "connected", null);
    return { account: { ...account, status: "connected" as const }, ...check };
  }

  async function connectTelegram(input: {
    ownerUserId: string;
    agentId: string;
    botToken: string;
    mode: DeliveryMode;
    webhook?: boolean;
    scope?: DeliveryScope;
  }): Promise<{
    account: DeliveryAccount;
    botUsername: string | null;
    pairing: AccountPairing | null;
    webhookUrl: string | null;
    secretToken: string | null;
  }> {
    const transport = createTelegramTransport({
      token: input.botToken,
      fetch: deps.telegramFetch,
    });
    const me = await transport.getMe();
    if (!me.id)
      throw new DeliveryRefusedError("Telegram did not identify the bot.");
    const account = await deps.store.createAccount({
      ownerUserId: input.ownerUserId,
      ownerType: input.mode === "personal" ? "person" : "company",
      agentId: input.agentId,
      transport: "telegram",
      mode: input.mode,
      externalId: me.id,
      label:
        input.mode === "personal" ? "Telegram pessoal" : "Telegram da empresa",
      config: {
        username: me.username,
        webhook: input.webhook === true,
      },
      status: "connected",
    });
    await saveCredential(
      account,
      "telegram",
      { token: input.botToken },
      {
        botId: me.id,
        username: me.username,
      },
    );
    let pairing: AccountPairing | null = null;
    if (input.mode === "personal" && input.scope) {
      const code = await deps.store.challenge(
        input.scope,
        "telegram",
        null,
        account.id,
      );
      pairing = {
        kind: "code",
        command: `/start ${code}`,
        expiresAt: new Date(now().getTime() + 10 * 60_000).toISOString(),
      };
    }
    let secretToken: string | null = null;
    let webhookUrl: string | null = null;
    if (input.webhook) {
      if (!deps.publicUrl)
        throw new DeliveryRefusedError(
          "Telegram webhooks need a public HTTPS URL; use polling instead.",
        );
      secretToken = randomBytes(24).toString("base64url");
      webhookUrl = `${deps.publicUrl.replace(/\/$/, "")}/api/delivery/webhooks/telegram/${account.id}`;
      await transport.setWebhook(webhookUrl, secretToken);
      const credential = await secretOf(account);
      await deps.credentials.updateSecret(
        account.credentialId as string,
        await encryptSecret(
          deps.encryptionKey,
          JSON.stringify({ ...credential, webhookSecret: secretToken }),
        ),
      );
    }
    return {
      account,
      botUsername: me.username,
      pairing,
      webhookUrl,
      secretToken,
    };
  }

  async function telegramTransport(
    account: DeliveryAccount,
  ): Promise<TelegramTransport> {
    const secret = await secretOf(account);
    return createTelegramTransport({
      token: secret.token ?? "",
      fetch: deps.telegramFetch,
    });
  }

  async function bridgeClient(account: DeliveryAccount) {
    const handle = await deps.bridge.ensure(account.id);
    return createBridgeClient({ baseUrl: handle.baseUrl, token: handle.token });
  }

  async function bridgeTransport(account: DeliveryAccount) {
    return createBridgeTextTransport(await bridgeClient(account));
  }

  async function checkTelegram(accountId: string) {
    const account = await deps.store.account(accountId);
    if (account?.transport !== "telegram")
      throw new DeliveryRefusedError("Connection not found.");
    const transport = await telegramTransport(account);
    const me = await transport.getMe();
    await deps.store.setAccountStatus(account.id, "connected", null);
    return { account: { ...account, status: "connected" as const }, ...me };
  }

  async function telegramStatus(accountId: string) {
    const account = await deps.store.account(accountId);
    if (account?.transport !== "telegram")
      throw new DeliveryRefusedError("Connection not found.");
    const open = await deps.store.openChallengeFor(accountId, "telegram");
    return {
      account,
      pairing: open
        ? {
            kind: "code" as const,
            command: `/start ${open.id}`,
            expiresAt: open.expiresAt.toISOString(),
          }
        : null,
    };
  }

  async function connectWhatsAppAgent(input: {
    scope: DeliveryScope;
    apiKey: string;
    label?: string;
  }): Promise<{ account: DeliveryAccount }> {
    const active = (
      await deps.store.accountsFor(input.scope.ownerUserId)
    ).filter(
      (account) =>
        account.transport === "whatsapp_agent" && account.status !== "disabled",
    );
    if (active.length >= WHATSAPP_AGENT_MAX_ACCOUNTS_PER_USER) {
      throw new DeliveryRefusedError(
        "Você atingiu o limite de 5 agentes conectados no WhatsApp.",
        "whatsapp_agent_limit_reached",
      );
    }
    const transport = createWhatsAppAgentTransport({
      apiKey: input.apiKey,
      ...(deps.whatsappAgentBaseUrl
        ? { baseUrl: deps.whatsappAgentBaseUrl }
        : {}),
      ...(deps.whatsappAgentFetch ? { fetch: deps.whatsappAgentFetch } : {}),
      ...(deps.whatsappAgentAllowedMediaHosts
        ? { extraAllowedHosts: deps.whatsappAgentAllowedMediaHosts }
        : {}),
    });
    const check = await transport.validateToken();
    const account = await deps.store.createAccount({
      ownerUserId: input.scope.ownerUserId,
      ownerType: "person",
      agentId: input.scope.agentId,
      transport: "whatsapp_agent",
      mode: "personal",
      externalId: check.agentId ?? `wa_agent_${randomUUID()}`,
      label: input.label?.trim() || "WhatsApp Agent",
      config: {
        channelId: input.scope.channelId,
        threadId: input.scope.threadId,
        ...(check.nextOffset !== null ? { nextOffset: check.nextOffset } : {}),
      },
      status: "connected",
    });
    const credentialId = await saveCredential(
      account,
      "whatsapp_agent",
      { apiKey: input.apiKey },
      { agentId: input.scope.agentId },
    );
    return { account: { ...account, credentialId } };
  }

  async function rotateWhatsAppAgentKey(
    accountId: string,
    apiKey: string,
  ): Promise<DeliveryAccount> {
    const account = await deps.store.account(accountId);
    if (account?.transport !== "whatsapp_agent")
      throw new DeliveryRefusedError("Connection not found.");
    const transport = createWhatsAppAgentTransport({
      apiKey,
      ...(deps.whatsappAgentBaseUrl
        ? { baseUrl: deps.whatsappAgentBaseUrl }
        : {}),
      ...(deps.whatsappAgentFetch ? { fetch: deps.whatsappAgentFetch } : {}),
      ...(deps.whatsappAgentAllowedMediaHosts
        ? { extraAllowedHosts: deps.whatsappAgentAllowedMediaHosts }
        : {}),
    });
    await transport.validateToken();
    const previousCredentialId = account.credentialId;
    const credentialId = await saveCredential(
      account,
      "whatsapp_agent",
      { apiKey },
      { agentId: account.agentId },
    );
    if (previousCredentialId && previousCredentialId !== credentialId) {
      try {
        await deps.credentials.revoke(previousCredentialId);
      } catch {
        // Previous credential may already be revoked.
      }
    }
    await deps.store.setAccountStatus(account.id, "connected", null);
    return {
      ...account,
      credentialId,
      status: "connected",
      lastErrorCode: null,
      lastErrorAt: null,
    };
  }

  async function disconnectWhatsAppAgent(accountId: string): Promise<void> {
    const account = await deps.store.account(accountId);
    if (account?.transport !== "whatsapp_agent")
      throw new DeliveryRefusedError("Connection not found.");
    if (account.credentialId) {
      try {
        await deps.credentials.revoke(account.credentialId);
      } catch {
        // Already revoked, or the row is gone.
      }
    }
    await deps.store.updateAccount(accountId, { credentialId: null });
    await deps.store.disableBindingsForAccount(accountId);
    await deps.store.setAccountStatus(accountId, "disabled", null);
  }

  async function whatsappAgentTransport(
    account: DeliveryAccount,
  ): Promise<WhatsAppAgentTransport> {
    const secret = await secretOf(account);
    return createWhatsAppAgentTransport({
      apiKey: secret.apiKey ?? "",
      ...(deps.whatsappAgentBaseUrl
        ? { baseUrl: deps.whatsappAgentBaseUrl }
        : {}),
      ...(deps.whatsappAgentFetch ? { fetch: deps.whatsappAgentFetch } : {}),
      ...(deps.whatsappAgentAllowedMediaHosts
        ? { extraAllowedHosts: deps.whatsappAgentAllowedMediaHosts }
        : {}),
    });
  }

  async function remove(accountId: string): Promise<void> {
    const account = await deps.store.account(accountId);
    if (!account) throw new DeliveryRefusedError("Connection not found.");
    if (account.transport === "whatsapp") deps.bridge.stop(accountId);
    if (account.credentialId) {
      try {
        await deps.credentials.revoke(account.credentialId);
      } catch {
        // Already revoked, or the row is gone; disabling the account is the visible outcome.
      }
    }
    if (account.transport === "whatsapp_agent") {
      await deps.store.updateAccount(accountId, { credentialId: null });
    }
    await deps.store.disableBindingsForAccount(accountId);
    await deps.store.setAccountStatus(accountId, "disabled", null);
  }

  async function acceptRisk(
    accountId: string,
    acceptedBy: string,
  ): Promise<DeliveryAccount> {
    const account = await deps.store.account(accountId);
    if (!account) throw new DeliveryRefusedError("Connection not found.");
    if (account.mode !== "company" || account.transport !== "whatsapp")
      throw new DeliveryRefusedError(
        "The risk warning applies to a company WhatsApp number.",
      );
    const updated = await deps.store.updateAccount(accountId, {
      config: {
        ...account.config,
        riskAcceptedAt: now().toISOString(),
        riskAcceptedBy: acceptedBy,
      },
    });
    if (!updated) throw new DeliveryRefusedError("Connection not found.");
    return updated;
  }

  return {
    startWhatsApp,
    personalStatus,
    telegramStatus,
    connectCloud,
    checkCloud,
    cloudTransport,
    connectTelegram,
    checkTelegram,
    telegramTransport,
    connectWhatsAppAgent,
    rotateWhatsAppAgentKey,
    disconnectWhatsAppAgent,
    whatsappAgentTransport,
    bridgeClient,
    bridgeTransport,
    remove,
    acceptRisk,
    secretOf,
  };
}
