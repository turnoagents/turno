import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createPluginRoutes } from "../src/plugins/routes";

/**
 * Sentinel check — task 105 (#806), the marking side.
 *
 * The new `audience` field is the switch that exposes an MCP server to external customers. The
 * route that sets it must be administrator-only; a member must not be able to expose a server by
 * calling the API directly, nor to create a custom server already marked `customer`.
 *
 * These are the checks that pass, kept beside the attacks so the report separates "the HTTP door is
 * closed" from "the store lets an admin expose the owner's own mailbox" (the P2 in the platform
 * test).
 */

const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const server = {
  id: "composio-s105-gmail",
  title: "Gmail (owner)",
  url: "https://broker.example.test/gmail/mcp",
  provenance: "composio" as const,
  visibility: "public" as const,
  ownerUserId: null,
  audience: "owner" as const,
  tools: [],
  skills: [],
};

function appFor(role: "admin" | "user") {
  const calls: string[] = [];
  const store = {
    brokerProvider: "composio",
    listServers: async () => [server],
    setServerAudience: async (input: { audience: string }) => {
      calls.push(`audience:${input.audience}`);
      return { ...server, audience: input.audience };
    },
    addCustomServer: async (input: { id: string }) => {
      calls.push(`custom:${input.id}`);
      return { ...server, id: input.id };
    },
  };
  const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: `s105-${role}`,
      email: `s105-${role}@example.test`,
      role,
    } as never);
    await next();
  };
  const app = new Hono().route(
    "/api/plugins",
    createPluginRoutes(store as never, signedIn, async () => true, {
      publicUrl: "https://openbot.test",
      appUrl: "https://app.openbot.test",
      encryptionKey: KEY,
      personHasAccess: async () => true,
    }),
  );
  return { app, calls };
}

describe("SENTINEL 105 — who may mark a server as customer-facing", () => {
  test("a member cannot mark a server customer through the audience route", async () => {
    const { app, calls } = appFor("user");
    const response = await app.request(
      "http://t/api/plugins/servers/composio-s105-gmail/audience",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ audience: "customer" }),
      },
    );
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("a member cannot create a custom server already marked customer", async () => {
    const { app, calls } = appFor("user");
    const response = await app.request("http://t/api/plugins/servers/custom", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "s105-member-server",
        title: "Member server",
        url: "https://member.example.test/mcp",
        audience: "customer",
      }),
    });
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("an admin reaches the audience route (the control that proves the gate is real)", async () => {
    const { app, calls } = appFor("admin");
    const response = await app.request(
      "http://t/api/plugins/servers/composio-s105-gmail/audience",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ audience: "customer" }),
      },
    );
    expect(response.status).toBe(200);
    expect(calls).toEqual(["audience:customer"]);
  });
});
