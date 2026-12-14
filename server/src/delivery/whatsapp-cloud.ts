/**
 * Meta's official WhatsApp Cloud API: outbound Graph calls and inbound webhook verification.
 *
 * Kept separate from the Baileys bridge: this is HTTP only, has no session, and its 24-hour window
 * and approved templates are provider rules the guards encode before the call. The webhook is
 * verified over the raw body before JSON is trusted; a duplicate `wamid` is left to the inbox's
 * unique key.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { DELIVERY_REQUEST_TIMEOUT_MS } from "../timeouts";
import {
  DeliveryProviderError,
  type DeliveryTemplate,
  type ProviderFetch,
} from "./types";

export const CLOUD_GRAPH_BASE = "https://graph.facebook.com";
export const CLOUD_TEXT_LIMIT = 4_096;

export type CloudMessage = {
  wamid: string;
  from: string;
  timestamp: string | null;
  type: string;
  text: string;
  displayName: string | null;
};

/** `X-Hub-Signature-256: sha256=<hex>` over the exact bytes Meta sent. */
export function verifyCloudSignature(input: {
  rawBody: string | Uint8Array;
  signature: string | null;
  appSecret: string;
}): boolean {
  if (!input.signature?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", input.appSecret)
    .update(input.rawBody)
    .digest();
  let supplied: Buffer;
  try {
    supplied = Buffer.from(input.signature.slice(7), "hex");
  } catch {
    return false;
  }
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

function bodyOf(message: Record<string, unknown>): string {
  const type = String(message.type ?? "");
  if (type === "text")
    return String((message.text as { body?: unknown })?.body ?? "");
  if (type === "button")
    return String((message.button as { text?: unknown })?.text ?? "");
  if (type === "interactive") {
    const interactive = message.interactive as
      | { button_reply?: { title?: unknown }; list_reply?: { title?: unknown } }
      | undefined;
    return String(
      interactive?.button_reply?.title ?? interactive?.list_reply?.title ?? "",
    );
  }
  return "";
}

/**
 * The messages in one webhook POST. Statuses, template updates and empty changes are not messages;
 * a media message arrives with an empty text on purpose, so the ingress can answer the fixed
 * "text only" sentence once instead of handing the model a binary it cannot read.
 */
export function parseCloudWebhook(payload: unknown): {
  phoneNumberId: string | null;
  wabaId: string | null;
  messages: CloudMessage[];
} {
  const result = {
    phoneNumberId: null as string | null,
    wabaId: null as string | null,
    messages: [] as CloudMessage[],
  };
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return result;
  const entries = (payload as { entry?: unknown }).entry;
  if (!Array.isArray(entries)) return result;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const wabaId =
      typeof (entry as { id?: unknown }).id === "string"
        ? (entry as { id: string }).id
        : null;
    if (wabaId) result.wabaId = wabaId;
    const changes = (entry as { changes?: unknown }).changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      if (!change || typeof change !== "object" || Array.isArray(change))
        continue;
      if ((change as { field?: unknown }).field !== "messages") continue;
      const value = (change as { value?: unknown }).value;
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const metadata = (value as { metadata?: unknown }).metadata;
      if (
        metadata &&
        typeof metadata === "object" &&
        !Array.isArray(metadata)
      ) {
        const id = (metadata as { phone_number_id?: unknown }).phone_number_id;
        if (typeof id === "string" && id) result.phoneNumberId = id;
      }
      const contacts = (value as { contacts?: unknown }).contacts;
      const names = new Map<string, string>();
      if (Array.isArray(contacts)) {
        for (const contact of contacts) {
          if (!contact || typeof contact !== "object" || Array.isArray(contact))
            continue;
          const waId = (contact as { wa_id?: unknown }).wa_id;
          const profile = (contact as { profile?: unknown }).profile;
          const name =
            profile &&
            typeof profile === "object" &&
            !Array.isArray(profile) &&
            typeof (profile as { name?: unknown }).name === "string"
              ? (profile as { name: string }).name
              : null;
          if (typeof waId === "string" && name) names.set(waId, name);
        }
      }
      const messages = (value as { messages?: unknown }).messages;
      if (!Array.isArray(messages)) continue;
      for (const message of messages) {
        if (!message || typeof message !== "object" || Array.isArray(message))
          continue;
        const raw = message as Record<string, unknown>;
        const wamid = typeof raw.id === "string" ? raw.id : "";
        const from = typeof raw.from === "string" ? raw.from : "";
        if (!wamid || !from) continue;
        result.messages.push({
          wamid,
          from,
          timestamp: typeof raw.timestamp === "string" ? raw.timestamp : null,
          type: typeof raw.type === "string" ? raw.type : "unknown",
          text: bodyOf(raw),
          displayName: names.get(from) ?? null,
        });
      }
    }
  }
  return result;
}

