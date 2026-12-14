/**
 * The four send guards, plus the companions that keep a channel alive: consent, duplicate,
 * rate, personal recipients, opt-out, the Cloud API's 24-hour window and template approval.
 *
 * THEY RUN IN THE BACKEND, BEFORE THE PROVIDER. A model, a screen or a prompt cannot talk its way
 * past them: `router.deliver()` asks here and either sends or records `blocked` with a stable code.
 * They apply to the WhatsApp and Telegram transports; SMS keeps Twilio's own opt-out and
 * Slack/Teams keep the behaviour they had.
 */
import { createHash } from "node:crypto";
import type {
  DeliveryAccount,
  DeliveryBinding,
  DeliveryContact,
  DeliveryGuardCode,
  DeliveryOutbox,
} from "./types";

/** How empty a text must be to count as the same message. */
export function normalizeText(text: string): string {
  return text
    .replace(/[\u200b-\u200f\u2060-\u2064\ufeff\u00ad]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function textHash(text: string): string {
  return createHash("sha256").update(normalizeText(text)).digest("hex");
}

export type DeliveryRateConfig = {
  /** Minimum gap between two sends to the same contact. */
  minGapMs: number;
  perHour: number;
  perDay: number;
  /** Account-wide ceiling per day; a per-account `config.dailyLimit` overrides it. */
  accountPerDay: number;
};

/** Defaults are deliberately conservative; a deployment can lower or raise the daily account cap. */
export const DELIVERY_RATE: Record<
  "whatsapp" | "whatsapp_cloud" | "whatsapp_agent" | "telegram",
  DeliveryRateConfig
> = {
  whatsapp: { minGapMs: 3_000, perHour: 10, perDay: 50, accountPerDay: 200 },
  whatsapp_cloud: {
    minGapMs: 3_000,
    perHour: 10,
    perDay: 50,
    accountPerDay: 1_000,
  },
  whatsapp_agent: {
    minGapMs: 5_000,
    perHour: 60,
    perDay: 300,
    accountPerDay: 500,
  },
  telegram: { minGapMs: 3_000, perHour: 10, perDay: 50, accountPerDay: 1_000 },
};

/** The same text to this many distinct contacts in the window is a broadcast, not a reply. */
export const BROADCAST_CONTACT_LIMIT = 20;
export const BROADCAST_WINDOW_MS = 10 * 60_000;
/** A reply may repeat a short "ok" when the person wrote again after the last send. */
export const REPLY_REPEAT_WINDOW_MS = 15 * 60_000;
export const DUPLICATE_WINDOW_MS = 24 * 60 * 60_000;

export type DeliveryGuardInput = {
  account: DeliveryAccount;
  binding: DeliveryBinding;
  contact: DeliveryContact | null;
  outbox: Pick<DeliveryOutbox, "kind" | "text" | "payload">;
  now: Date;
  paused: boolean;
  /** The contact's provider-accepted sends in the last hour and day. */
  sentLastHour: number;
  sentLastDay: number;
  /** Account-wide accepted sends in the last day. */
  accountSentLastDay: number;
  /** Distinct contacts that already got this exact hash in the broadcast window. */
  hashContacts: number;
  /** This exact text was reserved/sent to this contact in the duplicate window. */
  sameTextRecent: boolean;
  lastReservedAt?: Date | null;
};

export type DeliveryGuardDecision =
  | { ok: true }
  | { ok: false; code: DeliveryGuardCode; message: string };

const MESSAGES: Record<DeliveryGuardCode, string> = {
  delivery_account_disabled:
    "Esta conexão está desligada. Reconecte antes de enviar.",
  delivery_agent_paused:
    "O agente responsável está pausado; a mensagem não foi enviada.",
  delivery_contact_never_wrote:
    "Este contato nunca escreveu, então não posso iniciar a conversa. Peça para a pessoa mandar a primeira mensagem.",
  delivery_template_not_approved: "Este modelo não está aprovado na Meta.",
  delivery_window_closed:
    "A janela de 24 h fechou. Só um modelo aprovado pela Meta pode abrir a conversa de novo.",
  delivery_duplicate: "Esta mensagem já foi enviada, então não vou repetir.",
  delivery_duplicate_broadcast:
    "O mesmo texto para muitos contatos foi bloqueado.",
  delivery_rate_limited: "Muitas mensagens em pouco tempo. Aguarde um pouco.",
  delivery_personal_recipient: "No modo pessoal só falo com os seus números.",
  delivery_opted_out:
    "Ela/ele pediu para não receber mais mensagens. Se escrever VOLTAR, o atendimento recomeça.",
};

export function refused(
  code: DeliveryGuardCode,
): Extract<DeliveryGuardDecision, { ok: false }> {
  return { ok: false, code, message: MESSAGES[code] };
}

function templateOf(
  outbox: Pick<DeliveryOutbox, "payload">,
): { name: string; language?: string } | null {
  const template = outbox.payload?.template;
  if (!template || typeof template !== "object" || Array.isArray(template))
    return null;
  const value = template as Record<string, unknown>;
  return typeof value.name === "string" && value.name
    ? {
        name: value.name,
        ...(typeof value.language === "string"
          ? { language: value.language }
          : {}),
      }
    : null;
}

function approvedTemplate(
  account: DeliveryAccount,
  name: string,
  language?: string,
): boolean {
  const approved = account.config.approvedTemplates;
  if (!Array.isArray(approved)) return false;
  return approved.some((entry) => {
    if (typeof entry === "string") return entry === name;
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return false;
    const value = entry as Record<string, unknown>;
    return (
      value.name === name &&
      (language === undefined ||
        value.language === undefined ||
        value.language === language)
    );
  });
}

/**
 * ONE DECISION, PURE. The caller reads the counters and the pause flag; this decides in a fixed
 * order so a rate refusal never hides a consent refusal. The order is part of the contract.
 */
export function evaluateDeliveryGuards(
  input: DeliveryGuardInput,
): DeliveryGuardDecision {
  const { account, contact, outbox, now, paused } = input;
  if (account.status !== "connected")
    return refused("delivery_account_disabled");
  if (paused) return refused("delivery_agent_paused");
  if (contact?.optedOutAt) return refused("delivery_opted_out");

  // D: personal mode only talks to the owner's own verified numbers.
  if (account.mode === "personal") {
    if (!contact?.verifiedAt || contact.ownerUserId !== account.ownerUserId)
      return refused("delivery_personal_recipient");
  }

  const template = templateOf(outbox);
  // A: a conversation starts with the contact, or with an approved template plus a recorded opt-in.
  if (!contact?.firstInboundAt) {
    if (account.transport !== "whatsapp_cloud" || !template)
      return refused("delivery_contact_never_wrote");
    if (!contact?.optInSource) return refused("delivery_contact_never_wrote");
  }
  if (template && !approvedTemplate(account, template.name, template.language))
    return refused("delivery_template_not_approved");

  // The official API's 24-hour customer-service window: free text only while it is open.
  if (
    account.transport === "whatsapp_cloud" &&
    !template &&
    contact?.lastInboundAt &&
    now.getTime() - contact.lastInboundAt.getTime() > 24 * 60 * 60_000
  )
    return refused("delivery_window_closed");

  const hash = textHash(outbox.text);
  const sameText =
    input.sameTextRecent ||
    (contact?.lastTextHash === hash &&
      contact.lastTextAt !== null &&
      now.getTime() - contact.lastTextAt.getTime() < DUPLICATE_WINDOW_MS);
  const newInboundAfterLastSend =
    outbox.kind === "reply" &&
    contact?.lastInboundAt !== null &&
    contact?.lastInboundAt !== undefined &&
    contact.lastInboundAt.getTime() > (contact.lastTextAt?.getTime() ?? 0) &&
    now.getTime() - contact.lastInboundAt.getTime() < REPLY_REPEAT_WINDOW_MS;
  if (sameText && !newInboundAfterLastSend)
    return refused("delivery_duplicate");

  // B, broadcast scale: the case that got the LP Factory number blocked.
  if (!template && input.hashContacts >= BROADCAST_CONTACT_LIMIT)
    return refused("delivery_duplicate_broadcast");

  // C: per contact, then the account ceiling.
  const rate = DELIVERY_RATE[account.transport];
  if (
    input.lastReservedAt &&
    now.getTime() - input.lastReservedAt.getTime() < rate.minGapMs
  )
    return refused("delivery_rate_limited");
  if (
    contact?.lastTextAt &&
    now.getTime() - contact.lastTextAt.getTime() < rate.minGapMs
  )
    return refused("delivery_rate_limited");
  if (input.sentLastHour >= rate.perHour)
    return refused("delivery_rate_limited");
  if (input.sentLastDay >= rate.perDay) return refused("delivery_rate_limited");
  const accountLimit =
    typeof account.config.dailyLimit === "number" &&
    Number.isFinite(account.config.dailyLimit) &&
    account.config.dailyLimit > 0
      ? account.config.dailyLimit
      : rate.accountPerDay;
  if (input.accountSentLastDay >= accountLimit)
    return refused("delivery_rate_limited");

  return { ok: true };
}

export type DeliveryGuardStore = {
  countOutbound(input: {
    accountId: string;
    contactId: string;
    since: Date;
  }): Promise<number>;
  countAccountOutbound(input: {
    accountId: string;
    since: Date;
  }): Promise<number>;
  countHashContacts(input: {
    accountId: string;
    textHash: string;
    since: Date;
  }): Promise<number>;
};

/** Read the counters and ask the pure decision. */
export async function runDeliveryGuards(input: {
  store: DeliveryGuardStore;
  account: DeliveryAccount;
  binding: DeliveryBinding;
  contact: DeliveryContact | null;
  outbox: Pick<DeliveryOutbox, "kind" | "text" | "payload">;
  now?: Date;
  paused: boolean;
}): Promise<DeliveryGuardDecision> {
  const now = input.now ?? new Date();
  if (
    input.account.transport !== "whatsapp" &&
    input.account.transport !== "whatsapp_cloud" &&
    input.account.transport !== "whatsapp_agent" &&
    input.account.transport !== "telegram"
  )
    return { ok: true };
  if (!input.contact)
    return evaluateDeliveryGuards({
      ...input,
      contact: null,
      now,
      sentLastHour: 0,
      sentLastDay: 0,
      accountSentLastDay: 0,
      hashContacts: 0,
      sameTextRecent: false,
    });
  const contactId = input.contact.id;
  const [sentLastHour, sentLastDay, accountSentLastDay, hashContacts] =
    await Promise.all([
      input.store.countOutbound({
        accountId: input.account.id,
        contactId,
        since: new Date(now.getTime() - 60 * 60_000),
      }),
      input.store.countOutbound({
        accountId: input.account.id,
        contactId,
        since: new Date(now.getTime() - 24 * 60 * 60_000),
      }),
      input.store.countAccountOutbound({
        accountId: input.account.id,
        since: new Date(now.getTime() - 24 * 60 * 60_000),
      }),
      input.store.countHashContacts({
        accountId: input.account.id,
        textHash: textHash(input.outbox.text),
        since: new Date(now.getTime() - BROADCAST_WINDOW_MS),
      }),
    ]);
  return evaluateDeliveryGuards({
    ...input,
    contact: input.contact,
    now,
    sentLastHour,
    sentLastDay,
    accountSentLastDay,
    hashContacts,
    sameTextRecent: false,
  });
}
