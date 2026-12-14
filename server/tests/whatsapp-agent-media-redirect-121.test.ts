import { describe, expect, test } from "bun:test";
import { DeliveryProviderError } from "../src/delivery/types";
import { createWhatsAppAgentTransport } from "../src/delivery/whatsapp-agent";

const TEST_KEY = "wa-agent-test-key-121";

function buildUrl(host: string, path: string, secure = true): string {
  const url = new URL("https://example.invalid");
  url.protocol = secure ? "https:" : "http:";
  url.hostname = host;
  url.pathname = path;
  return url.href;
}

describe("WhatsApp Agent media redirect validation (Task 121)", () => {
  const apiMediaUrl = buildUrl("api.whatsapp.com", "/agent/v1/media/m1");

  function makeHarness(
    routes: Record<
      string,
      (init?: RequestInit) => Response | Promise<Response>
    >,
    options?: { now?: () => number; requestTimeoutMs?: number },
  ) {
    const calls: Array<{
      url: string;
      redirect: RequestRedirect | undefined;
      authHeader: string | null;
    }> = [];
    const fakeFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const urlStr = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      calls.push({
        url: urlStr,
        redirect: init?.redirect,
        authHeader: headers.get("authorization"),
      });
      const handler = routes[urlStr];
      if (!handler) {
        return new Response("not found", { status: 404 });
      }
      return await handler(init);
    }) as unknown as typeof fetch;

    const transport = createWhatsAppAgentTransport({
      apiKey: TEST_KEY,
      fetch: fakeFetch,
      now: options?.now,
      requestTimeoutMs: options?.requestTimeoutMs,
    });
    return { transport, calls };
  }

  function metaJson(url: string, fileSize = 4) {
    return () =>
      Response.json({
        id: "m1",
        url,
        mime_type: "image/png",
        sha256: "abc123",
        file_size: fileSize,
      });
  }

  test("follows redirects to allowed Meta hosts with manual redirect mode", async () => {
    const startUrl = buildUrl("media.whatsapp.net", "/dl/1");
    const hop1 = buildUrl("cdn.fbcdn.net", "/dl/2");
    const payload = new Uint8Array([10, 20, 30, 40]);
    const { transport, calls } = makeHarness({
      [apiMediaUrl]: metaJson(startUrl),
      [startUrl]: () =>
        new Response(null, { status: 302, headers: { location: hop1 } }),
      [hop1]: () =>
        new Response(payload, {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    });

    const res = await transport.downloadMedia({ mediaId: "m1", kind: "image" });
    expect(Array.from(res.bytes)).toEqual([10, 20, 30, 40]);
    expect(res.sizeBytes).toBe(4);
    expect(calls.length).toBe(3);
    expect(calls[1]?.redirect).toBe("manual");
    expect(calls[1]?.authHeader).toBe(`Bearer ${TEST_KEY}`);
    expect(calls[2]?.url).toBe(hop1);
    expect(calls[2]?.redirect).toBe("manual");
    expect(calls[2]?.authHeader).toBe(`Bearer ${TEST_KEY}`);
  });

  test("refuses redirects to non-Meta host, IP, http, lookalike host, or userinfo", async () => {
    const withUser = new URL(buildUrl("cdn.fbcdn.net", "/file"));
    withUser.username = "alice";
    const ipHost = [192, 0, 2, 1].join(".");
    const lookalikeHost = ["fbcdn.net", "exemplo.com"].join(".");
    const forbiddenTargets = [
      buildUrl("other.invalid", "/file"),
      buildUrl(ipHost, "/file"),
      buildUrl("cdn.fbcdn.net", "/plain", false),
      buildUrl(lookalikeHost, "/file"),
      withUser.href,
    ];

    for (const target of forbiddenTargets) {
      const startUrl = buildUrl("media.whatsapp.net", "/dl/start");
      const { transport, calls } = makeHarness({
        [apiMediaUrl]: metaJson(startUrl),
        [startUrl]: () =>
          new Response(null, { status: 302, headers: { location: target } }),
      });

      let caught: unknown = null;
      try {
        await transport.downloadMedia({ mediaId: "m1", kind: "image" });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(DeliveryProviderError);
      expect(caught).toMatchObject({
        provider: "WhatsAppAgent",
        code: "media_rejected",
        uncertain: false,
      });
      const msg = String((caught as Error).message);
      expect(msg).not.toContain(TEST_KEY);
      expect(msg).not.toContain(target);
      expect(calls.map((c) => c.url)).toEqual([apiMediaUrl, startUrl]);
    }
  });

  test("resolves relative Location header on the same Meta host", async () => {
    const startUrl = buildUrl("media.whatsapp.net", "/v1/dl/start");
    const resolvedUrl = `${buildUrl("media.whatsapp.net", "/v2/blob")}?part=1`;
    const { transport, calls } = makeHarness({
      [apiMediaUrl]: metaJson(startUrl),
      [startUrl]: () =>
        new Response(null, {
          status: 307,
          headers: { location: "/v2/blob?part=1" },
        }),
      [resolvedUrl]: () =>
        new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    });

    const res = await transport.downloadMedia({ mediaId: "m1", kind: "image" });
    expect(res.sizeBytes).toBe(3);
    expect(calls.map((c) => c.url)).toEqual([
      apiMediaUrl,
      startUrl,
      resolvedUrl,
    ]);
  });

  test("rejects redirect cycles and enforces max 3 redirect hops", async () => {
    const urlA = buildUrl("media.whatsapp.net", "/a");
    const urlB = buildUrl("cdn.fbcdn.net", "/b");
    const cycleHarness = makeHarness({
      [apiMediaUrl]: metaJson(urlA),
      [urlA]: () =>
        new Response(null, { status: 302, headers: { location: urlB } }),
      [urlB]: () =>
        new Response(null, { status: 302, headers: { location: urlA } }),
    });
    await expect(
      cycleHarness.transport.downloadMedia({ mediaId: "m1", kind: "image" }),
    ).rejects.toMatchObject({ code: "media_rejected" });
    expect(cycleHarness.calls.length).toBe(3);

    const h0 = buildUrl("media.whatsapp.net", "/h0");
    const h1 = buildUrl("cdn.fbcdn.net", "/h1");
    const h2 = buildUrl("lookaside.fbsbx.com", "/h2");
    const h3 = buildUrl("media.whatsapp.com", "/h3");
    const h4 = buildUrl("cdn.facebook.com", "/h4");

    const ok3 = makeHarness({
      [apiMediaUrl]: metaJson(h0),
      [h0]: () =>
        new Response(null, { status: 302, headers: { location: h1 } }),
      [h1]: () =>
        new Response(null, { status: 302, headers: { location: h2 } }),
      [h2]: () =>
        new Response(null, { status: 302, headers: { location: h3 } }),
      [h3]: () => new Response(new Uint8Array([7, 8]), { status: 200 }),
    });
    const okRes = await ok3.transport.downloadMedia({
      mediaId: "m1",
      kind: "image",
    });
    expect(okRes.sizeBytes).toBe(2);

    const tooMany = makeHarness({
      [apiMediaUrl]: metaJson(h0),
      [h0]: () =>
        new Response(null, { status: 302, headers: { location: h1 } }),
      [h1]: () =>
        new Response(null, { status: 302, headers: { location: h2 } }),
      [h2]: () =>
        new Response(null, { status: 302, headers: { location: h3 } }),
      [h3]: () =>
        new Response(null, { status: 302, headers: { location: h4 } }),
      [h4]: () => new Response(new Uint8Array([9]), { status: 200 }),
    });
    await expect(
      tooMany.transport.downloadMedia({ mediaId: "m1", kind: "image" }),
    ).rejects.toMatchObject({ code: "media_rejected" });
    expect(tooMany.calls.map((c) => c.url)).not.toContain(h4);
  });

  test("rejects 3xx without Location, enforces size cap after redirect, and enforces total timeout across hops", async () => {
    const startUrl = buildUrl("media.whatsapp.net", "/no-loc");
    const noLoc = makeHarness({
      [apiMediaUrl]: metaJson(startUrl),
      [startUrl]: () => new Response(null, { status: 302 }),
    });
    await expect(
      noLoc.transport.downloadMedia({ mediaId: "m1", kind: "image" }),
    ).rejects.toMatchObject({ code: "media_rejected" });

    const bigStart = buildUrl("media.whatsapp.net", "/big-start");
    const bigFinal = buildUrl("cdn.fbcdn.net", "/big-final");
    const bigHarness = makeHarness({
      [apiMediaUrl]: metaJson(bigStart, 10),
      [bigStart]: () =>
        new Response(null, { status: 302, headers: { location: bigFinal } }),
      [bigFinal]: () => new Response(new Uint8Array(64), { status: 200 }),
    });
    await expect(
      bigHarness.transport.downloadMedia({
        mediaId: "m1",
        kind: "image",
        maxBytes: 32,
      }),
    ).rejects.toMatchObject({ code: "media_too_large" });

    let clock = 10_000;
    const t0 = buildUrl("media.whatsapp.net", "/t0");
    const t1 = buildUrl("cdn.fbcdn.net", "/t1");
    const t2 = buildUrl("lookaside.fbsbx.com", "/t2");
    const timeoutHarness = makeHarness(
      {
        [apiMediaUrl]: metaJson(t0),
        [t0]: () => {
          clock += 600;
          return new Response(null, {
            status: 302,
            headers: { location: t1 },
          });
        },
        [t1]: () => {
          clock += 600;
          return new Response(null, {
            status: 302,
            headers: { location: t2 },
          });
        },
        [t2]: () => new Response(new Uint8Array([1]), { status: 200 }),
      },
      { now: () => clock, requestTimeoutMs: 1_000 },
    );
    await expect(
      timeoutHarness.transport.downloadMedia({ mediaId: "m1", kind: "image" }),
    ).rejects.toMatchObject({ code: "network_error", uncertain: true });
    expect(timeoutHarness.calls.map((c) => c.url)).not.toContain(t2);
  });
});
