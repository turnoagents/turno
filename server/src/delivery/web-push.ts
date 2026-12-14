import { isIP } from "node:net";
import * as webpush from "web-push";
import { DELIVERY_REQUEST_TIMEOUT_MS } from "../timeouts";
import {
  type DeliveryKind,
  DeliveryProviderError,
  DeliveryRefusedError,
} from "./types";

/**
 * The browser's Web Push service, reached with VAPID.
 *
 * The browser subscription is the address: its endpoint plus the two keys it generated. VAPID is
 * only how the push service knows the sender; the same deployment keys sign every browser.
 */
export type WebPushTransport = {
  send(input: {
    subscription: { endpoint: string; p256dh: string; auth: string };
    title: string;
    body: string;
    channelId: string;
    kind: DeliveryKind;
    requestId?: string | null;
  }): Promise<{ id: string; status: "accepted" }>;
};

/**
 * The push services a browser subscription may name.
 *
 * The endpoint is a URL a signed-in person can write, and the server POSTs to it on every notice.
 * Without this list any host on the person's network — the metadata service, an internal admin —
 * would be a valid destination. Exact hosts, or a subdomain of a listed service, never a suffix
 * that merely ends with the name: `fcm.googleapis.com.evil.tld` is another host.
 */
const WEB_PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  // Chrome on some platforms still subscribes through a numbered FCM shard, `jmt17.google.com`.
  /^jmt\d+\.google\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
] as const;

/** Whether a subscription endpoint is one of the four browser push services. */
export function isAllowedWebPushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  )
    return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // A literal address is never a push service, and IPv6 arrives with brackets on `hostname`.
  if (!host || host.startsWith("[") || isIP(host) !== 0) return false;
  return WEB_PUSH_HOSTS.some((allowed) => allowed.test(host));
}

/**
 * The words of a notice, in one place for every push transport.
 *
 * A push service is another company's server, so the notice says that something happened and where
 * to open it, never the Bot's answer. `title` is the Bot's name when the router can resolve it.
 */
export function webPushNotice(input: {
  kind: DeliveryKind;
  botName?: string | null;
  locale?: string;
}): { title: string; body: string } {
  const en = (input.locale ?? "pt-BR").toLowerCase().startsWith("en");
  return {
    title: input.botName?.trim() || "Turno",
    body:
      input.kind === "reply"
        ? en
          ? "Replied in the conversation"
          : "Respondeu na conversa"
        : en
          ? "Needs you"
          : "Precisa de você",
  };
}

/**
 * Where a click on the notice goes, in the web app rather than the native one.
 *
 * A reply opens its conversation. A question or an approval opens the same conversation, where it
 * is answered inline. A ping has no single conversation, so it opens the roster's Needs you list.
 */
export function webPushUrl(input: {
  channelId: string;
  kind: DeliveryKind;
  requestId?: string | null;
}): string {
  if (input.kind === "attention") return "/bots";
  const query = input.requestId
    ? `?requestId=${encodeURIComponent(input.requestId)}`
    : "";
  return `/channel/${encodeURIComponent(input.channelId)}${query}`;
}

export function createWebPushTransport(config: {
  publicKey: string;
  privateKey: string;
  subject: string;
  /** Test seam; production uses the library's send. */
  send?: typeof webpush.sendNotification;
}) {
  const send = config.send ?? webpush.sendNotification;
  return {
    async send(input: {
      subscription: { endpoint: string; p256dh: string; auth: string };
      title: string;
      body: string;
      channelId: string;
      kind: DeliveryKind;
      requestId?: string | null;
    }) {
      if (!isAllowedWebPushEndpoint(input.subscription.endpoint))
        throw new DeliveryRefusedError(
          "Push endpoint not allowed.",
          "push_endpoint_not_allowed",
        );
      const payload = JSON.stringify({
        title: input.title,
        body: Array.from(input.body).slice(0, 200).join(""),
        url: webPushUrl(input),
        kind: input.kind,
        tag: `openbot-${input.channelId}`,
      });
      try {
        await send(
          {
            endpoint: input.subscription.endpoint,
            keys: {
              p256dh: input.subscription.p256dh,
              auth: input.subscription.auth,
            },
          },
          payload,
          {
            TTL: 60 * 60,
            timeout: DELIVERY_REQUEST_TIMEOUT_MS,
            vapidDetails: {
              subject: config.subject,
              publicKey: config.publicKey,
              privateKey: config.privateKey,
            },
          },
        );
      } catch (error) {
        const status =
          error instanceof webpush.WebPushError ? error.statusCode : 0;
        /*
         * 404 and 410 are the push service saying this subscription no longer exists. They are
         * the only answer that tells us to forget it; every other failure may be temporary and
         * leaves the row for the next attempt.
         */
        if (status === 404 || status === 410)
          throw new DeliveryProviderError(
            "WebPush",
            "subscription_gone",
            false,
          );
        throw new DeliveryProviderError(
          "WebPush",
          status ? `HTTP_${status}` : "network_error",
          status === 0 || status >= 500,
        );
      }
      return { id: "", status: "accepted" as const };
    },
  };
}
