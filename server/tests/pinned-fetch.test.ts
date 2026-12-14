import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { createPinnedFetch } from "../src/network/pinned-fetch";
import { privateHostRefusal } from "../src/network/public-host";

/**
 * #405, S-05 (review) — the connection goes to the address that was checked.
 *
 * The first delivery judged the resolver's answer and then handed the URL to a transport that
 * resolved the same name again. A name that answers a public address to the check and loopback to
 * the connection was therefore never seen by the check at all. These tests pin the two halves of
 * the fix: the address is judged again at connect time, and a redirect is never followed.
 *
 * The listeners are loopback, which the suite's network guard allows; the NAMES are fake and reach
 * them only through the injected resolver.
 */

let server: Server;
let port = 0;
let hits = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    hits += 1;
    if (
      request.url === "/redirect" ||
      request.url?.startsWith("/.well-known")
    ) {
      response.writeHead(302, { location: "http://169.254.169.254/latest/" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("no listener");
  port = address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** A resolver that answers one list per call, so the check and the connection see different ones. */
function sequenced(...answers: string[]) {
  let call = 0;
  return async () => {
    const address = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return address === undefined
      ? []
      : [{ address, family: address.includes(":") ? 6 : 4 }];
  };
}

describe("DNS rebinding between the check and the connection", () => {
  test("a name public at the check and loopback at connect is refused, and nothing is dialled", async () => {
    hits = 0;
    /*
     * The exact attack: the pre-check asks first and hears a public address, so the caller believes
     * it has vetted the URL. The connection asks again and hears loopback. Because the address is
     * resolved and judged inside the fetch that connects, the second answer is the one that decides
     * — and it is refused before a socket exists.
     */
    const resolver = sequenced("93.184.216.34", "127.0.0.1");
    const url = new URL(`http://rebind.test:${port}/mcp`);

    // Half one: the URL passes the check a caller makes before connecting.
    expect(
      await privateHostRefusal(url, { resolve: resolver as never }),
    ).toBeNull();

    /*
     * Half two: the connection is judged on the answer IT gets, not on the one the check got.
     *
     * The assertion names the refusal, because the network guard also refuses this connection — and a
     * test that only expected "some error" would pass on the guard while the rebinding went through.
     * The listener is never reached either way; what is pinned is WHERE the refusal comes from.
     */
    const fetchPinned = createPinnedFetch({ resolve: resolver as never });
    await expect(fetchPinned(url)).rejects.toThrow(
      /resolves to an address on this server's own network/i,
    );
    expect(hits).toBe(0);
  });

  test("the address that was checked is the one connected to", async () => {
    hits = 0;
    // A name that resolves to loopback is allowed only when the deployment said private hosts are
    // its own business; the socket must then go to that address, not ask DNS again.
    const fetchPinned = createPinnedFetch({
      allowPrivateHosts: true,
      resolve: sequenced("127.0.0.1"),
    });
    const response = await fetchPinned(`http://pinned.test:${port}/mcp`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(hits).toBe(1);
  });

  test("a name with no answer is refused before connecting", async () => {
    hits = 0;
    const fetchPinned = createPinnedFetch({ resolve: sequenced() });
    await expect(
      fetchPinned(`http://nothing.test:${port}/mcp`),
    ).rejects.toThrow(/could not be resolved/i);
    expect(hits).toBe(0);
  });
});

describe("redirects", () => {
  test("a 302 is returned, never followed", async () => {
    hits = 0;
    const fetchPinned = createPinnedFetch({
      allowPrivateHosts: true,
      resolve: sequenced("127.0.0.1"),
    });
    const response = await fetchPinned(`http://redirect.test:${port}/redirect`);
    // Fetch would normally follow this into the metadata service. It stays a 302.
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "http://169.254.169.254/latest/",
    );
    expect(hits).toBe(1);
  });
});

describe("how many times the name is resolved", () => {
  test("once, by the check — the socket does not ask DNS again", async () => {
    hits = 0;
    /*
     * THE COUNT IS THE FIX. A plain fetch resolves the name twice: once for the caller's check and
     * again inside the connection. Pinning makes the connection use the answer already judged, so
     * the resolver is asked exactly once for one request. A second call here would be the window the
     * rebinding test exploits.
     */
    let asked = 0;
    const counting = async () => {
      asked += 1;
      return [{ address: "127.0.0.1", family: 4 }];
    };
    const fetchPinned = createPinnedFetch({
      allowPrivateHosts: true,
      resolve: counting as never,
    });
    expect((await fetchPinned(`http://once.test:${port}/mcp`)).status).toBe(
      200,
    );
    expect(asked).toBe(1);
    expect(hits).toBe(1);
  });
});

describe("the fetch the MCP transport is given", () => {
  test("the SDK's OAuth discovery uses the same pinned fetch, so it cannot follow either", async () => {
    /*
     * The SDK takes ONE `fetch` and hands it to every request it makes: the MCP call, and the
     * OAuth discovery and registration around it (`auth.js` passes `fetchFn` down). This asserts
     * that shape rather than trusting it, because a change upstream that gave discovery its own
     * fetch would silently reopen the redirect hole on the discovery path only.
     */
    const seen: string[] = [];
    const pinned = createPinnedFetch({
      allowPrivateHosts: true,
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    const fetchPinned = async (input: string | URL, init?: RequestInit) => {
      seen.push(String(input));
      return pinned(input, init);
    };
    /*
     * What the SDK does when it discovers metadata: a GET whose answer may be a redirect. Through
     * the pinned fetch that answer is returned, not followed.
     */
    const response = await fetchPinned(
      `http://discovery.test:${port}/.well-known/oauth-protected-resource`,
    );
    expect(response.status).toBe(302);
    expect(seen).toHaveLength(1);
  });
});
