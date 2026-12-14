import { expect, test } from "bun:test";
import {
  fetchComputers,
  fetchSignalingToken,
  openSignalingSocket,
} from "@/lib/remote/signaling";

/**
 * The central's side of the boot, as Nexus fixed it (27/11).
 *
 * Three things the phone must get exactly right: the token is asked for with the role and the
 * device, the computers come from the account with their keys, and the `hello` names no computer —
 * the room and the id are signed into the token, and naming another is refused.
 */

const answering = (status: number, body: unknown) =>
  (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;

test("the token is asked for with the phone's role and device", async () => {
  let sent: { url: string; body: string } | undefined;
  const post = (async (url: string, init: RequestInit) => {
    sent = { url, body: String(init.body) };
    return new Response(
      JSON.stringify({
        token: "t",
        expiresAt: 1,
        signalingUrl: "wss://central.test/signal",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  await fetchSignalingToken(post, "phone-1");
  expect(sent?.url).toBe("/api/connect/signaling-token");
  expect(JSON.parse(sent!.body)).toEqual({
    role: "phone",
    deviceId: "phone-1",
  });
});

test("without 2-step verification the account says 503, and the screen has a state for it", async () => {
  const refused = await fetchSignalingToken(
    answering(503, { code: "two_factor_required", message: "Turn on 2-step." }),
    "phone-1",
  );
  expect(refused).toMatchObject({ kind: "two-factor" });
  // Any other 503 is a refusal, not a 2FA prompt.
  expect(
    await fetchSignalingToken(answering(503, { code: "busy" }), "phone-1"),
  ).toMatchObject({ kind: "refused" });
  // A signed-out page is told so, rather than "try again".
  expect(
    await fetchSignalingToken(answering(401, {}), "phone-1"),
  ).toMatchObject({
    kind: "signed-out",
  });
});

test("the computer list is the account server's, with this phone's device id", async () => {
  let url = "";
  const get = (async (input: string) => {
    url = input;
    return new Response(JSON.stringify({ computers: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  await fetchComputers(get, "phone-1");
  // Same origin, no bearer: the server mints the central's token (#302, brief 2).
  expect(url).toBe("/api/connect/computers?deviceId=phone-1");
  // Without a device the route refuses; the client still asks without inventing one.
  await fetchComputers(answering(200, { computers: [] }));
});

test("a missing second factor on the list is the factor's state, not a refusal", async () => {
  expect(
    await fetchComputers(
      answering(503, { code: "two_factor_required" }),
      "phone-1",
    ),
  ).toMatchObject({ kind: "two-factor" });
});

test("the computers come as JWKs, normalised to one stable string", async () => {
  const listed = await fetchComputers(
    answering(200, {
      computers: [
        {
          computerId: "mac-1",
          name: "Estúdio",
          publicKeyJwk: { kty: "EC", crv: "P-256", x: "xx", y: "yy" },
        },
        // The same key with the fields in another order must pin to the same string, or a second
        // reading would look like a changed computer.
        {
          computerId: "mac-2",
          name: "Escritório",
          publicKeyJwk: { y: "yy", x: "xx", crv: "P-256", kty: "EC" },
        },
        // No key: not a computer the phone can pin, so it is not offered.
        { computerId: "mac-3", name: "Sala" },
        // A key of another curve is not one this phone speaks.
        {
          computerId: "mac-4",
          publicKeyJwk: { kty: "EC", crv: "P-384", x: "x", y: "y" },
        },
      ],
    }),
  );
  expect(listed).toEqual([
    { computerId: "mac-1", name: "Estúdio", publicKey: "EC.P-256.xx.yy" },
    { computerId: "mac-2", name: "Escritório", publicKey: "EC.P-256.xx.yy" },
  ]);
});

test("a list that cannot be read is not an empty list", async () => {
  expect(await fetchComputers(answering(500, {}))).toMatchObject({
    kind: "refused",
  });
  expect(await fetchComputers(answering(401, {}))).toMatchObject({
    kind: "signed-out",
  });
  expect(
    await fetchComputers((async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch),
  ).toMatchObject({ kind: "offline" });
});

test("the phone's hello names the computer it chose, because the token signs no computer", () => {
  const frames: unknown[] = [];
  const socket: {
    readyState: number;
    send: (data: string) => void;
    close: () => void;
    onopen: ((event: Event) => void) | null;
    onmessage: ((event: MessageEvent) => void) | null;
    onclose: (() => void) | null;
    onerror: (() => void) | null;
  } = {
    readyState: 1,
    send: (data: string) => frames.push(JSON.parse(data)),
    close: () => {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  openSignalingSocket(
    {
      token: "t",
      expiresAt: Date.now() + 60_000,
      signalingUrl: "wss://central.test/signal",
    },
    { deviceId: "phone-1", computerId: "mac-1" },
    { socket: () => socket as unknown as WebSocket },
  );
  socket.onopen?.(new Event("open"));
  // Without `computerId` the central closes 4403 `phone_mismatch`: the token says which account and
  // which device, not which computer.
  expect(frames[0]).toEqual({
    v: 1,
    type: "hello",
    body: { role: "phone", deviceId: "phone-1", computerId: "mac-1" },
  });
});
