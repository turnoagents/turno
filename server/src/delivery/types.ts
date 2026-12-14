export type DeliveryScope = {
  ownerUserId: string;
  channelId: string;
  agentId: string;
  threadId: string;
};
/** Chat platforms reached through the OpenTag pairing (Channels SDK front for Slack and Teams). */
export type ChatTransport = "slack" | "teams";
/**
 * Every outside surface a conversation can be bound to. `whatsapp` is the Baileys bridge (personal
 * or company, unofficial); `whatsapp_cloud` is Meta's official Cloud API; `whatsapp_agent` is
 * Meta's official WhatsApp Agent Platform (owner-only API key); `telegram` is the Bot API.
 */
export type BindingTransport =
  | ChatTransport
  | "sms"
  | "whatsapp"
  | "whatsapp_cloud"
  | "whatsapp_agent"
  | "telegram";
/** The transports that have an account row, a mode and their own guards. */
export type DeliveryAccountTransport = Exclude<
  BindingTransport,
  ChatTransport | "sms"
>;
export type DeliveryMode = "personal" | "company";
export type DeliveryAccountStatus =
  | "pairing"
  | "connected"
  | "action_required"
  | "error"
  | "disabled";
/** Who may receive a delivery: the person who owns the conversation, or the outside contact. */
export type DeliveryAudience = "owner" | "external";
export type DeliveryBinding = DeliveryScope & {
  id: string;
  createdAt?: Date;
  transport: BindingTransport;
  identity: string;
  realm: string;
  address: string;
  enabled: boolean;
  /** The account that carries this binding; null on bindings made before accounts existed. */
  accountId?: string | null;
  /**
   * `owner` is the person's own conversation (Slack, SMS, personal WhatsApp/Telegram); `external`
   * is a customer of a company account. Approvals and questions never go to an external binding.
   */
  audience?: DeliveryAudience;
  mentionId?: string | null;
  /** SMS only: the recipient replied STOP. Outbound is recorded `opted_out`, never sent. */
  optedOutAt?: Date | null;
};
export type DeliveryAccount = {
  id: string;
  ownerUserId: string;
  ownerType: "person" | "company";
  /** The responsible Bot for this account: the one that answers on it. */
  agentId: string | null;
  transport: DeliveryAccountTransport;
  mode: DeliveryMode;
  /** Session id (Baileys), phone number id (Cloud) or bot id (Telegram). */
  externalId: string;
  label: string;
  credentialId: string | null;
  /** Non-secret configuration: WABA id, Graph version, webhook path, approved templates. */
  config: Record<string, unknown>;
  status: DeliveryAccountStatus;
  lastErrorCode: string | null;
  lastErrorAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
export type DeliveryContact = {
  id: string;
  accountId: string;
  ownerUserId: string;
  address: string;
  addressAlt: string | null;
  displayName: string | null;
  firstInboundAt: Date | null;
  lastInboundAt: Date | null;
  lastOutboundAt: Date | null;
  lastTextHash: string | null;
  lastTextAt: Date | null;
  /** Personal mode: this number proved it belongs to the account owner by writing first. */
  verifiedAt: Date | null;
  optedOutAt: Date | null;
  optInSource: "inbound" | "admin" | "template" | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PushDevice = {
  id: string;
  ownerUserId: string;
  token: string;
  projectId: string;
  platform: "ios" | "android";
  enabled: boolean;
};
/** What a browser's `PushSubscription.toJSON()` carries, less the fields we do not use. */
export type WebPushSubscription = {
  id: string;
  ownerUserId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: Date;
  updatedAt: Date;
};
export type DeliveryState =
  | "queued"
  | "running"
  | "accepted"
  | "sent"
  | "delivered"
  | "failed"
  | "unknown"
  /** Refused by a backend guard before any provider call. `errorCode` says which one. */
  | "blocked"
  /** The SMS recipient replied STOP (Twilio Advanced Opt-Out); nothing was sent. */
  | "opted_out";
export type DeliveryGuardCode =
  | "delivery_account_disabled"
  | "delivery_agent_paused"
  | "delivery_contact_never_wrote"
  | "delivery_template_not_approved"
  | "delivery_window_closed"
  | "delivery_duplicate"
  | "delivery_duplicate_broadcast"
  | "delivery_rate_limited"
  | "delivery_personal_recipient"
  | "delivery_opted_out";
export type DeliveryInbox = DeliveryScope & {
  id: string;
  bindingId: string | null;
  source: BindingTransport | "native";
  externalId: string;
  text: string;
  state: DeliveryState;
  error: string | null;
};
/**
 * What a delivery is about. `attention` is a ping: one message to a person that something their
 * Bots' check-ins found needs them, every Bot's items folded into it (proactive/ping.ts).
 */
export type DeliveryKind = "reply" | "question" | "approval" | "attention";
export type DeliveryOutbox = DeliveryScope & {
  id: string;
  bindingId: string | null;
  deviceId: string | null;
  /** A browser subscription, where `deviceId` is the native app's token. */
  webSubscriptionId?: string | null;
  transport: BindingTransport | "push";
  /** The account and contact this send belongs to; null on push and on rows made before accounts. */
  accountId?: string | null;
  contactId?: string | null;
  /**
   * What is sent. A ping's push row carries its title on the first line and its body after it,
   * since one row holds one text; every other push is titled "OpenBot".
   */
  text: string;
  kind: DeliveryKind;
  requestId: string | null;
  /** SHA-256 of the normalized text, for the duplicate guard. */
  textHash?: string | null;
  /** Stable code of the guard that refused it, or null. */
  errorCode?: string | null;
  /** Provider payload for a Cloud API template (never a secret). */
  payload?: Record<string, unknown> | null;
  guardCheckedAt?: Date | null;
  sentAt?: Date | null;
  state: DeliveryState;
  providerId: string | null;
  error: string | null;
};
export type ProviderFetch = (
  url: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
/** The Bot a message speaks for, so a chat surface can post under that Bot's own name. */
export type DeliverySender = {
  agentId: string;
  name: string;
  avatarSeed?: string;
};
export type DeliveryTemplate = {
  name: string;
  language: string;
  components?: unknown[];
};
export type TextTransport = {
  send(input: {
    id: string;
    address: string;
    text: string;
    transport?: BindingTransport;
    sender?: DeliverySender;
    /** Cloud API only: an approved template, when the 24-hour window is closed. */
    template?: DeliveryTemplate;
  }): Promise<{ id: string; status: "queued" | "sent" }>;
};
export class DeliveryRefusedError extends Error {
  override name = "DeliveryRefusedError";
  constructor(
    message: string,
    readonly code?: string,
    readonly status: 422 | 503 = 422,
  ) {
    super(message);
  }
}
export class DeliveryNotFoundError extends Error {
  override name = "DeliveryNotFoundError";
}
export class DeliveryProviderError extends Error {
  override name = "DeliveryProviderError";
  constructor(
    readonly provider: string,
    readonly code: string,
    readonly uncertain = false,
  ) {
    super(`${provider} delivery failed (${code}).`);
  }
}
export async function providerJson(
  provider: string,
  response: Response,
): Promise<Record<string, unknown>> {
  if (!response.ok)
    throw new DeliveryProviderError(
      provider,
      `HTTP_${response.status}`,
      response.status >= 500,
    );
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new DeliveryProviderError(provider, "invalid_response", true);
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new DeliveryProviderError(provider, "invalid_response", true);
  return body as Record<string, unknown>;
}
