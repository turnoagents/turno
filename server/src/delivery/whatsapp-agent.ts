/**
 * Official Meta WhatsApp Agent Platform v1 client (`https://api.whatsapp.com/agent/v1`).
 *
 * Owner-only personal agent channel: the user creates an agent in WhatsApp Settings > Agents and
 * supplies its API key. Receiving uses long-polling (`GET /updates`) with a persisted `next_offset`,
 * sending splits text at 4,096 characters, read receipts + typing indicators use `POST /statuses`,
 * and media upload/download enforces Meta's size limits and host allowlist.
 */
import { DELIVERY_REQUEST_TIMEOUT_MS } from "../timeouts";
import { DeliveryProviderError, type ProviderFetch } from "./types";

const WHATSAPP_AGENT_API_BASE = "https://api.whatsapp.com/agent/v1";
const WHATSAPP_AGENT_TEXT_LIMIT = 4_096;
const WHATSAPP_AGENT_CAPTION_LIMIT = 1_024;
export const WHATSAPP_AGENT_MAX_ACCOUNTS_PER_USER = 5;

export type WhatsAppAgentMediaKind =
  | "image"
  | "sticker"
  | "video"
  | "audio"
  | "document";

const WHATSAPP_AGENT_MEDIA_LIMITS: Record<WhatsAppAgentMediaKind, number> = {
  image: 5 * 1024 * 1024,
  sticker: 500 * 1024,
  video: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  document: 16 * 1024 * 1024,
};

const WHATSAPP_AGENT_ALLOWED_MEDIA_HOSTS: readonly string[] = [
  "whatsapp.com",
  "whatsapp.net",
  "fbsbx.com",
  "facebook.com",
  "fbcdn.net",
];

const MAX_MEDIA_REDIRECTS = 3;

const RATE_WINDOW_MS = 60_000;
const METHOD_RATE_LIMITS = {
  messages: 12,
  statuses: 12,
  updates: 15,
  media_upload: 12,
  media_get: 12,
  media_delete: 12,
} as const;

type RateBucket = keyof typeof METHOD_RATE_LIMITS;

export type WhatsAppAgentInboundMedia = {
  kind: WhatsAppAgentMediaKind;
  id: string;
  mimeType: string | null;
  sha256: string | null;
  caption: string | null;
  filename: string | null;
  voice?: boolean;
};

export type WhatsAppAgentMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  text: string;
  displayName: string | null;
  contextMessageId: string | null;
  contextFrom: string | null;
  media: WhatsAppAgentInboundMedia | null;
};

export type WhatsAppAgentUpdatesResult = {
  agentId: string | null;
  nextOffset: number | null;
  messages: WhatsAppAgentMessage[];
  empty: boolean;
};

export type WhatsAppAgentMediaMetadata = {
  id: string;
  url: string;
  mimeType: string | null;
  sha256: string | null;
  fileSize: number | null;
};

export type WhatsAppAgentDownloadedMedia = {
  bytes: Uint8Array;
  mimeType: string | null;
  sha256: string | null;
  sizeBytes: number;
};

/** Validates a Meta recipient identifier: only `user:<id>` is accepted by `POST /messages`. */
export function isValidWhatsAppAgentUserId(value: string): boolean {
  return /^user:[^\s]+$/.test(value);
}

/** Splits outbound text into chunks of at most 4,096 Unicode code points. */
function splitWhatsAppAgentText(text: string): string[] {
  const points = Array.from(text);
  if (points.length <= WHATSAPP_AGENT_TEXT_LIMIT) return [text];
  const out: string[] = [];
  for (
    let index = 0;
    index < points.length;
    index += WHATSAPP_AGENT_TEXT_LIMIT
  ) {
    out.push(points.slice(index, index + WHATSAPP_AGENT_TEXT_LIMIT).join(""));
  }
  return out;
}

/**
 * Checks whether a media download URL points to an allowed Meta host.
 * Production enforces HTTPS and the Meta host suffix list; tests may inject extra allowed hosts.
 */
