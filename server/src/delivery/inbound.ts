/**
 * One place that turns an outside message into a delivery inbox row. The Cloud webhook, the
 * Telegram webhook/poller and the Baileys poller all call these functions, so a control word,
 * a first customer message or a pairing code behaves the same on every transport.
 *
 * The customer is never a Turno user: the company account's owner is the admin who connected it,
 * and the customer gets a channel of their own under that admin.
 */
import type { AccountService } from "./accounts";
import type { ExternalProvisioner } from "./provisioning";
import type { DeliveryStore } from "./store";
import { startCode, type TelegramUpdate } from "./telegram";
import type {
  DeliveryAccount,
  DeliveryBinding,
  DeliveryContact,
} from "./types";
import {
  isValidWhatsAppAgentUserId,
  type WhatsAppAgentDownloadedMedia,
  type WhatsAppAgentMessage,
  type WhatsAppAgentTransport,
} from "./whatsapp-agent";
import type { BridgeClient, BridgeMessage } from "./whatsapp-bridge";
import type { CloudMessage } from "./whatsapp-cloud";

type InboundStore = Pick<
  DeliveryStore,
  | "findBinding"
  | "bind"
  | "readChallenge"
  | "consumeChallenge"
  | "upsertContactInbound"
  | "setContactOptOut"
  | "contact"
> & {
  updateAccount?: DeliveryStore["updateAccount"];
};

export type InboundAndReceive = (input: {
  source: "whatsapp" | "whatsapp_cloud" | "whatsapp_agent" | "telegram";
  realm: string;
  identity: string;
  address: string;
  externalId: string;
  text: string;
  accountId: string;
  contactId: string;
}) => Promise<unknown>;

export type InboundHandler = ReturnType<typeof createInboundHandler>;

const STOP = new Set(["STOP", "SAIR", "PARAR", "CANCELAR", "DESCADASTRAR"]);
const START = new Set(["START", "VOLTAR", "CONTINUAR"]);

function optKeyword(text: string): "stop" | "start" | null {
  const word = text.trim().toUpperCase();
  if (STOP.has(word)) return "stop";
  if (START.has(word)) return "start";
  return null;
}

