import { describe, expect, test } from "bun:test";
import {
  CLIENT_HEADER,
  CLIENT_UPDATE_REQUIRED,
} from "@openbot/shared/client-version";
import { Hono } from "hono";
import { createClientVersionGate } from "../src/client-version";

function appFor(minimumClients: Record<string, string> = {}) {
  const app = new Hono();
  app.use(
    "/api/*",
    createClientVersionGate({
      minimumClients,
      downloadUrl: "https://turno.test/download",
    }),
  );
  app.all("/api/hello", (context) => context.json({ ok: true }));
  app.get("/health", (context) => context.json({ status: "ok" }));
  return app;
}

async function request(
  app: Hono,
  header: string | undefined,
  path = "/api/hello",
) {
  return app.request(path, {
    method: path === "/health" ? "GET" : "POST",
    headers: header ? { [CLIENT_HEADER]: header } : {},
  });
}

describe("the app-version gate", () => {
  const app = appFor({ web: "1.2.0", desktop: "2.0.0" });

  test("an app below the minimum is refused before the route runs", async () => {
    const response = await request(app, "web/1.1.9");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: CLIENT_UPDATE_REQUIRED,
      message: "Update Turno to keep using it.",
      client: "web",
      version: "1.1.9",
      minimumVersion: "1.2.0",
      downloadUrl: "https://turno.test/download",
    });
  });

  test("an app at or above the minimum runs", async () => {
    for (const header of ["web/1.2.0", "web/1.3.0"]) {
      const response = await request(app, header);
      expect([header, response.status]).toEqual([header, 200]);
      expect(await response.json()).toEqual({ ok: true });
    }
  });

  test("a pre-release is before its release, so it is below the minimum", async () => {
    expect((await request(app, "web/1.2.0-rc.1")).status).toBe(400);
  });

  test("a request with no header is not one of our apps and passes", async () => {
    const response = await request(app, undefined);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  test("a kind with no minimum passes, and an unknown kind is not read", async () => {
    expect((await request(app, "mobile/0.0.1")).status).toBe(200);
    expect((await request(app, "curl/8.7.1")).status).toBe(200);
  });

  test("a header may name more than one app, and the older one decides", async () => {
    expect((await request(app, "web/2.0.0 desktop/1.9.0")).status).toBe(400);
    expect((await request(app, "web/2.0.0 desktop/2.0.0")).status).toBe(200);
  });

  test("no configured minimum refuses nothing", async () => {
    const open = appFor();
    expect((await request(open, "web/0.0.1")).status).toBe(200);
  });

  test("the answer varies by the client header", async () => {
    const response = await request(app, "web/1.1.9");
    expect(response.headers.get("vary")).toBe(CLIENT_HEADER);
  });

  test("only the API is gated", async () => {
    expect((await request(app, "web/1.1.9", "/health")).status).toBe(200);
  });
});
