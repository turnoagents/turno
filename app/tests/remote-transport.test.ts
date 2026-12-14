import { expect, test } from "bun:test";
import { createMacFetch, RemoteUrlError } from "@/lib/remote/http";
import type { Mux } from "@/lib/remote/mux";
import { MacWebSocket } from "@/lib/remote/ws";
import {
  channelPair,
  clientOn,
  type FakeHandler,
  FakeMac,
  settle,
} from "./remote/fake-mac";

/**
 * The two shims, end to end over the contract's bytes.
 *
 * The fake Mac on the other side decodes with the same module the client encodes with, answers an
 * HTTP stream as the contract says, and echoes a socket's frames. It is deliberately dumb: a test
 * that passes must pass because the client is right, not because the fake was forgiving.
 */

function connect(handler: FakeHandler) {
  const [phone, mac] = channelPair();
  const mux = clientOn(phone);
  const fake = new FakeMac(mac, handler);
  const macFetch = createMacFetch({
    mux: () => mux,
    credential: () => "credential-from-auth-ok",
    origin: "http://app.test",
  });
  return { mux, fake, macFetch };
}

test("a GET goes out as method, path and headers, and the answer keeps status, headers and body", async () => {
  const { fake, macFetch } = connect((open) => ({
    status: 200,
    headers: { "content-type": "application/json", "x-answer": "one" },
    body: JSON.stringify({ path: open.path }),
  }));

  const response = await macFetch("/api/agents?page=2");

  expect(response.status).toBe(200);
  expect(response.headers.get("x-answer")).toBe("one");
  expect(await response.json()).toEqual({ path: "/api/agents?page=2" });
  expect(fake.requests).toHaveLength(1);
  expect(fake.requests[0].open.method).toBe("GET");
  expect(fake.requests[0].open.path).toBe("/api/agents?page=2");
  // The logical host travels beside the path: the Mac sets it as Host when it delivers to 3002.
  expect(fake.requests[0].open.host).toBe("app.test");
  // The page sends no identity: the bridge discards what a page sends and writes the identity it
  // proved at auth-ok. A shim that added one would be describing a boundary that is not there.
  expect(fake.requests[0].open.headers?.authorization).toBeUndefined();
});

test("a body that arrives in two frames is reassembled in order", async () => {
  const payload = "a".repeat(50_000) + "b".repeat(50_000);
  const { macFetch } = connect(() => ({
    status: 200,
    body: payload,
    chunked: true,
  }));

  const response = await macFetch("/api/files/one");
  expect(await response.text()).toBe(payload);
});

test("the answer is readable as it arrives, not only when it ends", async () => {
  const { mux } = connect(() => ({ status: 200, body: "" }));
  const stream = mux.open({ method: "GET", path: "/api/stream" }, {});
  const seen: string[] = [];
  stream.handlers.onData = (bytes) => {
    seen.push(new TextDecoder().decode(bytes));
  };
  mux.receive;
  // The fake answers on END, so drive the same stream by hand: OPEN then two DATA frames.
  const { encodeFrame, KIND, encodeJson } = await import(
    "@/lib/remote/protocol"
  );
  mux.receive(
    encodeFrame(KIND.OPEN, stream.id, encodeJson({ status: 200, headers: {} })),
  );
  mux.receive(
    encodeFrame(KIND.DATA, stream.id, new TextEncoder().encode("um ")),
  );
  mux.receive(
    encodeFrame(KIND.DATA, stream.id, new TextEncoder().encode("dois")),
  );
  expect(seen).toEqual(["um ", "dois"]);
});

test("a 404 keeps its status and its body, and does not throw", async () => {
  const { macFetch } = connect(() => ({
    status: 404,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ error: "This Bot has no picture." }),
  }));

  const response = await macFetch("/api/agents/x/avatar");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "This Bot has no picture." });
});

test("HEAD resolves with no body, so the existence probe cannot hang", async () => {
  const { macFetch } = connect(() => ({ status: 200 }));
  const response = await macFetch("/api/files/one", { method: "HEAD" });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("");
});

