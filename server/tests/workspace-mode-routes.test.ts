import { expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { WorkspaceMode, WorkspaceModeStore } from "../src/workspace-mode";
import { createWorkspaceModeRoutes } from "../src/workspace-mode-routes";

function setup(role: "admin" | "user", edition: "personal" | "team" = "team") {
  let mode: WorkspaceMode = edition === "personal" ? "solo" : "company";
  const store: WorkspaceModeStore = {
    get: async () => mode,
    set: async (next) => {
      mode = next;
    },
  };
  const auth: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", { id: "actor", email: "actor@example.test", role });
    await next();
  };
  const app = new Hono().route(
    "/api/admin/workspace-mode",
    createWorkspaceModeRoutes(store, edition, auth),
  );
  const put = (value: unknown) =>
    app.request("/api/admin/workspace-mode", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    });
  return { put, store };
}

test("workspace mode changes require admin and a valid mode", async () => {
  const admin = setup("admin");
  expect((await admin.put({ mode: "solo" })).status).toBe(200);
  expect(await admin.store.get()).toBe("solo");
  expect((await admin.put({ mode: "invalid" })).status).toBe(400);
  expect((await admin.put({ mode: "company", extra: true })).status).toBe(400);
  const member = setup("user");
  expect((await member.put({ mode: "solo" })).status).toBe(403);
  expect(await member.store.get()).toBe("company");
});

test("personal edition cannot switch to company", async () => {
  const personal = setup("admin", "personal");
  expect((await personal.put({ mode: "company" })).status).toBe(409);
  expect((await personal.put({ mode: "solo" })).status).toBe(200);
});
