import { BlockList, isIP } from "node:net";

/**
 * The client address used by rate limits behind a reverse proxy.
 *
 * The socket peer is the only address a caller cannot write. A proxy on that peer is the only one
 * allowed to name the original client in `X-Forwarded-For`, and then the client is the last
 * address in that header that is not another trusted proxy. This is deliberately separate from
 * `callerOf`: that function answers "who connected", which protects loopback and single-user rules
 * and must keep trusting the socket alone.
 */
export type TrustedProxies = {
  matches(address: string): boolean;
};

function normalizeAddress(value: string): string | null {
  let address = value.trim();
  if (!address) return null;
  if (address.startsWith("[")) {
    const close = address.indexOf("]");
    if (close < 0) return null;
    address = address.slice(1, close);
  } else {
    // IPv4 with a port, and IPv6 without brackets with a port, are both ambiguous; only the
    // IPv4 form is accepted here. A plain IPv6 address has more than one colon.
    const colons = (address.match(/:/g) ?? []).length;
    if (colons === 1) address = address.slice(0, address.indexOf(":"));
  }
  address = address.replace(/^::ffff:/i, "");
  return isIP(address) ? address.toLowerCase() : null;
}

/** A validated set; an invalid CIDR makes startup fail instead of silently trusting nobody. */
export function parseTrustedProxyCidrs(
  raw: string | undefined,
): TrustedProxies {
  const entries = (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const blockList = new BlockList();
  for (const entry of entries) {
    const [address, prefixText, ...rest] = entry.split("/");
    if (!address || rest.length > 0)
      throw new Error(`TRUSTED_PROXY_CIDRS has an invalid CIDR: ${entry}`);
    const family =
      isIP(address) === 6 ? "ipv6" : isIP(address) === 4 ? "ipv4" : null;
    if (!family)
      throw new Error(`TRUSTED_PROXY_CIDRS has an invalid address: ${entry}`);
    const prefix =
      prefixText === undefined
        ? family === "ipv4"
          ? 32
          : 128
        : Number(prefixText);
    const maximum = family === "ipv4" ? 32 : 128;
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > maximum)
      throw new Error(`TRUSTED_PROXY_CIDRS has an invalid prefix: ${entry}`);
    blockList.addSubnet(address, prefix, family);
  }
  return {
    matches(address: string): boolean {
      const normalized = normalizeAddress(address);
      if (!normalized) return false;
      const family = isIP(normalized) === 6 ? "ipv6" : "ipv4";
      return blockList.check(normalized, family);
    },
  };
}

/**
 * The last address in a forwarded chain that is not a trusted proxy, or the socket when the
 * socket is not a trusted proxy or the chain cannot be read. A malformed entry falls back to the
 * socket rather than to a header value, so a forged suffix cannot become a client identity.
 */
export function clientAddressForLimits(input: {
  socketAddress?: string | null;
  forwardedFor?: string | null;
  trustedProxies: TrustedProxies;
}): string {
  const socket = normalizeAddress(input.socketAddress ?? "");
  if (!socket) return "unknown";
  if (!input.trustedProxies.matches(socket)) return socket;
  const chain = (input.forwardedFor ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(-32);
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const candidate = normalizeAddress(chain[index] ?? "");
    if (!candidate) return socket;
    if (input.trustedProxies.matches(candidate)) continue;
    return candidate;
  }
  return socket;
}

/** The exact browser origins allowed by the environment, apex and any www alias. */
export function siteOriginsFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): string[] {
  const raw = [environment.SITE_ORIGINS, environment.SITE_ORIGIN]
    .flatMap((value) => (value ?? "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  const origins: string[] = [];
  for (const value of raw) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`SITE_ORIGINS has an invalid origin: ${value}`);
    }
    if (parsed.origin !== value)
      throw new Error(`SITE_ORIGINS must name origins without paths: ${value}`);
    if (!origins.includes(parsed.origin)) origins.push(parsed.origin);
  }
  return origins;
}