function cloudErrorCode(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const error = (body as { error?: unknown }).error;
  if (!error || typeof error !== "object" || Array.isArray(error)) return null;
  const code = (error as { code?: unknown }).code;
  const subcode = (error as { error_subcode?: unknown }).error_subcode;
  const value = typeof code === "number" ? String(code) : null;
  if (value === "131047") return "WINDOW_CLOSED";
  if (value === "131026") return "UNDELIVERABLE";
  if (value === "132000" || value === "132001") return "TEMPLATE_INVALID";
  if (value === "190") return "TOKEN_INVALID";
  if (value === "368") return "RECIPIENT_BLOCKED";
  if (value === "130429" || value === "131048" || value === "80007")
    return "RATE_LIMITED";
  if (subcode === "131047") return "WINDOW_CLOSED";
  return value ? `CLOUD_${value}` : null;
}

function chunks(text: string): string[] {
  const points = Array.from(text);
  if (points.length <= CLOUD_TEXT_LIMIT) return [text];
  const out: string[] = [];
  for (let index = 0; index < points.length; index += CLOUD_TEXT_LIMIT)
    out.push(points.slice(index, index + CLOUD_TEXT_LIMIT).join(""));
  return out;
}

export type WhatsAppCloudTransport = ReturnType<
  typeof createWhatsAppCloudTransport
>;

export function createWhatsAppCloudTransport(input: {
  phoneNumberId: string;
  accessToken: string;
  apiVersion?: string;
  fetch?: ProviderFetch;
}) {
  const wire = input.fetch ?? fetch;
  const version = input.apiVersion ?? "v20.0";
  const url = `${CLOUD_GRAPH_BASE}/${version}/${encodeURIComponent(input.phoneNumberId)}`;
  async function request(
    target: string,
    init: RequestInit,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await wire(target, {
        ...init,
        signal: AbortSignal.timeout(DELIVERY_REQUEST_TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${input.accessToken}`,
          "content-type": "application/json",
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new DeliveryProviderError("WhatsAppCloud", "network_error", true);
    }
    let body: unknown = null;
    try {
      body = await response.clone().json();
    } catch {
      // A non-JSON error body is still an HTTP failure; the status below names it.
    }
    if (!response.ok) {
      const code = cloudErrorCode(body);
      throw new DeliveryProviderError(
        "WhatsAppCloud",
        code ?? `HTTP_${response.status}`,
        response.status >= 500,
      );
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new DeliveryProviderError(
        "WhatsAppCloud",
        "invalid_response",
        true,
      );
    return body as Record<string, unknown>;
  }

  return {
    config: { phoneNumberId: input.phoneNumberId, apiVersion: version },
    async send(send: {
      id: string;
      address: string;
      text: string;
      template?: DeliveryTemplate;
    }) {
      const to = send.address.replace(/^\+/, "");
      if (send.template) {
        const body = await request(`${url}/messages`, {
          method: "POST",
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to,
            type: "template",
            template: {
              name: send.template.name,
              language: { code: send.template.language },
              ...(send.template.components?.length
                ? { components: send.template.components }
                : {}),
            },
          }),
        });
        const messages = body.messages;
        const id =
          Array.isArray(messages) &&
          messages[0] &&
          typeof messages[0] === "object" &&
          typeof (messages[0] as { id?: unknown }).id === "string"
            ? (messages[0] as { id: string }).id
            : null;
        if (!id)
          throw new DeliveryProviderError(
            "WhatsAppCloud",
            "missing_message_id",
            true,
          );
        return { id, status: "queued" as const };
      }
      const parts = chunks(send.text);
      let lastId = "";
      for (const part of parts) {
        const body = await request(`${url}/messages`, {
          method: "POST",
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to,
            type: "text",
            text: { body: part, preview_url: true },
          }),
        });
        const messages = body.messages;
        const id =
          Array.isArray(messages) &&
          messages[0] &&
          typeof messages[0] === "object" &&
          typeof (messages[0] as { id?: unknown }).id === "string"
            ? (messages[0] as { id: string }).id
            : null;
        if (!id)
          throw new DeliveryProviderError(
            "WhatsAppCloud",
            "missing_message_id",
            true,
          );
        lastId = id;
      }
      return { id: lastId, status: "queued" as const };
    },
    async checkPhoneNumber() {
      const body = await request(
        `${url}?fields=display_phone_number,quality_rating`,
        { method: "GET" },
      );
      return {
        displayPhoneNumber:
          typeof body.display_phone_number === "string"
            ? body.display_phone_number
            : null,
        qualityRating:
          typeof body.quality_rating === "string" ? body.quality_rating : null,
      };
    },
  };
}
