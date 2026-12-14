import { browserDeviceInput, deviceOf } from "@openbot/shared/device";
import { tryClient } from "@/lib/client";

/**
 * Web Push in the browser (#282): what this page can do, the server's public key, and the
 * subscription this browser holds.
 *
 * The routes are the ones in the #282 brief: `GET /api/push/web/key`,
 * `POST /api/push/web/subscribe` and `DELETE /api/push/web/subscribe`. The last two carry the
 * browser's own `PushSubscription` as JSON (`{ endpoint, keys: { p256dh, auth } }`), never a token
 * of ours; the subscription is a capability and is not kept anywhere in the page.
 *
 * The permission prompt is never raised here on load: only `enableWebPush` asks, from the person's
 * click. The service worker itself is registered at boot in `main.tsx`, and again here if a browser
 * somehow lost it.
 */

/** What this page can do at all. `install` is the iPhone outside a Home Screen app. */
export type WebPushSupport = "ok" | "install" | "unsupported" | "insecure";

export type WebPushEnvironment = {
  secure: boolean;
  serviceWorker: boolean;
  pushManager: boolean;
  notification: boolean;
  device: ReturnType<typeof deviceOf>;
};

/** Pure, so the iPhone and unsupported sentences have a test that does not fake a whole browser. */
export function webPushSupportOf(env: WebPushEnvironment): WebPushSupport {
  if (!env.secure) return "insecure";
  if (env.device.family === "ios" && env.device.install !== "installed")
    return "install";
  if (!env.serviceWorker || !env.pushManager || !env.notification)
    return "unsupported";
  return "ok";
}

export function browserWebPushSupport(): WebPushSupport {
  if (typeof window === "undefined") return "unsupported";
  return webPushSupportOf({
    secure: window.isSecureContext === true,
    serviceWorker: "serviceWorker" in navigator,
    pushManager: "PushManager" in window,
    notification: "Notification" in window,
    device: deviceOf(browserDeviceInput()),
  });
}

export type WebPushUiState =
  | "loading"
  | WebPushSupport
  | "denied"
  | "unavailable"
  | "off"
  | "on";

/** The single state the section draws. Permission is the browser's answer, never a guess. */
export function webPushUiState(input: {
  support: WebPushSupport;
  permission: NotificationPermission | "loading";
  subscribed: boolean;
  unavailable?: boolean;
}): WebPushUiState {
  if (input.permission === "loading") return "loading";
  if (input.support !== "ok") return input.support;
  if (input.unavailable) return "unavailable";
  if (input.permission === "denied") return "denied";
  return input.subscribed ? "on" : "off";
}

/** The refusal the screen knows how to word, with a stable code like the rest of the app. */
export class WebPushError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "WebPushError";
  }
}

async function refusal(response: Response): Promise<WebPushError> {
  const body = (await response.json().catch(() => null)) as {
    code?: unknown;
    error?: unknown;
  } | null;
  return new WebPushError(
    typeof body?.code === "string" ? body.code : "push.failed",
    typeof body?.error === "string" ? body.error : undefined,
  );
}

/**
 * The server's VAPID public key. `enabled: false` means this installation has no usable pair, which
 * the section words as "not set up here" rather than as the browser's fault.
 */
export async function fetchWebPushKey(): Promise<string> {
  const response = await tryClient("/api/push/web/key");
  if (!response.ok) throw await refusal(response);
  const body = (await response.json()) as {
    publicKey?: unknown;
    key?: unknown;
    enabled?: unknown;
  };
  if (body.enabled === false) throw new WebPushError("push.unavailable");
  const key =
    typeof body.publicKey === "string"
      ? body.publicKey
      : typeof body.key === "string"
        ? body.key
        : null;
  if (!key) throw new WebPushError("push.key_missing");
  return key;
}

export type WebPushSubscriptionJson = {
  endpoint: string;
  expirationTime: number | null;
  keys: { p256dh: string; auth: string };
};

export function subscriptionJson(
  subscription: PushSubscription,
): WebPushSubscriptionJson {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth)
    throw new WebPushError("push.invalid_subscription");
  return {
    endpoint: json.endpoint,
    expirationTime: json.expirationTime ?? null,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
  };
}

export async function registerWebPush(
  subscription: PushSubscription,
): Promise<void> {
  const response = await tryClient("/api/push/web/subscribe", {
    method: "POST",
    body: { subscription: subscriptionJson(subscription) },
  });
  if (!response.ok) throw await refusal(response);
}

export async function unregisterWebPush(endpoint: string): Promise<void> {
  const response = await tryClient("/api/push/web/subscribe", {
    method: "DELETE",
    body: { endpoint },
  });
  if (!response.ok) throw await refusal(response);
}

/** An unpadded base64url VAPID key as the bytes `pushManager.subscribe` wants. */
export function pushKeyBytes(key: string): Uint8Array<ArrayBuffer> {
  const normalized = key.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    "=",
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** How long a registration may take to activate before the section says so instead of waiting. */
const WORKER_READY_TIMEOUT_MS = 10_000;

/**
 * Wait for this registration to control the page, with an end.
 *
 * `navigator.serviceWorker.ready` has no timeout of its own. A worker whose install never finishes
 * — a script the server answers with the app's HTML is the usual way — leaves the promise pending
 * forever, and the switch stays on "Turning on…" with nothing to read. An already active
 * registration answers immediately, which is the ordinary case.
 */
async function waitForActive(
  registration: ServiceWorkerRegistration,
): Promise<void> {
  if (registration.active) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new WebPushError(
                "push.worker_timeout",
                "The browser did not finish starting the notification worker.",
              ),
            ),
          WORKER_READY_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * The worker that receives the pushes. The boot registers it already; this repeats the call only
 * when the registration is gone, so a person who cleared the site gets one chance to recover from
 * the section itself.
 */
export async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  if (!("serviceWorker" in navigator))
    throw new WebPushError("push.unsupported");
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing) {
    await waitForActive(existing);
    return existing;
  }
  const registered = await navigator.serviceWorker.register("/sw.js", {
    scope: "/",
  });
  await waitForActive(registered);
  return registered;
}

/** At boot, only in a production build and only on a secure page (HTTPS, or localhost). */
export function registerWebPushWorker(): void {
  if (!import.meta.env?.PROD) return;
  if (typeof window === "undefined" || window.isSecureContext !== true) return;
  // The desktop app already shows its own notifications; a web push worker there has no job.
  if ((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return;
  if (!("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
    // The section reads the missing registration and stays off; a failed boot must not break
    // the rest of the app.
  });
}