function isAllowedWhatsAppAgentMediaUrl(
  rawUrl: string,
  extraAllowedHosts: readonly string[] = [],
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!hostname) {
    return false;
  }
  const isExtra = extraAllowedHosts.some((allowed) => {
    const clean = allowed.toLowerCase().replace(/\.+$/, "");
    return (
      Boolean(clean) && (hostname === clean || hostname.endsWith(`.${clean}`))
    );
  });
  if (isExtra) {
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  }
  if (parsed.protocol !== "https:") return false;
  return WHATSAPP_AGENT_ALLOWED_MEDIA_HOSTS.some(
    (allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`),
  );
}

function parseMetaError(body: unknown): {
  code: number | null;
  message: string;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { code: null, message: "" };
  }
  const err = (body as { error?: unknown }).error;
  if (!err || typeof err !== "object" || Array.isArray(err)) {
    return { code: null, message: "" };
  }
  const rec = err as { code?: unknown; message?: unknown };
  return {
    code: typeof rec.code === "number" ? rec.code : null,
    message: typeof rec.message === "string" ? rec.message : "",
  };
}

function mapWhatsAppAgentError(
  status: number,
  body: unknown,
  endpoint: "updates" | "messages" | "statuses" | "media",
): DeliveryProviderError {
  const { code, message } = parseMetaError(body);
  if (status === 401 || code === 190) {
    return new DeliveryProviderError("WhatsAppAgent", "token_invalid", false);
  }
  if (status === 409 || code === 1752041) {
    return new DeliveryProviderError("WhatsAppAgent", "poll_replaced", false);
  }
  if (status === 429 || code === 130429) {
    return new DeliveryProviderError("WhatsAppAgent", "rate_limited", true);
  }
  if (status === 403 || code === 131005) {
    return new DeliveryProviderError(
      "WhatsAppAgent",
      "recipient_not_creator",
      false,
    );
  }
  if (status === 503 || code === 131016) {
    return new DeliveryProviderError(
      "WhatsAppAgent",
      "service_unavailable",
      true,
    );
  }
  if (status === 400 && code === 131053) {
    return new DeliveryProviderError("WhatsAppAgent", "media_rejected", false);
  }
  if (status === 400 && code === 100) {
    if (endpoint === "media") {
      return new DeliveryProviderError(
        "WhatsAppAgent",
        "media_not_found",
        false,
      );
    }
    // Per Meta manual: length-cap rejections return code 100 with only the field name as message.
    if (
      endpoint === "messages" &&
      /^(text\.body|image\.caption|video\.caption|document\.caption)$/.test(
        message.trim(),
      )
    ) {
      return new DeliveryProviderError("WhatsAppAgent", "length_cap", false);
    }
    return new DeliveryProviderError("WhatsAppAgent", "token_invalid", false);
  }
  if (status === 404 && endpoint === "media") {
    return new DeliveryProviderError("WhatsAppAgent", "media_not_found", false);
  }
  return new DeliveryProviderError(
    "WhatsAppAgent",
    code !== null ? `meta_${code}` : `HTTP_${status}`,
    status >= 500,
  );
}

/** Parses a `GET /agent/v1/updates` JSON payload into normalized inbound messages. */
function parseWhatsAppAgentUpdates(
  payload: unknown,
): WhatsAppAgentUpdatesResult {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { agentId: null, nextOffset: null, messages: [], empty: true };
  }
  const root = payload as Record<string, unknown>;
  const nextOffset =
    typeof root.next_offset === "number" && Number.isFinite(root.next_offset)
      ? root.next_offset
      : null;
  const entries = Array.isArray(root.entry) ? root.entry : [];
  let agentId: string | null = null;
  const messages: WhatsAppAgentMessage[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const entryRec = entry as Record<string, unknown>;
    if (typeof entryRec.id === "string" && entryRec.id.trim()) {
      agentId = entryRec.id.trim();
    }
    const changes = Array.isArray(entryRec.changes) ? entryRec.changes : [];
    for (const change of changes) {
      if (!change || typeof change !== "object" || Array.isArray(change)) {
        continue;
      }
      const value = (change as { value?: unknown }).value;
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const val = value as Record<string, unknown>;

      const names = new Map<string, string>();
      if (Array.isArray(val.contacts)) {
        for (const contact of val.contacts) {
          if (!contact || typeof contact !== "object") continue;
          const rec = contact as {
            wa_id?: unknown;
            profile?: { name?: unknown };
          };
          if (
            typeof rec.wa_id === "string" &&
            typeof rec.profile?.name === "string" &&
            rec.profile.name.trim()
          ) {
            names.set(rec.wa_id, rec.profile.name.trim());
          }
        }
      }

      if (!Array.isArray(val.messages)) continue;
      for (const rawMsg of val.messages) {
        if (!rawMsg || typeof rawMsg !== "object" || Array.isArray(rawMsg)) {
          continue;
        }
        const msg = rawMsg as Record<string, unknown>;
        const id = typeof msg.id === "string" ? msg.id : "";
        const from = typeof msg.from === "string" ? msg.from : "";
        const type = typeof msg.type === "string" ? msg.type : "";
        const timestamp =
          typeof msg.timestamp === "string" ? msg.timestamp : "";
        if (!id || !from || !type) continue;

        const ctx =
          msg.context &&
          typeof msg.context === "object" &&
          !Array.isArray(msg.context)
            ? (msg.context as { id?: unknown; from?: unknown })
            : null;
        const contextMessageId = typeof ctx?.id === "string" ? ctx.id : null;
        const contextFrom = typeof ctx?.from === "string" ? ctx.from : null;

        let text = "";
        let media: WhatsAppAgentInboundMedia | null = null;
        if (type === "text") {
          const textObj = msg.text as { body?: unknown } | undefined;
          text = typeof textObj?.body === "string" ? textObj.body : "";
        } else if (
          type === "image" ||
          type === "audio" ||
          type === "video" ||
          type === "document" ||
          type === "sticker"
        ) {
          const mediaObj = msg[type] as Record<string, unknown> | undefined;
          if (mediaObj && typeof mediaObj.id === "string") {
            const caption =
              typeof mediaObj.caption === "string" ? mediaObj.caption : null;
            media = {
              kind: type,
              id: mediaObj.id,
              mimeType:
                typeof mediaObj.mime_type === "string"
                  ? mediaObj.mime_type
                  : null,
              sha256:
                typeof mediaObj.sha256 === "string" ? mediaObj.sha256 : null,
              caption,
              filename:
                typeof mediaObj.filename === "string"
                  ? mediaObj.filename
                  : null,
              ...(type === "audio" && mediaObj.voice === true
                ? { voice: true }
                : {}),
            };
            text = caption ?? "";
          }
        } else if (type === "reaction") {
          const reaction = msg.reaction as { emoji?: unknown } | undefined;
          text =
            typeof reaction?.emoji === "string" && reaction.emoji
              ? reaction.emoji
              : "";
        }

        messages.push({
          id,
          from,
          timestamp,
          type,
          text,
          displayName: names.get(from) ?? null,
          contextMessageId,
          contextFrom,
          media,
        });
      }
    }
  }

  return {
    agentId,
    nextOffset,
    messages,
    empty: messages.length === 0,
  };
}

export type WhatsAppAgentTransport = ReturnType<
  typeof createWhatsAppAgentTransport
>;

export function createWhatsAppAgentTransport(input: {
  apiKey: string;
  baseUrl?: string;
  fetch?: ProviderFetch;
  extraAllowedHosts?: readonly string[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  requestTimeoutMs?: number;
}) {
  const wire = input.fetch ?? fetch;
  const base = (input.baseUrl ?? WHATSAPP_AGENT_API_BASE).replace(/\/+$/, "");
  const extraAllowedHosts = input.extraAllowedHosts ?? [];
  const now = input.now ?? Date.now;
  const sleep =
    input.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const requestTimeoutMs =
    input.requestTimeoutMs ?? DELIVERY_REQUEST_TIMEOUT_MS;

  const buckets = new Map<RateBucket, number[]>();

  async function takeRateSlot(bucket: RateBucket): Promise<void> {
    const limit = METHOD_RATE_LIMITS[bucket];
    while (true) {
      const current = now();
      const cutoff = current - RATE_WINDOW_MS;
      const list = (buckets.get(bucket) ?? []).filter((ts) => ts > cutoff);
      if (list.length < limit) {
        list.push(current);
        buckets.set(bucket, list);
        return;
      }
      const oldest = list[0] ?? current;
      const waitMs = Math.max(10, oldest + RATE_WINDOW_MS - current);
      await sleep(waitMs);
    }
  }

  function authHeader(): Record<string, string> {
    return { authorization: `Bearer ${input.apiKey}` };
  }

  async function requestJson(
    path: string,
    init: RequestInit,
    endpoint: "updates" | "messages" | "statuses" | "media",
    bucket: RateBucket,
    timeoutMs: number = requestTimeoutMs,
  ): Promise<{ status: number; body: Record<string, unknown> | null }> {
    await takeRateSlot(bucket);
    let response: Response;
    try {
      response = await wire(`${base}${path}`, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          ...authHeader(),
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch {
      throw new DeliveryProviderError("WhatsAppAgent", "network_error", true);
    }
    if (response.status === 204) {
      return { status: 204, body: null };
    }
    let body: unknown = null;
    try {
      body = await response.clone().json();
    } catch {
      // Status below handles non-JSON failures without leaking headers or tokens.
    }
    if (!response.ok) {
      throw mapWhatsAppAgentError(response.status, body, endpoint);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new DeliveryProviderError(
        "WhatsAppAgent",
        "invalid_response",
        true,
      );
    }
    return {
      status: response.status,
      body: body as Record<string, unknown>,
    };
  }

  return {
    config: {},

    async validateToken(): Promise<{
      ok: true;
      agentId: string | null;
      nextOffset: number | null;
    }> {
      const res = await requestJson(
        "/updates?limit=1&timeout=0",
        { method: "GET" },
        "updates",
        "updates",
      );
      if (res.status === 204 || !res.body) {
        return { ok: true, agentId: null, nextOffset: null };
      }
      const parsed = parseWhatsAppAgentUpdates(res.body);
      return {
        ok: true,
        agentId: parsed.agentId,
        nextOffset: parsed.nextOffset,
      };
    },

    async getUpdates(
      options: {
        offset?: number | null;
        limit?: number;
        timeoutSeconds?: number;
      } = {},
    ): Promise<WhatsAppAgentUpdatesResult> {
      const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
      const timeoutSeconds = Math.min(
        Math.max(options.timeoutSeconds ?? 15, 0),
        25,
      );
      const params = new URLSearchParams({
        limit: String(limit),
        timeout: String(timeoutSeconds),
      });
      if (
        typeof options.offset === "number" &&
        Number.isFinite(options.offset) &&
        options.offset >= 0
      ) {
        params.set("offset", String(Math.floor(options.offset)));
      }
      const timeoutMs = Math.max(
        requestTimeoutMs,
        (timeoutSeconds + 10) * 1_000,
      );
      const res = await requestJson(
        `/updates?${params.toString()}`,
        { method: "GET" },
        "updates",
        "updates",
        timeoutMs,
      );
      if (res.status === 204 || !res.body) {
        return {
          agentId: null,
          nextOffset: options.offset ?? null,
          messages: [],
          empty: true,
        };
      }
      return parseWhatsAppAgentUpdates(res.body);
    },

    async send(send: {
      id: string;
      address: string;
      text: string;
      contextMessageId?: string;
    }): Promise<{ id: string; status: "sent" }> {
      if (!isValidWhatsAppAgentUserId(send.address)) {
        throw new DeliveryProviderError(
          "WhatsAppAgent",
          "invalid_recipient",
          false,
        );
      }
      let lastId = "";
      for (const part of splitWhatsAppAgentText(send.text)) {
        const res = await requestJson(
          "/messages",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              messaging_product: "whatsapp",
              to: send.address,
              type: "text",
              ...(send.contextMessageId
                ? { context: { message_id: send.contextMessageId } }
                : {}),
              text: { body: part },
            }),
          },
          "messages",
          "messages",
        );
        const messages = Array.isArray(res.body?.messages)
          ? res.body.messages
          : [];
        const first = messages[0] as { id?: unknown } | undefined;
        if (!first || typeof first.id !== "string" || !first.id) {
          throw new DeliveryProviderError(
            "WhatsAppAgent",
            "missing_message_id",
            true,
          );
        }
        lastId = first.id;
      }
      return { id: lastId, status: "sent" as const };
    },

    async sendMedia(send: {
      to: string;
      type: WhatsAppAgentMediaKind;
      mediaId: string;
      caption?: string;
      filename?: string;
      contextMessageId?: string;
    }): Promise<{ id: string; status: "sent" }> {
      if (!isValidWhatsAppAgentUserId(send.to)) {
        throw new DeliveryProviderError(
          "WhatsAppAgent",
          "invalid_recipient",
          false,
        );
      }
      const mediaPayload: Record<string, unknown> = { id: send.mediaId };
      if (
        send.caption &&
        (send.type === "image" ||
          send.type === "video" ||
          send.type === "document")
      ) {
        mediaPayload.caption = Array.from(send.caption)
          .slice(0, WHATSAPP_AGENT_CAPTION_LIMIT)
          .join("");
      }
      if (send.filename && send.type === "document") {
        mediaPayload.filename = send.filename;
      }
      const res = await requestJson(
        "/messages",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: send.to,
            type: send.type,
            ...(send.contextMessageId
              ? { context: { message_id: send.contextMessageId } }
              : {}),
            [send.type]: mediaPayload,
          }),
        },
        "messages",
        "messages",
      );
      const messages = Array.isArray(res.body?.messages)
        ? res.body.messages
        : [];
      const first = messages[0] as { id?: unknown } | undefined;
      if (!first || typeof first.id !== "string" || !first.id) {
        throw new DeliveryProviderError(
          "WhatsAppAgent",
          "missing_message_id",
          true,
        );
      }
      return { id: first.id, status: "sent" as const };
    },

    async markReadAndTyping(params: {
      messageId: string;
      typing?: boolean;
    }): Promise<{ success: boolean }> {
      const res = await requestJson(
        "/statuses",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            status: "read",
            message_id: params.messageId,
            ...(params.typing ? { typing_indicator: { type: "text" } } : {}),
          }),
        },
        "statuses",
        "statuses",
      );
      return { success: res.body?.success === true };
    },

    async uploadMedia(params: {
      bytes: Uint8Array;
      mimeType: string;
      kind: WhatsAppAgentMediaKind;
      filename?: string;
    }): Promise<{ id: string }> {
      const limit = WHATSAPP_AGENT_MEDIA_LIMITS[params.kind];
      if (params.bytes.byteLength > limit) {
        throw new DeliveryProviderError(
          "WhatsAppAgent",
          "media_too_large",
          false,
        );
      }
      const form = new FormData();
      form.set("messaging_product", "whatsapp");
      form.set("type", params.mimeType);
      const copy = new Uint8Array(params.bytes.byteLength);
      copy.set(params.bytes);
      const blob = new Blob([copy], { type: params.mimeType });
      form.set("file", blob, params.filename ?? "upload");
      const res = await requestJson(
        "/media",
        {
          method: "POST",
          body: form,
        },
        "media",
        "media_upload",
      );
      if (typeof res.body?.id !== "string" || !res.body.id) {
        throw new DeliveryProviderError(
          "WhatsAppAgent",
          "invalid_response",
          true,
        );
      }
      return { id: res.body.id };
    },

    async getMediaMetadata(
      mediaId: string,
    ): Promise<WhatsAppAgentMediaMetadata> {
      const res = await requestJson(
        `/media/${encodeURIComponent(mediaId)}`,
        { method: "GET" },
        "media",
        "media_get",
      );
      const url = typeof res.body?.url === "string" ? res.body.url : "";
      if (!url) {
        throw new DeliveryProviderError(
          "WhatsAppAgent",
          "invalid_response",
          true,
        );
      }
      return {
        id: typeof res.body?.id === "string" ? res.body.id : mediaId,
        url,
        mimeType:
          typeof res.body?.mime_type === "string" ? res.body.mime_type : null,
        sha256: typeof res.body?.sha256 === "string" ? res.body.sha256 : null,
        fileSize:
          typeof res.body?.file_size === "number" ? res.body.file_size : null,
      };
    },

    async downloadMedia(params: {
      mediaId: string;
      kind?: WhatsAppAgentMediaKind;
      maxBytes?: number;
    }): Promise<WhatsAppAgentDownloadedMedia> {
      const maxBytes =
        params.maxBytes ??
        WHATSAPP_AGENT_MEDIA_LIMITS[params.kind ?? "document"];
      const meta = await this.getMediaMetadata(params.mediaId);
      if (!isAllowedWhatsAppAgentMediaUrl(meta.url, extraAllowedHosts)) {
        throw new DeliveryProviderError(
          "WhatsAppAgent",
          "media_host_not_allowed",
          false,
        );
      }
      if (meta.fileSize !== null && meta.fileSize > maxBytes) {
        throw new DeliveryProviderError(
          "WhatsAppAgent",
          "media_too_large",
          false,
        );
      }
      const deadline = now() + requestTimeoutMs;
      const visited = new Set<string>();
      let currentUrl = new URL(meta.url).href;
      visited.add(currentUrl);
      let redirects = 0;
      let response: Response;

      while (true) {
        const remainingMs = deadline - now();
        if (remainingMs <= 0) {
          throw new DeliveryProviderError(
            "WhatsAppAgent",
            "network_error",
            true,
          );
        }
        try {
          response = await wire(currentUrl, {
            method: "GET",
            redirect: "manual",
            signal: AbortSignal.timeout(remainingMs),
            headers: authHeader(),
          });
        } catch {
          throw new DeliveryProviderError(
            "WhatsAppAgent",
            "network_error",
            true,
          );
        }

        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel().catch(() => undefined);
          if (redirects >= MAX_MEDIA_REDIRECTS) {
            throw new DeliveryProviderError(
              "WhatsAppAgent",
              "media_rejected",
              false,
            );
          }
          const location = response.headers.get("location")?.trim() ?? "";
          if (!location) {
            throw new DeliveryProviderError(
              "WhatsAppAgent",
              "media_rejected",
              false,
            );
          }
          let nextUrl: string;
          try {
            nextUrl = new URL(location, currentUrl).href;
          } catch {
            throw new DeliveryProviderError(
              "WhatsAppAgent",
              "media_rejected",
              false,
            );
          }
          if (!isAllowedWhatsAppAgentMediaUrl(nextUrl, extraAllowedHosts)) {
            throw new DeliveryProviderError(
              "WhatsAppAgent",
              "media_rejected",
              false,
            );
          }
          if (visited.has(nextUrl)) {
            throw new DeliveryProviderError(
              "WhatsAppAgent",
              "media_rejected",
              false,
            );
          }
          visited.add(nextUrl);
          currentUrl = nextUrl;
          redirects += 1;
          continue;
        }

        break;
      }

      if (!response.ok) {
        let errBody: unknown = null;
        try {
          errBody = await response.clone().json();
        } catch {
          // Ignore non-JSON error bodies.
        }
        throw mapWhatsAppAgentError(response.status, errBody, "media");
      }
      const contentLengthHeader = response.headers.get("content-length");
      if (contentLengthHeader) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxBytes) {
          await response.body?.cancel().catch(() => undefined);
          throw new DeliveryProviderError(
            "WhatsAppAgent",
            "media_too_large",
            false,
          );
        }
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = response.body?.getReader();
      if (reader) {
        try {
          while (true) {
            if (now() >= deadline) {
              await reader.cancel().catch(() => undefined);
              throw new DeliveryProviderError(
                "WhatsAppAgent",
                "network_error",
                true,
              );
            }
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
              await reader.cancel().catch(() => undefined);
              throw new DeliveryProviderError(
                "WhatsAppAgent",
                "media_too_large",
                false,
              );
            }
            chunks.push(value);
          }
        } catch (err) {
          if (err instanceof DeliveryProviderError) throw err;
          throw new DeliveryProviderError(
            "WhatsAppAgent",
            "network_error",
            true,
          );
        }
      } else {
        let buf: Uint8Array;
        try {
          if (now() >= deadline) {
            throw new DeliveryProviderError(
              "WhatsAppAgent",
              "network_error",
              true,
            );
          }
          buf = new Uint8Array(await response.arrayBuffer());
        } catch (err) {
          if (err instanceof DeliveryProviderError) throw err;
          throw new DeliveryProviderError(
            "WhatsAppAgent",
            "network_error",
            true,
          );
        }
        if (buf.byteLength > maxBytes) {
          throw new DeliveryProviderError(
            "WhatsAppAgent",
            "media_too_large",
            false,
          );
        }
        chunks.push(buf);
        total = buf.byteLength;
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return {
        bytes,
        mimeType: meta.mimeType ?? response.headers.get("content-type"),
        sha256: meta.sha256,
        sizeBytes: total,
      };
    },

    async deleteMedia(mediaId: string): Promise<{ success: boolean }> {
      const res = await requestJson(
        `/media/${encodeURIComponent(mediaId)}`,
        { method: "DELETE" },
        "media",
        "media_delete",
      );
      return { success: res.body?.success === true };
    },
  };
}
