/**
 * Telegram Bot API over plain HTTPS. No SDK and no session: `getUpdates` for a local install
 * (no public URL required) or `setWebhook` when DELIVERY_PUBLIC_URL is available.
 *
 * Bots cannot start a conversation with a user who never wrote; that is a Telegram rule and the
 * consent guard states it in our own words first. `/start <code>` is the pairing control message and
 * is consumed before any model turn.
 */
import { timingSafeEqual } from "node:crypto";
import { DELIVERY_REQUEST_TIMEOUT_MS } from "../timeouts";
import { DeliveryProviderError, type ProviderFetch } from "./types";

export const TELEGRAM_API_BASE = "https://api.telegram.org";
export const TELEGRAM_TEXT_LIMIT = 4_096;

export type TelegramUpdate = {
  updateId: number;
  chatId: string;
  userId: string | null;
  username: string | null;
  displayName: string | null;
  text: string;
  isBot: boolean;
};

export function verifyTelegramSecret(
  supplied: string | null,
  expected: string,
): boolean {
  if (!supplied) return false;
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The text turn of one update; edits, channel posts, bot senders and non-text updates are dropped. */
export function parseTelegramUpdate(update: unknown): TelegramUpdate | null {
  if (!update || typeof update !== "object" || Array.isArray(update))
    return null;
  const raw = update as Record<string, unknown>;
  const updateId = raw.update_id;
  const message = raw.message;
  if (typeof updateId !== "number" || !message || typeof message !== "object")
    return null;
  if (Array.isArray(message)) return null;
  const msg = message as Record<string, unknown>;
  const chat = msg.chat;
  if (!chat || typeof chat !== "object" || Array.isArray(chat)) return null;
  const chatId = (chat as { id?: unknown }).id;
  if (typeof chatId !== "number" && typeof chatId !== "string") return null;
  const from = msg.from;
  const user =
    from && typeof from === "object" && !Array.isArray(from)
      ? (from as Record<string, unknown>)
      : null;
  const text = typeof msg.text === "string" ? msg.text : "";
  if (!text) return null;
  const name =
    [user?.first_name, user?.last_name]
      .filter(
        (value): value is string => typeof value === "string" && Boolean(value),
      )
      .join(" ") || null;
  return {
    updateId,
    chatId: String(chatId),
    userId:
      typeof user?.id === "number" || typeof user?.id === "string"
        ? String(user.id)
        : null,
    username: typeof user?.username === "string" ? user.username : null,
    displayName: name,
    text,
    isBot: user?.is_bot === true,
  };
}

/** `/start code` or `/start` in a private chat. */
export function startCode(text: string): string | null {
  const match = text.trim().match(/^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(\S+))?$/);
  return match ? (match[1] ?? "") : null;
}

function splitTelegram(text: string): string[] {
  const points = Array.from(text);
  if (points.length <= TELEGRAM_TEXT_LIMIT) return [text];
  const out: string[] = [];
  for (let index = 0; index < points.length; index += TELEGRAM_TEXT_LIMIT)
    out.push(points.slice(index, index + TELEGRAM_TEXT_LIMIT).join(""));
  return out;
}

function telegramError(body: unknown, status: number): DeliveryProviderError {
  const description =
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    typeof (body as { description?: unknown }).description === "string"
      ? (body as { description: string }).description
      : "";
  if (status === 429) {
    const retry =
      body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      (body as { parameters?: { retry_after?: unknown } }).parameters
        ?.retry_after;
    return new DeliveryProviderError(
      "Telegram",
      typeof retry === "number" ? `rate_limited:${retry}` : "rate_limited",
    );
  }
  if (status === 403) return new DeliveryProviderError("Telegram", "blocked");
  if (status === 401)
    return new DeliveryProviderError("Telegram", "token_invalid");
  if (/chat not found/i.test(description))
    return new DeliveryProviderError("Telegram", "chat_not_found");
  if (/bot was blocked/i.test(description))
    return new DeliveryProviderError("Telegram", "blocked");
  return new DeliveryProviderError("Telegram", `HTTP_${status}`, status >= 500);
}

export type TelegramTransport = ReturnType<typeof createTelegramTransport>;

export function createTelegramTransport(input: {
  token: string;
  fetch?: ProviderFetch;
}) {
  const wire = input.fetch ?? fetch;
  const base = `${TELEGRAM_API_BASE}/bot${input.token}`;
  async function call(
    method: string,
    payload?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await wire(`${base}/${method}`, {
        method: "POST",
        signal: AbortSignal.timeout(DELIVERY_REQUEST_TIMEOUT_MS),
        headers: { "content-type": "application/json" },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
    } catch {
      throw new DeliveryProviderError("Telegram", "network_error", true);
    }
    let body: unknown = null;
    try {
      body = await response.clone().json();
    } catch {
      // The status below still names the failure.
    }
    if (!response.ok) throw telegramError(body, response.status);
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      (body as { ok?: unknown }).ok !== true
    )
      throw new DeliveryProviderError("Telegram", "invalid_response", true);
    return body as Record<string, unknown>;
  }

  return {
    config: {},
    async send(send: { id: string; address: string; text: string }) {
      let lastId = "";
      for (const part of splitTelegram(send.text)) {
        const body = await call("sendMessage", {
          chat_id: send.address,
          text: part,
          disable_web_page_preview: false,
        });
        const result = body.result;
        const id =
          result &&
          typeof result === "object" &&
          !Array.isArray(result) &&
          typeof (result as { message_id?: unknown }).message_id === "number"
            ? String((result as { message_id: number }).message_id)
            : null;
        if (!id)
          throw new DeliveryProviderError(
            "Telegram",
            "missing_message_id",
            true,
          );
        lastId = id;
      }
      return { id: lastId, status: "sent" as const };
    },
    async getMe() {
      const body = await call("getMe");
      const result = body.result;
      const username =
        result &&
        typeof result === "object" &&
        !Array.isArray(result) &&
        typeof (result as { username?: unknown }).username === "string"
          ? (result as { username: string }).username
          : null;
      const id =
        result &&
        typeof result === "object" &&
        !Array.isArray(result) &&
        typeof (result as { id?: unknown }).id === "number"
          ? String((result as { id: number }).id)
          : null;
      return { id, username };
    },
    async setWebhook(url: string, secretToken: string) {
      await call("setWebhook", {
        url,
        secret_token: secretToken,
        allowed_updates: ["message"],
      });
    },
    async deleteWebhook() {
      await call("deleteWebhook", { drop_pending_updates: false });
    },
    async getUpdates(offset: number, timeoutSeconds = 25) {
      const body = await call("getUpdates", {
        offset,
        timeout: timeoutSeconds,
        allowed_updates: ["message"],
      });
      const result = body.result;
      if (!Array.isArray(result)) return [];
      return result;
    },
  };
}
