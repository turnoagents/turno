import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Whether a host, resolved, is somewhere this server must not connect on somebody's behalf.
 *
 * THE STRING IS NOT THE ADDRESS (#405, S-05). `customUrlRefusal` already refuses `localhost`,
 * address literals and internal suffixes, and it is right to: those are what a person types when
 * they mean their own machine. But `169.254.169.254.nip.io` and `localtest.me` are ordinary public
 * names that RESOLVE to the metadata service and to loopback, and a text filter cannot see that.
 * This file asks the resolver and judges the answers, which is the only place the truth is.
 *
 * THE RANGES ARE THE SAME ONES the CopilotKit downloader refuses (`url-download.mjs`), written here
 * because that policy is not exported: its public export is a download function, not a predicate, and
 * a second opinion about what "public" means is worse than one list kept in one place.
 *
 * NOTHING HERE CONNECTS. It resolves, judges, and hands the address back, so a caller that wants to
 * pin the connection to the checked IP can. A caller that only stores a URL asks
 * {@link publicHostRefusal} and keeps its existing connection code.
 */

/** One answer from the resolver. */
export type ResolvedAddress = { address: string; family: number };

const NON_PUBLIC_V4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];
const NON_PUBLIC_V6: [string, number][] = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
];

function inV4Cidr(address: string, base: string, prefix: number): boolean {
  const toInt = (ip: string) =>
    ip.split(".").reduce((value, part) => (value << 8) + Number(part), 0) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (toInt(address) & mask) === (toInt(base) & mask);
}

/**
 * The eight 16-bit groups of an IPv6 literal, or null when it cannot be read.
 *
 * Handles the two spellings a resolver or a URL can hand back that a plain `split(":")` gets wrong:
 * `::` standing for a run of zero groups, and an IPv4 address in the last 32 bits (`::ffff:127.0.0.1`).
 * A zone id (`fe80::1%en0`) is not part of the address and is dropped here; `isPublicAddress` refuses
 * the zone separately, because it is a link-local spelling.
 */
