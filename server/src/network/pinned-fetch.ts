import type { LookupAddress, LookupOptions } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import {
  isLocalHttpHost,
  isPublicAddress,
  type ResolvedAddress,
  resolvePublicHost,
} from "./public-host";

/**
 * A `fetch` for somebody else's server that connects to the address it CHECKED (#405, S-05).
 *
 * THE NAME IS RESOLVED TWICE IN A PLAIN FETCH. `privateHostRefusal` asks the resolver, judges the
 * answers, and then hands the URL to `fetch` — which resolves the same name again, on its own, at
 * connect time. A name whose TTL is zero, or whose owner is watching for the request, answers
 * `93.184.216.34` to the check and `127.0.0.1` to the connection. That is DNS rebinding, and no
 * amount of judging the first answer closes it.
 *
 * SO THE JUDGED ADDRESS IS PINNED INTO THE SOCKET. This module resolves once, judges every answer,
 * and hands `node:http`/`node:https` a `lookup` that returns only those addresses and never asks DNS
 * again. The connection cannot land anywhere the check did not see.
 *
 * WHY NOT AN UNDICI DISPATCHER. That was the first design, and it does not work here: the server runs
 * on Bun (`docker/s6/s6-rc.d/api/run`), and Bun's `fetch` ignores `dispatcher` entirely — the
 * connection resolves the name itself, which is the exact hole being closed. `node:https` with a
 * pinned `lookup` is honoured by both runtimes and is the same technique the CopilotKit downloader
 * uses (`url-download.mjs`), so this deployment and its dependency agree on how to pin.
 *
 * REDIRECTS ARE NEVER FOLLOWED. The response is a 3xx and stays one: following it would send the
 * request — and, for an MCP call, the person's credential — to an address that was never checked.
 *
 * NOTHING HERE IS FOR arbitrary browsing. It exists for the one door that talks to a server somebody
 * configured, and it returns a `Response` so that door can keep using fetch-shaped code.
 */

/** What the pinned fetch may read. Deliberately the fetch surface the MCP client uses. */
export type PinnedFetch = (
  url: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type PinnedFetchOptions = {
  /**
   * The deployment's deliberate exception for its own network. When set, a private answer is not
   * refused — but the address is still pinned, so the connection is to what was resolved here.
   */
  allowPrivateHosts?: boolean;
  /**
   * The personal edition's plain-http local rule: an `http://` URL whose host is loopback, the
   * Docker host gateway, RFC 1918, `fd00::/8` or `.local` may connect, and the resolver's answers
   * must all be in those ranges. A public name is never admitted by this switch.
   */
  allowLocalHttp?: boolean;
  /** Injectable resolver, for tests and for a deployment with its own DNS view. */
  resolve?: (
    hostname: string,
    options: { all: true; verbatim: true },
  ) => Promise<ResolvedAddress[]>;
};

/** The lookup `node:http` calls instead of DNS: only the addresses already judged. */
function pinnedLookup(addresses: ResolvedAddress[]) {
  return (
    _hostname: string,
    options: LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ): void => {
    const raw = options?.family;
    const wanted = raw === "IPv4" ? 4 : raw === "IPv6" ? 6 : raw;
    const available =
      wanted === 4 || wanted === 6
        ? addresses.filter((answer) => answer.family === wanted)
        : addresses;
    const wantsAll = options !== undefined && "all" in options && options.all;
    if (available.length === 0) {
      callback(
        new Error("No checked address is available for this host."),
        "",
        4,
      );
      return;
    }
    if (wantsAll) {
      callback(
        null,
        available.map((answer) => ({
          address: answer.address,
          family: answer.family,
        })),
      );
      return;
    }
    callback(null, available[0]?.address ?? "", available[0]?.family);
  };
}

function headersOf(
  raw: Record<string, string | string[] | undefined>,
): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value))
      for (const one of value) headers.append(name, one);
    else headers.set(name, value);
  }
  return headers;
}

