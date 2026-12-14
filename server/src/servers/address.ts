import { isIP } from "node:net";
import { isNeverAllowedHostname } from "../computer/target";
import { isLocalHttpAddress, isPublicAddress } from "../network/public-host";

export class ServerAddressError extends Error {
  override name = "ServerAddressError";
}

/**
 * Carrier-grade NAT (`100.64.0.0/10`), where Tailscale and some home routers put their addresses.
 * `isLocalHttpAddress` covers RFC1918 and IPv6 ULA but deliberately leaves CGNAT out; here it is
 * legitimate because the server only stores the address for the app to connect to, never fetches it.
 */
function isCarrierGradeNat(address: string): boolean {
  if (isIP(address) === 4) {
    const [first, second] = address.split(".").map(Number);
    return first === 100 && second >= 64 && second <= 127;
  }
  if (isIP(address) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    return mapped ? isCarrierGradeNat(mapped[1]) : false;
  }
  return false;
}

/**
 * The address as the app's connected mode accepts one (#392, #404 M-02).
 *
 * THE CENTRAL SERVER DOES NOT FETCH THIS ADDRESS. `POST /api/servers/claim` normalises it, stores it
 * and later returns it to the person's app, which is the side that connects. There is no SSRF here:
 * the only destinations that must never be registered are cloud metadata (which would hand the
 * person's own app a credential endpoint) and link-local addresses. Private LAN (`10/8`, `172.16/12`,
 * `192.168/16`), Tailscale CGNAT (`100.64/10`) and IPv6 ULA (`fd00::/8`) are legitimate homes for a
 * person's own server and are accepted.
 *
 * The address is a URL with `https`, except loopback (`127.0.0.1`, `::1`, `localhost`), which keeps
 * `http` for the person's own machine. Names are accepted on their own merits: a `*.ts.net` MagicDNS
 * name and a `.local` home name are ordinary hostnames, not metadata.
 */
export function normaliseAddress(input: unknown): string {
  const typed = typeof input === "string" ? input.trim() : "";
  if (!typed) throw new ServerAddressError("An address is required.");
  const withScheme = typed.includes("://") ? typed : `https://${typed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ServerAddressError("That is not a valid address.");
  }
  if (url.username || url.password)
    throw new ServerAddressError("An address cannot carry a name or password.");
  if (!url.hostname)
    throw new ServerAddressError("That is not a valid address.");

  const canonicalHost = url.hostname.toLowerCase().replace(/\.+$/, "");
  const bareHost =
    canonicalHost.startsWith("[") && canonicalHost.endsWith("]")
      ? canonicalHost.slice(1, -1)
      : canonicalHost;
  const loopback =
    bareHost === "127.0.0.1" ||
    bareHost === "::1" ||
    canonicalHost === "localhost" ||
    canonicalHost.endsWith(".localhost");

  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new ServerAddressError("The address must use https.");

  if (isNeverAllowedHostname(url.hostname)) {
    throw new ServerAddressError(
      "That address holds cloud metadata credentials and cannot be registered as a server.",
    );
  }

  if (isIP(bareHost) !== 0 && !isAllowedAddress(bareHost)) {
    throw new ServerAddressError(
      "The address must be a public, private, carrier-grade NAT or this machine's loopback address.",
    );
  }

  return `${url.protocol}//${url.host}`;
}

function isAllowedAddress(address: string): boolean {
  return (
    isPublicAddress(address) ||
    isLocalHttpAddress(address) ||
    isCarrierGradeNat(address)
  );
}
