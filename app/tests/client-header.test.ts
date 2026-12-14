import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CLIENT_HEADER } from "@openbot/shared/client-version";
import { client } from "@/lib/client";
import { appConfig } from "@/lib/generated/application-config";
import { settleReactWork } from "./settle-react-work";

/**
 * Every request names this build, and inside Turno Desktop names the window too. The server's gate
 * is only as good as this header: a page that sends none is treated as somebody's integration and
 * is never refused.
 */
let headers: Headers | undefined;
const realFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    headers = new Headers(init?.headers);
    return Response.json({ ok: true });
  }) as typeof fetch;
});
afterEach(() => {
  headers = undefined;
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
  globalThis.fetch = realFetch;
});

test("a browser tab names the web build", async () => {
  await client("/api/example");
  expect(headers?.get(CLIENT_HEADER)).toBe(`web/${appConfig.release}`);
});

test("the desktop window names itself beside the web build it loaded", async () => {
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke: async () => undefined,
    transformCallback: () => 1,
  };
  await client("/api/example");
  expect(headers?.get(CLIENT_HEADER)).toBe(
    `web/${appConfig.release} desktop/${appConfig.release}`,
  );
});
