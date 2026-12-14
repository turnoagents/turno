import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { WorkspaceMode } from "../src/workspace-mode";
import { createWorkspaceModeGate } from "../src/workspace-mode-gate";

function app(
  mode: WorkspaceMode | "error",
  edition: "team" | "personal" = "team",
) {
  const app = new Hono();
  app.use(
    "/api/*",
    createWorkspaceModeGate(edition, {
      get: async () => {
        if (mode === "error") throw new Error("database unavailable");
        return mode;
      },
    }),
  );
  app.all("/api/*", (context) => context.json({ ok: true }));
  return app;
}
const post = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const put = (body: unknown) => ({ ...post(body), method: "PUT" });

test("solo refuses team routes and preserves audit and personal messaging", async () => {
  const solo = app("solo");
  for (const path of [
    "/api/admin/people",
    "/api/admin/model-accounts",
    "/api/auth/sso/register",
    "/api/auth/sign-in/sso",
    "/api/auth/scim/users",
    "/api/delivery/slack/start",
    "/api/delivery/whatsapp-cloud/connect",
  ]) {
    expect((await solo.request(path, { method: "POST" })).status).toBe(403);
  }
  expect((await solo.request("/api/admin/audit-events")).status).toBe(200);
  expect(
    (
      await solo.request(
        "/api/delivery/telegram/connect",
        post({ mode: "personal" }),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await solo.request(
        "/api/delivery/telegram/connect",
        post({ mode: "company" }),
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await solo.request(
        "/api/admin/enterprise/capabilities",
        put({ scopeKind: "group" }),
      )
    ).status,
  ).toBe(403);
});

test("company passes, unreadable mode fails closed and desktop edition remains separate", async () => {
  const path = "/api/admin/people";
  expect((await app("company").request(path)).status).toBe(200);
  expect((await app("error").request(path)).status).toBe(503);
  expect((await app("solo", "personal").request(path)).status).toBe(200);
  expect((await app("solo").request("/api/admin/peoplex")).status).toBe(200);
});