/** A request body the transport may hand us, as bytes plus the header Node needs. */
function bodyOf(body: RequestInit["body"]): {
  bytes: Uint8Array | undefined;
  contentType: string | null;
} {
  if (body === undefined || body === null) {
    return { bytes: undefined, contentType: null };
  }
  if (typeof body === "string") {
    return { bytes: new TextEncoder().encode(body), contentType: null };
  }
  if (body instanceof Uint8Array) return { bytes: body, contentType: null };
  if (body instanceof URLSearchParams) {
    return {
      bytes: new TextEncoder().encode(body.toString()),
      contentType: "application/x-www-form-urlencoded;charset=UTF-8",
    };
  }
  /*
   * A stream body is not something this door sends: every request it makes is a JSON-RPC message
   * already in memory. Refused rather than coerced, because `String(stream)` would send
   * "[object ReadableStream]" to somebody else's server and look like it worked.
   */
  throw new Error("This connection does not send a streaming request body.");
}

/**
 * Build the fetch.
 *
 * One resolution per request, and the answers are the whole truth for that connection. A name with
 * no answer, or an answer that is not public when private hosts are not allowed, throws before a
 * socket exists — so a caller learns why without a credential having left.
 */
export function createPinnedFetch(
  options: PinnedFetchOptions = {},
): PinnedFetch {
  const allowPrivateHosts = options.allowPrivateHosts === true;

  return async (input, init = {}) => {
    const url = input instanceof URL ? input : new URL(input);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("Only http and https connections are made.");
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const localHttp =
      options.allowLocalHttp === true &&
      url.protocol === "http:" &&
      isLocalHttpHost(hostname);
    const resolved = await resolvePublicHost(hostname, {
      allowPrivateHosts,
      allowLocalHttp: localHttp,
      ...(options.resolve ? { resolve: options.resolve as never } : {}),
    });
    if (!resolved.ok) throw new Error(resolved.reason);
    /*
     * The MCP floor's development exception, the same one `resolvePublicHost` makes: a server run on
     * this machine's loopback for a developer or the end-to-end tests. Only the two loopback
     * literals, and only when the operator turned it on.
     */
    const loopbackAdmitted =
      process.env.OPENBOT_ALLOW_LOOPBACK_MCP === "1" &&
      (hostname === "127.0.0.1" || hostname === "::1");
    if (!allowPrivateHosts && !loopbackAdmitted && !localHttp) {
      const rejected = resolved.addresses.filter(
        (answer) => !isPublicAddress(answer.address),
      );
      if (rejected.length > 0) {
        throw new Error(
          "That host resolves to an address on this server's own network, not a public one.",
        );
      }
    }
    /*
     * A LITERAL IS PINNED AS ITSELF, which is the one case where "resolving again" would be a
     * different address: `resolvePublicHost` judges a literal without asking DNS, and the socket must
     * then go to that literal and not to a name.
     */
    const addresses: ResolvedAddress[] =
      isIP(hostname) !== 0
        ? [{ address: hostname, family: isIP(hostname) }]
        : resolved.addresses;

    const isHttps = url.protocol === "https:";
    const { bytes, contentType } = bodyOf(init.body);
    const headers = new Headers(init.headers);
    if (contentType && !headers.has("content-type"))
      headers.set("content-type", contentType);
    if (bytes) headers.set("content-length", String(bytes.byteLength));

    const method = (init.method ?? "GET").toUpperCase();
    const sendsBody = method !== "GET" && method !== "HEAD";

    return new Promise<Response>((resolve, reject) => {
      const request = (isHttps ? httpsRequest : httpRequest)(
        {
          protocol: url.protocol,
          hostname,
          // SNI and certificate validation use the NAME, while the socket goes to the pinned IP.
          ...(isHttps && isIP(hostname) === 0
            ? { servername: hostname.replace(/\.$/, "") }
            : {}),
          port: url.port || (isHttps ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method,
          headers: Object.fromEntries(headers.entries()),
          lookup: pinnedLookup(addresses),
          // One request per connection: no pooled socket can be reused for another name later.
          agent: false,
          signal: init.signal ?? undefined,
        },
        (response) => {
          /*
           * A 3xx IS RETURNED AS A 3xx, never followed. The caller sees the status and the
           * `location`, and nothing was sent to the address it named.
           */
          const body = Readable.toWeb(response) as unknown as ReadableStream;
          resolve(
            new Response(body, {
              status: response.statusCode ?? 502,
              statusText: response.statusMessage ?? "",
              headers: headersOf(response.headers),
            }),
          );
        },
      );
      request.on("error", reject);
      if (sendsBody && bytes) request.write(bytes);
      request.end();
    });
  };
}
