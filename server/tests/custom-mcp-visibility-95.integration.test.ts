import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { like } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import type { ActionPolicy } from "../src/computer/policy";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { mcpServers } from "../src/db/schema";
import { redirectUriFor } from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #3258 through the real routes, store and PostgreSQL: a member calling the API directly can never
 * make a custom MCP server available to everyone, and nothing reaches `mcp_servers`.
 *
 * The route-level unit test covers the same rule with an in-memory store. This one proves the
 * refusal still happens in front of the real store, so a future refactor cannot move the check
 * behind a write.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const memberId = `user_visibility_${suite}`;
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: KEY,
  policy: () => policy,
  redirectUri: redirectUriFor("https://openbot.test"),
});

const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: memberId,
    email: `${memberId}@openbot.test`,
    role: "user",
  } as never);
  await next();
};

const hono = new Hono().route(
  "/api/plugins",
  createPluginRoutes(store, signedIn, async () => true, {
    publicUrl: "https://openbot.test",
    appUrl: "https://app.openbot.test",
    encryptionKey: KEY,
    personHasAccess: async (userId) => userId === memberId,
  }),
);

const url = `https://mcp-${suite}.example.com/mcp`;

afterAll(async () => {
  await database.delete(mcpServers).where(like(mcpServers.id, `%${suite}%`));
  await database.$client.close();
});

describe("custom MCP visibility through the real API (#3258)", () => {
  test("a member cannot create a server for everyone and no row is written", async () => {
    const response = await hono.request("http://t/api/plugins/servers/by-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: `Team ${suite}`,
        url,
        visibility: "public",
      }),
    });

    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("admin");

    const rows = await database
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(like(mcpServers.id, `%${suite}%`));
    expect(rows).toEqual([]);
  });
});
