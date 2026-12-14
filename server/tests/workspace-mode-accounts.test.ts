import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { AccountModeOf } from "../src/workspace-mode-gate";
import { createWorkspaceModeGate } from "../src/workspace-mode-gate";

function app(
  mode: "solo" | "company" | "error",
  accountMode: AccountModeOf | undefined,
) {
  const app = new Hono();
  app.use(
    "/api/*",
    createWorkspaceModeGate(
      "team",
      {
        get: async () => {
          if (mode === "error") throw new Error("database unavailable");
          return mode;
        },
      },
      accountMode,
    ),
  );
  app.all("/api/*", (context) => context.json({ ok: true }));
  return app;
}

const json = (method: string, body: unknown = {}) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const company: AccountModeOf = async (id) =>
  id === "c1" ? "company" : id === "p1" ? "personal" : null;

const companyRoutes: [string, string][] = [
  ["DELETE", "/api/delivery/accounts/c1"],
  ["POST", "/api/delivery/accounts/c1/risk-accept"],
  ["PUT", "/api/delivery/accounts/c1/templates"],
  ["POST", "/api/delivery/telegram/c1/check"],
];

test("solo refuses routes on a company channel account", async () => {
  const solo = app("solo", company);
  for (const [method, path] of companyRoutes) {
    const response = await solo.request(path, json(method));
    expect(response.status, `${method} ${path}`).toBe(403);
  }
});

test("solo keeps routes on a personal account and a missing account reaches the handler", async () => {
  const solo = app("solo", company);
  for (const [method, path] of companyRoutes) {
    const personal = path.replace("c1", "p1");
    expect((await solo.request(personal, json(method))).status).toBe(200);
    const missing = path.replace("c1", "nope");
    expect((await solo.request(missing, json(method))).status).toBe(200);
  }
});

test("company mode allows company channel accounts", async () => {
  const team = app("company", company);
  for (const [method, path] of companyRoutes) {
    expect((await team.request(path, json(method))).status).toBe(200);
  }
});

test("the account id is decoded the way the handler decodes it", async () => {
  const solo = app("solo", company);
  const response = await solo.request(
    "/api/delivery/accounts/%63%31",
    json("DELETE"),
  );
  expect(response.status).toBe(403);
});

test("an unreadable account or mode fails closed", async () => {
  const failing: AccountModeOf = async () => {
    throw new Error("database unavailable");
  };
  expect(
    (
      await app("solo", failing).request(
        "/api/delivery/accounts/c1",
        json("DELETE"),
      )
    ).status,
  ).toBe(503);
  expect(
    (
      await app("error", company).request(
        "/api/delivery/accounts/c1",
        json("DELETE"),
      )
    ).status,
  ).toBe(503);
});

test("invitations and OpenTag (Slack and Teams linking) are refused in solo", async () => {
  const solo = app("solo", undefined);
  expect((await solo.request("/api/invitations", json("POST"))).status).toBe(
    403,
  );
  expect(
    (await solo.request("/api/invitations/accept", json("POST"))).status,
  ).toBe(403);
  expect(
    (await solo.request("/api/delivery/opentag/start", json("POST"))).status,
  ).toBe(403);
  expect(
    (await app("company", undefined).request("/api/invitations", json("POST")))
      .status,
  ).toBe(200);
});

test("paths that only resemble an account route are not gated", async () => {
  const solo = app("solo", company);
  expect(
    (await solo.request("/api/delivery/accounts", json("GET"))).status,
  ).toBe(200);
  expect(
    (await solo.request("/api/delivery/accounts/c1/status", json("GET")))
      .status,
  ).toBe(200);
});