export function createInboundHandler(input: {
  store: InboundStore;
  receive: InboundAndReceive;
  accounts: AccountService;
  provisionExternal?: ExternalProvisioner;
  /** Checked afresh for company traffic; omitted on deployments without workspace modes. */
  companyAllowed?: () => Promise<boolean>;
}) {
  async function touch(
    account: DeliveryAccount,
    address: string,
    displayName: string | null,
    verified: boolean,
  ): Promise<DeliveryContact> {
    return input.store.upsertContactInbound({
      accountId: account.id,
      ownerUserId: account.ownerUserId,
      address,
      displayName,
      verified,
    });
  }

  async function bindingFor(
    account: DeliveryAccount,
    address: string,
    contact: DeliveryContact,
  ): Promise<DeliveryBinding | null> {
    const existing = await input.store.findBinding(
      account.transport,
      account.externalId,
      address,
      address,
    );
    if (existing) return existing;
    if (account.mode !== "company" || !input.provisionExternal) return null;
    return input.provisionExternal({ account, contact });
  }

  // Preserve an opt-out during a company pause without sending a confirmation or starting a turn.
  async function pausedCompany(
    account: DeliveryAccount,
    address: string,
    name: string | null,
    text: string,
  ) {
    if (
      account.mode !== "company" ||
      !input.companyAllowed ||
      (await input.companyAllowed())
    )
      return false;
    if (optKeyword(text) === "stop") {
      await touch(account, address, name, true);
      await input.store.setContactOptOut(account.id, address, true);
    }
    return true;
  }

  async function stopOrStart(
    account: DeliveryAccount,
    contact: DeliveryContact,
    text: string,
    reply: (text: string) => Promise<unknown>,
  ): Promise<boolean> {
    const keyword = optKeyword(text);
    if (!keyword) return false;
    await input.store.setContactOptOut(
      account.id,
      contact.address,
      keyword === "stop",
    );
    if (keyword === "stop")
      await reply(
        "Você não receberá mais mensagens. Envie START para voltar a falar comigo.",
      ).catch(() => undefined);
    return true;
  }

  async function cloudMessage(
    account: DeliveryAccount,
    message: CloudMessage,
  ): Promise<void> {
    const address = `+${message.from.replace(/^\+/, "")}`;
    if (
      await pausedCompany(account, address, message.displayName, message.text)
    )
      return;
    let contact = await touch(
      account,
      address,
      message.displayName,
      account.mode === "company",
    );
    if (
      await stopOrStart(account, contact, message.text, async (text) => {
        const transport = await input.accounts.cloudTransport(account);
        await transport.send({
          id: `opt-${message.wamid}`,
          address,
          text,
        });
      })
    )
      return;
    const binding = await bindingFor(account, address, contact);
    if (!binding) return; // Personal: an unknown number gets silence.
    contact = await touch(account, address, message.displayName, true);
    await input.receive({
      source: "whatsapp_cloud",
      realm: account.externalId,
      identity: address,
      address,
      externalId: message.wamid,
      text: message.text || "[mídia recebida]",
      accountId: account.id,
      contactId: contact.id,
    });
  }

  async function telegramUpdate(
    account: DeliveryAccount,
    update: TelegramUpdate,
  ): Promise<void> {
    if (update.isBot) return;
    const address = update.chatId;
    if (await pausedCompany(account, address, update.displayName, update.text))
      return;
    const code = startCode(update.text);
    if (code !== null && account.mode === "personal") {
      const challenge = await input.store.readChallenge(
        code,
        account.ownerUserId,
      );
      if (
        !challenge ||
        challenge.accountId !== account.id ||
        challenge.transport !== "telegram"
      )
        return;
      await input.store.consumeChallenge(code, account.ownerUserId);
      const contact = await touch(account, address, update.displayName, true);
      await input.store.bind({
        ownerUserId: challenge.ownerUserId,
        channelId: challenge.channelId,
        agentId: challenge.agentId,
        threadId: challenge.threadId,
        transport: "telegram",
        identity: address,
        realm: account.externalId,
        address,
        accountId: account.id,
        audience: "owner",
      });
      const transport = await input.accounts.telegramTransport(account);
      await transport
        .send({
          id: `pair-${update.updateId}`,
          address,
          text: "Conectado ao Turno.",
        })
        .catch(() => undefined);
      if (!contact) return;
      return;
    }
    let contact = await touch(
      account,
      address,
      update.displayName,
      account.mode === "company",
    );
    const transport = await input.accounts.telegramTransport(account);
    if (
      await stopOrStart(account, contact, update.text, (text) =>
        transport.send({
          id: `opt-${update.updateId}`,
          address,
          text,
        }),
      )
    )
      return;
    const binding = await bindingFor(account, address, contact);
    if (!binding) return; // Personal: an unknown chat gets silence.
    contact = await touch(account, address, update.displayName, true);
    await input.receive({
      source: "telegram",
      realm: account.externalId,
      identity: address,
      address,
      externalId: String(update.updateId),
      text: update.text,
      accountId: account.id,
      contactId: contact.id,
    });
  }

  async function bridgeMessage(
    account: DeliveryAccount,
    message: BridgeMessage,
    client: BridgeClient,
  ): Promise<void> {
    if (message.fromMe || message.isGroup) return;
    // The bridge gives the chat JID (phone or @lid); reply to the same JID. The contact's address
    // is that JID so a LID reply still matches; the display name comes from the bridge.
    const address = message.chatId;
    if (await pausedCompany(account, address, message.pushName, message.text))
      return;
    if (message.media && !message.text) {
      // Text-only v1: the fixed sentence is a system reply, not a model turn.
      const binding = await input.store.findBinding(
        "whatsapp",
        account.externalId,
        address,
        address,
      );
      if (binding)
        await client
          .send(
            address,
            "Por enquanto eu leio só texto; envie a mensagem escrita.",
          )
          .catch(() => undefined);
      return;
    }
    const control = message.text.trim().match(/^link\s+(\S+)$/i);
    if (control && account.mode === "personal") {
      const code = control[1] ?? "";
      const challenge = await input.store.readChallenge(
        code,
        account.ownerUserId,
      );
      if (
        !challenge ||
        challenge.accountId !== account.id ||
        challenge.transport !== "whatsapp"
      )
        return;
      await input.store.consumeChallenge(code, account.ownerUserId);
      await touch(account, address, message.pushName, true);
      await input.store.bind({
        ownerUserId: challenge.ownerUserId,
        channelId: challenge.channelId,
        agentId: challenge.agentId,
        threadId: challenge.threadId,
        transport: "whatsapp",
        identity: address,
        realm: account.externalId,
        address,
        accountId: account.id,
        audience: "owner",
      });
      await client.send(address, "Conectado ao Turno.").catch(() => undefined);
      return;
    }
    let contact = await touch(
      account,
      address,
      message.pushName,
      account.mode === "company",
    );
    if (
      await stopOrStart(account, contact, message.text, (text) =>
        client.send(address, text),
      )
    )
      return;
    const binding = await bindingFor(account, address, contact);
    if (!binding) return; // Personal: an unknown number gets silence.
    contact = await touch(account, address, message.pushName, true);
    await input.receive({
      source: "whatsapp",
      realm: account.externalId,
      identity: address,
      address,
      externalId: message.id,
      text: message.text,
      accountId: account.id,
      contactId: contact.id,
    });
  }

  async function whatsappAgentMessage(
    account: DeliveryAccount,
    message: WhatsAppAgentMessage,
    transport: WhatsAppAgentTransport,
    options?: {
      onMediaDownloaded?: (info: {
        accountId: string;
        messageId: string;
        mediaId: string;
        kind: string;
        downloaded: WhatsAppAgentDownloadedMedia;
      }) => Promise<void> | void;
    },
  ): Promise<void> {
    if (account.status === "disabled") return;
    if (!isValidWhatsAppAgentUserId(message.from)) return;
    const address = message.from;
    // Personal owner-only channel: reject messages from any unexpected sender once bound.
    const boundCreator =
      typeof account.config.creatorUserId === "string"
        ? account.config.creatorUserId
        : null;
    if (boundCreator && boundCreator !== address) return;

    let binding = await input.store.findBinding(
      "whatsapp_agent",
      account.externalId,
      address,
      address,
    );
    if (!binding) {
      const channelId =
        typeof account.config.channelId === "string"
          ? account.config.channelId
          : null;
      const threadId =
        typeof account.config.threadId === "string"
          ? account.config.threadId
          : null;
      if (!channelId || !threadId || !account.agentId) return;
      binding = await input.store.bind({
        ownerUserId: account.ownerUserId,
        channelId,
        agentId: account.agentId,
        threadId,
        transport: "whatsapp_agent",
        identity: address,
        realm: account.externalId,
        address,
        accountId: account.id,
        audience: "owner",
      });
      if (!boundCreator && input.store.updateAccount) {
        await input.store
          .updateAccount(account.id, {
            config: { ...account.config, creatorUserId: address },
          })
          .catch(() => undefined);
      }
    }
    if ((binding.audience ?? "owner") !== "owner") return;

    // Send read receipt and typing indicator before processing the turn.
    await transport
      .markReadAndTyping({ messageId: message.id, typing: true })
      .catch(() => undefined);

    let text = message.text;
    if (message.media) {
      const downloaded = await transport.downloadMedia({
        mediaId: message.media.id,
        kind: message.media.kind,
      });
      await options?.onMediaDownloaded?.({
        accountId: account.id,
        messageId: message.id,
        mediaId: message.media.id,
        kind: message.media.kind,
        downloaded,
      });
      const label = message.media.filename
        ? `[${message.media.kind}: ${message.media.filename}]`
        : `[${message.media.kind} recebido]`;
      text = text.trim() ? `${text.trim()}\n${label}` : label;
    }
    if (!text.trim()) return;

    const contact = await touch(account, address, message.displayName, true);
    await input.receive({
      source: "whatsapp_agent",
      realm: account.externalId,
      identity: address,
      address,
      externalId: message.id,
      text,
      accountId: account.id,
      contactId: contact.id,
    });
  }

  return { cloudMessage, telegramUpdate, bridgeMessage, whatsappAgentMessage };
}
