/**
 * The origin the install command names (#392, #103, security).
 *
 * THE COMMAND IS A ROOT SHELL. `{ echo TURNO_CLAIM=…; echo TURNO_ACCOUNT_URL=…; curl -fsSL
 * <origin>/install-server.sh; } | sudo bash -s` runs whatever that URL answers with the server's
 * own privileges, so the origin is not cosmetic: an `http` one can be rewritten on the way, and the
 * rewrite runs as root. It must be `https`.
 *
 * WHERE IT COMES FROM, in order:
 * 1. Configured public address (`APP_URL` / `OPENBOT_PUBLIC_URL`), preferring a non-loopback address.
 *    When a deployment runs behind a proxy, the request arrives as `http`, and in the Mac desktop
 *    app or a local server the request arrives on `127.0.0.1`, which a remote VPS can never reach.
 * 2. Explicitly configured `http://localhost:<port>` in local development (only when no public URL
 *    is configured). Numeric loopback (`127.0.0.1`, `::1`) is never emitted in an install command.
 * 3. The request URL's own origin — ONLY when it is a non-loopback host, upgraded to `https`.
 * 4. Central account fallback: `https://app.turnoagents.com`.
 *
 * `X-Forwarded-Proto` AND `X-Forwarded-Host` ARE NEVER READ. Both headers are client-controlled on
 * an unauthenticated or misconfigured hop, so trusting them would let a forged header redirect a
 * root shell download.
 */

export const DEFAULT_ACCOUNT_ORIGIN = "https://app.turnoagents.com";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Whether a host is the person's own machine, where `http` is the only option. */
export function isLoopbackHost(host: string): boolean {
  const name = host.replace(/:\d+$/, "").toLowerCase();
  return LOOPBACK_HOSTS.has(name);
}

/**
 * `https` for a public host, `http` kept only for loopback. Unparseable input is returned untouched:
 * a value this function cannot read is a configuration error, not a place to invent a URL.
 */
export function secureOrigin(origin: string): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return origin;
  }
  if (url.protocol !== "http:") return url.origin;
  if (isLoopbackHost(url.host)) return url.origin;
  url.protocol = "https:";
  return url.origin;
}

function parseUrl(candidate: string | undefined): URL | null {
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.origin === "null") return null;
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * The origin the install command names, from the configured public address (`appUrl` / `publicUrl`)
 * and, failing that, from a non-loopback request URL — falling back to the central account URL
 * (`https://app.turnoagents.com`) so a VPS never receives a `127.0.0.1` address it cannot reach.
 */
export function resolveInstallOrigin(options: {
  appUrl?: string | undefined;
  publicUrl?: string | undefined;
  requestUrl?: string | undefined;
}): string {
  const configured = [parseUrl(options.appUrl), parseUrl(options.publicUrl)];

  // 1. Prefer any configured public (non-loopback) address.
  for (const url of configured) {
    if (url && !isLoopbackHost(url.host)) return secureOrigin(url.origin);
  }

  // 2. Keep explicit `localhost` for local development, but never emit `127.0.0.1` or `::1`.
  for (const url of configured) {
    if (url && url.hostname.toLowerCase() === "localhost") {
      return secureOrigin(url.origin);
    }
  }

  // 3. Fall back to the request URL only if it is a public (non-loopback) host.
  const request = parseUrl(options.requestUrl);
  if (request && !isLoopbackHost(request.host)) {
    return secureOrigin(request.origin);
  }

  // 4. Loopback request with no public URL configured: point to the central account.
  return DEFAULT_ACCOUNT_ORIGIN;
}
