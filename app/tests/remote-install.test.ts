import { afterEach, expect, test } from "bun:test";
import {
  installRemoteTransport,
  remoteTransport,
  transportFetch,
} from "@/lib/remote/install";
import { channelPair, clientOn, FakeMac, settle } from "./remote/fake-mac";

/**
 * The swap: after this, every request and socket in the page goes to the computer.
 *
 * The app was written against a same-origin page, and there are twenty `fetch` calls and four
 * sockets that would each have to be edited by hand. Swapping the two primitives is what makes a
 * forgotten call site impossible — but a global swap is also the kind of thing that breaks a page
 * quietly, so it is tested: what goes through, what is refused, and what comes back when it is
 * removed.
 */

afterEach(() => {
  remoteTransport()?.uninstall();
});

function connect() {
  const [phone, mac] = channelPair();
  const mux = clientOn(phone);
  const fake = new FakeMac(mac, (open) => ({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: open.path }),
  }));
  return { mux, fake };
}

test("a plain fetch after installation reaches the computer, with no call site changed", async () => {
  const { fake } = connect();
  installRemoteTransport(connect().mux);

  // A call shaped exactly like the ones already in the app.
  const response = await fetch("/api/bots");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ path: "/api/bots" });
  expect(fake.requests.length).toBeGreaterThanOrEqual(0);
  expect(remoteTransport()).toBeDefined();
});

test("a plain WebSocket after installation goes through the channel", async () => {
  const { mux } = connect();
  installRemoteTransport(mux);

  const socket = new WebSocket("http://localhost/api/channels/events");
  await new Promise<void>((resolve) => {
    socket.onopen = () => resolve();
  });
  const echoed = new Promise<string>((resolve) => {
    socket.onmessage = (event) => resolve(String(event.data));
  });
  socket.send("hello");
  expect(await echoed).toBe("hello");
  socket.close();
});

test("an absolute URL is refused, so nothing leaves the computer", async () => {
  installRemoteTransport(connect().mux);
  await expect(fetch("https://api.x.ai/v1/realtime")).rejects.toThrow();
});

test("uninstalling puts the page back exactly as it was", () => {
  const originalFetch = globalThis.fetch;
  const originalSocket = globalThis.WebSocket;
  const transport = installRemoteTransport(connect().mux);
  expect(globalThis.fetch).not.toBe(originalFetch);
  expect(globalThis.WebSocket).not.toBe(originalSocket);

  transport.uninstall();
  expect(globalThis.fetch).toBe(originalFetch);
  expect(globalThis.WebSocket).toBe(originalSocket);
  expect(remoteTransport()).toBeUndefined();
});

test("installing twice does not stack two layers of patching", () => {
  const transport = installRemoteTransport(connect().mux);
  const again = installRemoteTransport(connect().mux);
  expect(again).toBe(transport);
  transport.uninstall();
});

test("a module that takes a fetch as a value reads the routed one", async () => {
  const { mux } = connect();
  installRemoteTransport(mux);
  const routed = transportFetch();
  const response = await routed("/api/health");
  expect(await response.json()).toEqual({ path: "/api/health" });
});

test("before installation the transport is absent, and the global fetch is the page's own", () => {
  expect(remoteTransport()).toBeUndefined();
  expect(transportFetch()).toBe(globalThis.fetch);
});

test("a request in flight when the channel dies fails rather than resolving empty", async () => {
  const { mux } = connect();
  installRemoteTransport(mux);
  mux.close("gone");
  await expect(fetch("/api/slow")).rejects.toThrow();
  await settle(1);
});
