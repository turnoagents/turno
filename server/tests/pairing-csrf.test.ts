/**
 * A CROSS-SITE PAGE MUST NOT BE ABLE TO ASK FOR A PAIRING CODE (`MOBILE-APP` #122).
 *
 * The road is a POST, so it is exactly the kind of request a `<form>` on any website can make. The
 * delivery mounts it under `/api/mobile/pairing`, and every `/api` POST goes through
 * `createOriginGuard`; this proves the two facts together: the guard refuses a foreign origin, and
 * the pairing route is one of the paths it guards.
 */
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createOriginGuard } from "../src/request-trust";
import type { DeploymentConfig } from "../src/config";

const config = {
  browserOrigins: [],
  recorder: undefined,
} as unknown as Pick<DeploymentConfig, "browserOrigins" | "recorder">;

/** The mount the app uses, with a stand-in that issues a code for anyone who gets through. */
function app() {
  const mounted = new Hono();
  mounted.post("/code", (context) => context.json({ token: "code-issued" }));
  const server = new Hono();
  server.use("/api/*", createOriginGuard(config));
  server.route("/api/mobile/pairing", mounted);
  return server;
}

const at = "https://turno.example.com";

test("a foreign origin cannot POST for a code: 403, and nothing is issued", async () => {
  const response = await app().request("/api/mobile/pairing/code", {
    method: "POST",
    headers: {
      host: "turno.example.com",
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    },
  });
  expect(response.status).toBe(403);
  expect(((await response.json()) as { token?: string }).token).toBeUndefined();
});

test("a same-site subdomain is refused too, because it is not this host", async () => {
  const response = await app().request("/api/mobile/pairing/code", {
    method: "POST",
    headers: {
      host: "turno.example.com",
      origin: "https://outro.turno.example.com",
    },
  });
  expect(response.status).toBe(403);
});

test("a POST with no Origin and a cross-site marker is refused", async () => {
  const response = await app().request("/api/mobile/pairing/code", {
    method: "POST",
    headers: { host: "turno.example.com", "sec-fetch-site": "cross-site" },
  });
  expect(response.status).toBe(403);
});

test("the person's own page gets through the guard", async () => {
  const response = await app().request("/api/mobile/pairing/code", {
    method: "POST",
    headers: {
      host: "turno.example.com",
      origin: at,
      "sec-fetch-site": "same-origin",
    },
  });
  expect(response.status).toBe(200);
  expect(((await response.json()) as { token: string }).token).toBe(
    "code-issued",
  );
});