function v6Groups(address: string): number[] | null {
  let text = address.replace(/%25|%.*$/, "");
  if (text.includes(".")) {
    // The last colon-delimited piece is a dotted quad: rewrite it as two hexadecimal groups.
    const colon = text.lastIndexOf(":");
    if (colon < 0) return null;
    const quad = text.slice(colon + 1);
    if (isIP(quad) !== 4) return null;
    const [a, b, c, d] = quad.split(".").map(Number);
    text = `${text.slice(0, colon + 1)}${(((a << 8) | b) & 0xffff).toString(16)}:${(((c << 8) | d) & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const groups = part.split(":");
    const values: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
      values.push(Number.parseInt(group, 16));
    }
    return values;
  };
  const left = parse(halves[0] ?? "");
  const right = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const zeros = 8 - left.length - right.length;
  if (zeros < 1) return null;
  return [...left, ...Array(zeros).fill(0), ...right];
}

function v6Value(address: string): bigint | null {
  const groups = v6Groups(address);
  if (!groups) return null;
  return groups.reduce((value, group) => (value << 16n) | BigInt(group), 0n);
}

/**
 * Whether two IPv6 addresses share their first `prefix` bits.
 *
 * COMPARED AS 128 BITS, NOT AS NIBBLES (#405). The previous version rounded the prefix up to whole
 * hexadecimal digits, which is wrong for every prefix that is not a multiple of four: at /3 it
 * compared one nibble, so `3fff::` (global) looked like `2000::` and was refused, and at /23 it
 * compared six nibbles, so `2001:100::` escaped the reserved `2001::/23` entirely. Both were the
 * same mistake — turning a bit count into a digit count — and both are fixed by masking the value.
 */
function inV6Cidr(address: string, base: string, prefix: number): boolean {
  const value = v6Value(address);
  const network = v6Value(base);
  if (value === null || network === null) return false;
  if (prefix <= 0) return true;
  if (prefix >= 128) return value === network;
  const mask = ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - prefix)) - 1n);
  return (value & mask) === (network & mask);
}

/**
 * The IPv4 address an IPv6 literal carries in its low 32 bits, if it carries one.
 *
 * Three prefixes put a whole IPv4 address there and all three reach it: `::ffff:0:0/96` is what a
 * dual-stack socket uses, `64:ff9b::/96` is NAT64, and `::/96` is the deprecated compatible form.
 * `::` and `::1` also have zeros in the top 96 bits but are not addressed this way — their low bits
 * are 0.0.0.0 and 0.0.0.1, which no host routes to — so only the mapped and NAT64 forms are
 * converted here, and the rest stay IPv6.
 */
function embeddedIpv4(address: string): string | null {
  const groups = v6Groups(address);
  if (!groups) return null;
  const [a, b, c, d, e, f, high, low] = groups;
  const zeros = a === 0 && b === 0 && c === 0 && d === 0 && e === 0;
  const mapped = zeros && f === 0xffff;
  const nat64 =
    a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0;
  if (!mapped && !nat64) return null;
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/**
 * True when this literal address is one the server must not reach: loopback, private, link-local,
 * multicast, documentation and the rest of the reserved space.
 *
 * An address it cannot parse is treated as NOT public: a resolver that hands back something odd is
 * a resolver whose answer this cannot vouch for.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return !NON_PUBLIC_V4.some(([base, prefix]) =>
      inV4Cidr(address, base, prefix),
    );
  }
  if (family === 6) {
    if (address.includes("%")) return false; // a zone id is a link-local spelling.
    /*
     * AN IPv4 ADDRESS WEARING IPv6 SPELLING IS STILL THAT IPv4 ADDRESS (#405). `::ffff:127.0.0.1`
     * and `64:ff9b::169.254.169.254` reach loopback and the metadata service on a dual-stack or
     * NAT64 network, so judging them as "some global IPv6 address" would wave them through. The
     * embedded quad is judged by the IPv4 rules instead.
     */
    const embedded = embeddedIpv4(address);
    if (embedded) return isPublicAddress(embedded);
    const global = inV6Cidr(address, "2000::", 3);
    return (
      global &&
      !NON_PUBLIC_V6.some(([base, prefix]) => inV6Cidr(address, base, prefix))
    );
  }
  return false;
}

/** What the resolver said, or a refusal sentence when it could not be asked. */
export type HostResolution =
  | { ok: true; addresses: ResolvedAddress[] }
  | {
      ok: false;
      reason: string;
      /**
       * The resolver had no answer at all, rather than an answer on the wrong network.
       *
       * The distinction matters at STORAGE time and nowhere else: a name that does not resolve right
       * now may resolve tomorrow, and refusing to save it would make adding a server depend on the
       * DNS of the moment. The connection is what decides, and it resolves again and pins.
       */
      unresolved?: true;
    };

/** The answer a local hostname gets when plain http is on the table but DNS points it outside. */
export const LOCAL_HTTP_PUBLIC_ANSWER_REFUSAL =
  "That local address resolves to a public address, so plain http is not accepted for it.";

/**
 * The addresses the CEO's rule admits for plain http: loopback, the three RFC 1918 IPv4 blocks and
 * IPv6's unique-local `fd00::/8`. Link-local, CGNAT, multicast and the rest stay out, even though
 * they are "private" in a looser sense: `169.254.169.254` is the metadata service.
 */
export function isLocalHttpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return (
      inV4Cidr(address, "127.0.0.0", 8) ||
      inV4Cidr(address, "10.0.0.0", 8) ||
      inV4Cidr(address, "172.16.0.0", 12) ||
      inV4Cidr(address, "192.168.0.0", 16)
    );
  }
  if (family === 6) {
    const embedded = embeddedIpv4(address);
    if (embedded) return isLocalHttpAddress(embedded);
    return address === "::1" || inV6Cidr(address, "fd00::", 8);
  }
  return false;
}

/**
 * Whether a hostname is one the personal edition may reach over plain http: loopback, the Docker
 * host gateway, the three RFC 1918 blocks, `fd00::/8`, and the `.local` mDNS suffix. `localhost`
 * is a name, not an address, so the caller still resolves it and judges the answer.
 */
export function isLocalHttpHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
    .toLowerCase();
  if (host === "localhost" || host === "host.docker.internal") return true;
  if (host.endsWith(".local")) return true;
  return isIP(host) !== 0 && isLocalHttpAddress(host);
}

export type HostResolver = typeof lookup;

/**
 * Resolves `hostname` and judges every answer.
 *
 * EVERY ANSWER, not the first: a name that resolves to one public and one private address would
 * otherwise be a coin toss decided by the resolver's order, and the request would follow whichever
 * came back. A name with no answers is refused for the same reason.
 *
 * `allowLocalHttp` is the personal edition's local-MCP rule. It is deliberately not the same switch
 * as `allowPrivateHosts`: it admits only {@link isLocalHttpAddress} answers, and refuses a name that
 * resolves to a public address, so a public name cannot wear a local one's clothes.
 */
export async function resolvePublicHost(
  hostname: string,
  options: {
    resolve?: HostResolver;
    /**
     * The deployment's deliberate exception: return the addresses even when they are private, so a
     * caller that pins the connection can still connect to what its own network resolves to. Absent,
     * a private answer is a refusal.
     */
    allowPrivateHosts?: boolean;
    /** The personal edition's plain-http local rule. See {@link isLocalHttpAddress}. */
    allowLocalHttp?: boolean;
    /**
     * Whether `OPENBOT_ALLOW_LOOPBACK_MCP=1` may admit loopback literals (`127.0.0.1` / `::1`).
     * Defaults to `true` for MCP callers; non-MCP callers such as SSH pass `false` so the MCP dev
     * switch never opens SSH to loopback (#815).
     */
    allowLoopbackMcp?: boolean;
  } = {},
): Promise<HostResolution> {
  const name = hostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!name) return { ok: false, reason: "That address has no host." };
  // A literal is judged directly: a resolver round trip would only echo it.
  if (isIP(name)) {
    if (options.allowLocalHttp)
      return isLocalHttpAddress(name)
        ? { ok: true, addresses: [{ address: name, family: isIP(name) }] }
        : { ok: false, reason: LOCAL_HTTP_PUBLIC_ANSWER_REFUSAL };
    return isPublicAddress(name) ||
      options.allowPrivateHosts ||
      /*
       * The MCP floor's own development exception (`OPENBOT_ALLOW_LOOPBACK_MCP=1`): a server run
       * on this machine's loopback, for a developer or the end-to-end tests. It admits the two
       * loopback literals and nothing else; every private address stays refused, and callers that
       * opt out (`allowLoopbackMcp: false`, e.g. SSH) never inherit it.
       */
      (options.allowLoopbackMcp !== false &&
        process.env.OPENBOT_ALLOW_LOOPBACK_MCP === "1" &&
        (name === "127.0.0.1" || name === "::1"))
      ? { ok: true, addresses: [{ address: name, family: isIP(name) }] }
      : {
          ok: false,
          reason:
            "That address is on this server's own network, not a public one.",
        };
  }
  const resolver = options.resolve ?? lookup;
  let answers: { address: string; family: number }[];
  try {
    answers = await resolver(name, { all: true, verbatim: true });
  } catch {
    return {
      ok: false,
      reason: "That host name could not be resolved.",
      unresolved: true,
    };
  }
  if (!Array.isArray(answers) || answers.length === 0)
    return {
      ok: false,
      reason: "That host name could not be resolved.",
      unresolved: true,
    };
  if (options.allowLocalHttp) {
    const rejected = answers.filter(
      (answer) => !isLocalHttpAddress(answer.address),
    );
    return rejected.length > 0
      ? { ok: false, reason: LOCAL_HTTP_PUBLIC_ANSWER_REFUSAL }
      : { ok: true, addresses: answers };
  }
  const rejected = options.allowPrivateHosts
    ? []
    : answers.filter((answer) => !isPublicAddress(answer.address));
  if (rejected.length > 0)
    return {
      ok: false,
      reason:
        "That host name resolves to an address on this server's own network, not a public one.",
    };
  return { ok: true, addresses: answers };
}

/**
 * The sentence an administrator sees when a stored URL's host is not a public one, or null.
 *
 * `allowPrivateHosts` is the existing, deliberate exception: a deployment that points Bots at its own
 * MCP server on its own network said so when it configured the deployment, and this must not take
 * that away. It is the same switch the endpoint rules already read.
 */
export async function privateHostRefusal(
  url: URL,
  options: {
    allowPrivateHosts?: boolean;
    allowLocalHttp?: boolean;
    resolve?: HostResolver;
  } = {},
): Promise<string | null> {
  if (options.allowPrivateHosts) return null;
  const resolved = await resolvePublicHost(url.hostname, options);
  return resolved.ok ? null : resolved.reason;
}