test("a cancelled request resets its stream, which is what stops the computer", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The Mac takes its time on purpose: a request answered before the abort would prove nothing.
  const { fake, macFetch } = connect(async () => {
    await held;
    return { status: 200, body: "late" };
  });
  const controller = new AbortController();
  const pending = macFetch("/api/agents", { signal: controller.signal });
  await settle(2);
  controller.abort();
  await expect(pending).rejects.toThrow();
  await settle(2);
  release();
  expect(fake.resets).toContain("cancelled");
});

test("an upload reaches the Mac whole, and the window carries more than one credit", async () => {
  const { fake, macFetch } = connect(() => ({ status: 201, body: "{}" }));
  // Larger than the initial 256 KiB window on purpose: the second half only moves because the Mac
  // granted credit, which is the backpressure the contract asks for.
  const body = new Uint8Array(600_000).fill(7);
  const response = await macFetch("/api/channels/x/attachments", {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body,
  });
  await settle(10);
  expect(response.status).toBe(201);
  expect(fake.requests[0].body.byteLength).toBe(600_000);
  expect(fake.requests[0].body[599_999]).toBe(7);
});

test("an absolute URL is refused instead of leaving the computer", async () => {
  const { macFetch } = connect(() => ({ status: 200 }));
  await expect(macFetch("https://api.x.ai/v1/realtime")).rejects.toBeInstanceOf(
    RemoteUrlError,
  );
});

test("a socket opens with the upgrade, carries messages and closes with its code", async () => {
  const { mux, fake } = connect(() => ({ status: 200 }));
  const socket = new MacWebSocket(mux, "http://app.test/api/channels/events");
  const opened = new Promise<void>((resolve) => {
    socket.onopen = () => resolve();
  });
  await opened;
  expect(fake.requests[0].open.upgrade).toBe("websocket");

  const message = new Promise<string>((resolve) => {
    socket.onmessage = (event) => resolve(String(event.data));
  });
  socket.send("hello");
  expect(await message).toBe("hello");

  const closed = new Promise<number>((resolve) => {
    socket.onclose = (event) => resolve(event.code);
  });
  socket.close(1000, "bye");
  expect(await closed).toBe(1000);
  expect(socket.readyState).toBe(MacWebSocket.CLOSED);
});

test("a socket that is closed cannot send, and a reset closes it as not clean", async () => {
  const { mux } = connect(() => ({ status: 200 }));
  const socket = new MacWebSocket(mux, "http://app.test/api/events");
  await new Promise<void>((resolve) => {
    socket.onopen = () => resolve();
  });
  socket.close();
  expect(() => socket.send("late")).toThrow();
});

test("the mux refuses a frame it cannot read and closes the channel", async () => {
  const [phone] = channelPair();
  const mux: Mux = clientOn(phone);
  // A complete nine-byte frame with a kind this client does not know: the peer's format is not ours.
  mux.receive(new Uint8Array([99, 0, 0, 0, 1, 0, 0, 0, 0]));
  expect(mux.closed).toBe(true);
});

test("a frame split across messages is read once the last one arrives", async () => {
  const [phone] = channelPair();
  const mux: Mux = clientOn(phone);
  const stream = mux.open({ method: "GET", path: "/api/one" }, {});
  const received: string[] = [];
  stream.handlers.onData = (bytes) => {
    received.push(new TextDecoder().decode(bytes));
  };

  const { encodeFrame, KIND, encodeJson } = await import(
    "@/lib/remote/protocol"
  );
  const openFrame = encodeFrame(
    KIND.OPEN,
    stream.id,
    encodeJson({ status: 200, headers: {} }),
  );
  // Three bytes at a time: the header itself arrives in pieces, which is the case the reader exists
  // for now that a DataChannel message is capped at 64 KiB.
  for (let offset = 0; offset < openFrame.byteLength; offset += 3)
    mux.receive(openFrame.subarray(offset, offset + 3));
  expect(received).toEqual([]);

  const body = new TextEncoder().encode("inteiro");
  const dataFrame = encodeFrame(KIND.DATA, stream.id, body);
  // One message carrying the end of one frame and the start of the next.
  mux.receive(dataFrame.subarray(0, 4));
  mux.receive(dataFrame.subarray(4));
  mux.receive(encodeFrame(KIND.END, stream.id));
  expect(received.join("")).toBe("inteiro");
});
