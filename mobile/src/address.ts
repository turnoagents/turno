/**
 * WHAT AN ADDRESS IS, WITHOUT TOUCHING THE PHONE (`MOBILE-APP` #122).
 *
 * Kept apart from `server.ts` on purpose: this is the part with the rules — what HTTPS is required,
 * what a QR code may carry — and it is the part worth testing. `server.ts` adds the device's own
 * storage, which needs a phone to run.
 */

/** Development builds accept http on a private network; a release build never does. */
function allowsCleartext(): boolean {
  // `__DEV__` is defined by React Native; absent (in a test runner) means a release's rule.
  return typeof __DEV__ !== "undefined" && __DEV__;
}

/** A host only reachable from this machine or its own network: loopback, .local, or RFC 1918. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost") ||
    host.endsWith(".ts.net")
  )
    return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host))
    return true;
  // 172.16.0.0 – 172.31.255.255
  const private172 = host.match(/^172\.(\d{1,3})\./);
  return (
    private172 !== null &&
    Number(private172[1]) >= 16 &&
    Number(private172[1]) <= 31
  );
}

export type ServerAddress =
  | { ok: true; url: string }
  | { ok: false; reason: "empty" | "invalid" | "insecure" };

/**
 * WHAT A PERSON TYPED OR SCANNED, as the address to use. Accepts a bare host
 * (`turno.tailnet.ts.net`) and fills in `https://`, since that is what a QR code from the desktop
 * carries and nobody types a scheme. Credentials, query and fragment are refused: the address is an
 * origin, not a page.
 */
export function parseServerAddress(input: string): ServerAddress {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  let url: URL;
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname && url.pathname !== "/")
  )
    return { ok: false, reason: "invalid" };
  if (
    url.protocol === "http:" &&
    !(allowsCleartext() && isPrivateHost(url.hostname))
  )
    return { ok: false, reason: "insecure" };
  return { ok: true, url: url.origin };
}

/**
 * WHETHER THE CONNECT BUTTON MAY BE PRESSED (`MOBILE-APP` #122, Iris's v3.1).
 *
 * The approved screen draws the button off until there is something to connect to, so the rule is
 * one line and not a matter of taste: an address that this app would actually accept. Kept here,
 * beside the parser it uses, so the button cannot drift from what connecting does — and so the
 * rule can be tested without a screen.
 */
export function connectEnabled(input: string): boolean {
  return parseServerAddress(input).ok;
}

/** What a QR from the desktop carries: an address, and sometimes a one-time pairing code. */
export type PairingLink = {
  address: string;
  /** The code that trades for a session, when the desktop sent one. */
  code: string | null;
};

/**
 * WHAT THE DESKTOP'S QR CARRIES (`turno://connect?url=…#code=…`).
 *
 * The code travels in the FRAGMENT, which no browser sends to a server and no proxy logs. It is a
 * one-time code with a few minutes of life, never the session token itself: the phone trades it for
 * a session of its own, so the desktop's session is not what walks around in a screenshot.
 *
 * NOTHING IS APPLIED HERE. This reads the link; the screen shows the address and asks before the app
 * switches to it, because a QR from a stranger must never move the app somewhere on its own.
 */
export function pairingFromLink(link: string): PairingLink | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "turno:" || url.hostname !== "connect") return null;
  if (url.username || url.password || (url.pathname && url.pathname !== "/"))
    return null;
  const address = url.searchParams.get("url");
  if (!address) return null;
  const parsed = parseServerAddress(address);
  if (!parsed.ok) return null;
  const code = new URLSearchParams(url.hash.replace(/^#/, "")).get("code");
  // A code is opaque here: long enough to be one, bounded so a QR cannot carry a payload.
  const bounded = code && code.length >= 8 && code.length <= 200 ? code : null;
  return { address: parsed.url, code: bounded };
}

/**
 * IS THIS ADDRESS THE QR CODE'S LINK (`turno://connect?url=…`), and which address is in it? Kept for
 * the callers that only want the address; `pairingFromLink` is the one the connect screen uses.
 */
export function addressFromLink(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "turno:" || url.hostname !== "connect") return null;
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.pathname && url.pathname !== "/")
  )
    return null;
  const address = url.searchParams.get("url");
  if (!address) return null;
  const parsed = parseServerAddress(address);
  return parsed.ok ? parsed.url : null;
}
