import {
  CLIENT_UPDATE_REQUIRED,
  type ClientKind,
} from "@openbot/shared/client-version";

/** The app the server refused, as its answer said it. */
export type ClientRefusal = {
  client: ClientKind;
  version: string;
  minimumVersion: string;
  downloadUrl?: string;
};

let current: ClientRefusal | null = null;
const listeners = new Set<() => void>();

function announce(): void {
  for (const listener of listeners) listener();
}

/** The refusal this tab met, or null. Read by the gate around every route. */
export function clientRefusal(): ClientRefusal | null {
  return current;
}

/** Subscribe to the refusal changing, as `useSyncExternalStore` wants. */
export function subscribeClientRefusal(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function kindOf(value: unknown): ClientKind | null {
  return value === "web" ||
    value === "desktop" ||
    value === "mobile" ||
    value === "recorder"
    ? value
    : null;
}

/**
 * Remember an answer that refused this app for being too old. Returns whether it was one, so the
 * caller can keep the refusal as an error value rather than turning it into a generic failure.
 *
 * A body that says `CLIENT_UPDATE_REQUIRED` but does not name the app is still a refusal: the
 * screen can say "update" without knowing which app the server meant.
 */
export function noteClientRefusal(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const payload = body as Record<string, unknown>;
  if (payload.error !== CLIENT_UPDATE_REQUIRED) return false;
  const client = kindOf(payload.client);
  if (!client) return false;
  const version = typeof payload.version === "string" ? payload.version : "";
  const minimumVersion =
    typeof payload.minimumVersion === "string" ? payload.minimumVersion : "";
  current = {
    client,
    version,
    minimumVersion,
    ...(typeof payload.downloadUrl === "string"
      ? { downloadUrl: payload.downloadUrl }
      : {}),
  };
  announce();
  return true;
}

/** Forget a refusal, after the page was reloaded into a build the server serves. */
export function clearClientRefusal(): void {
  if (current === null) return;
  current = null;
  announce();
}
