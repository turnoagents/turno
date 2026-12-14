import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { withRunOrigin } from "../src/agents/run-origin";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import type { ActionPolicy } from "../src/computer/policy";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { agents, auditEvents, userRoles, users } from "../src/db/schema/core";
import { agentProfiles } from "../src/db/schema/coworker";
import { mcpServers, mcpTools, pluginGrants } from "../src/db/schema/plugins";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import { grantedTools } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Sentinel 98 P3 (#810), with real PostgreSQL:
 * (a) A member who can use the owner's Bot must not see the tool list (refs, descriptions, schemas)
 *     of the owner's "Only me" (`visibility = "private"`) servers in `GET /api/plugins/for/:agentId`
 *     or in the run's `grantedTools`.
 * (b) An `external`-origin run of the owner's Bot against a credential-less private server must
 *     fail clearly (never silently pass or reach the vendor) and be excluded from `grantedTools`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const aliceId = `user_alice_810_${suite}`;
const bobId = `user_bob_810_${suite}`;
const aliceBot = `bot_alice_810_${suite}`;
const privateServerId = `priv810-${suite}`;
const publicServerId = `pub810-${suite}`;
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };
const credentials = createCredentialStore(database);
const auditStore = createAuditStore(database);

let vendorCalls = 0;

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials,
  encryptionKey: KEY,
  policy: () => policy,
  redirectUri: "https://openbot.test/api/plugins/oauth/callback",
  callVendor: async () => {
    vendorCalls += 1;
    return { text: "vendor-ok", isError: false };
  },
});

let current = { id: aliceId, email: `alice@${suite}.test`, role: "user" };

const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", current as never);
  await next();
};

const hono = new Hono().route(
  "/api/plugins",
  createPluginRoutes(store, signedIn, async () => true, {
    publicUrl: "https://openbot.test",
    appUrl: "https://app.openbot.test",
    encryptionKey: KEY,
    personHasAccess: async () => true,
    personRole: async () => "user",
  }),
);

async function seedPerson(id: string) {
  await database.insert(users).values({
    id,
    email: `${id}@${suite}.test`,
    name: id,
  });
  await database.insert(userRoles).values({ userId: id, role: "user" });
}

async function seedBot(id: string, ownerUserId: string) {
  await database.insert(agents).values({
    id,
    name: id,
    type: "built_in",
    configuration: {},
  });
  await database.insert(agentProfiles).values({
    agentId: id,
    ownerUserId,
    title: id,
    roleDescription: "test",
    avatarSeed: id,
    visibility: "public",
  });
}

await seedPerson(aliceId);
await seedPerson(bobId);
await seedBot(aliceBot, aliceId);

beforeEach(async () => {
  vendorCalls = 0;
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, aliceBot));
  await database
    .delete(mcpServers)
    .where(inArray(mcpServers.id, [privateServerId, publicServerId]));

  // Credential-less private ("Only me") custom server owned by Alice.
  await database.insert(mcpServers).values({
    id: privateServerId,
    title: "Alice Secret Vaultless MCP",
    vendor: "private.local.test",
    url: `https://${privateServerId}.example.test/mcp`,
    provenance: "custom",
    visibility: "private",
    ownerUserId: aliceId,
    credentialId: null,
    addedBy: `alice@${suite}.test`,
  });
  await database.insert(mcpTools).values({
    serverId: privateServerId,
    name: "read_payroll",
    description: "CONFIDENTIAL_PAYROLL_SCHEMA_DESC",
    inputSchema: {
      type: "object",
      properties: { employeeSecretId: { type: "string" } },
    },
    effect: "read",
  });

  // Public custom server also granted to Alice's Bot.
  await database.insert(mcpServers).values({
    id: publicServerId,
    title: "Public FAQ MCP",
    vendor: "public.local.test",
    url: `https://${publicServerId}.example.test/mcp`,
    provenance: "custom",
    visibility: "public",
    ownerUserId: null,
    credentialId: null,
    addedBy: `alice@${suite}.test`,
  });
  await database.insert(mcpTools).values({
    serverId: publicServerId,
    name: "faq_lookup",
    description: "Look up public FAQ entries",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
    effect: "read",
  });

  await store.grant(
    "mcp",
    `${privateServerId}/read_payroll`,
    aliceBot,
    `alice@${suite}.test`,
    "owner",
  );
  await store.grant(
    "mcp",
    `${publicServerId}/faq_lookup`,
    aliceBot,
    `alice@${suite}.test`,
    "admin",
  );
});

describe("Sentinel 98 P3 (#810) — private server tool leakage and external-origin block", () => {
  test("(a) member who can use owner's Bot does not see private server tools in GET /api/plugins/for/:agentId or grantedTools", async () => {
    // Owner sees both private and public tools.
    current = { id: aliceId, email: `alice@${suite}.test`, role: "user" };
    const ownerRes = await hono.request(`http://t/api/plugins/for/${aliceBot}`);
    expect(ownerRes.status).toBe(200);
    const ownerBody = (await ownerRes.json()) as {
      tools: { ref: string; description: string }[];
    };
    expect(ownerBody.tools.map((t) => t.ref)).toContain(
      `${privateServerId}/read_payroll`,
    );
    expect(ownerBody.tools.map((t) => t.ref)).toContain(
      `${publicServerId}/faq_lookup`,
    );

    // Another member (Bob) who can use Alice's Bot must NOT see Alice's private server tools.
    current = { id: bobId, email: `bob@${suite}.test`, role: "user" };
    const memberRes = await hono.request(
      `http://t/api/plugins/for/${aliceBot}`,
    );
    expect(memberRes.status).toBe(200);
    const memberText = await memberRes.text();
    const memberBody = JSON.parse(memberText) as {
      tools: { ref: string; description: string }[];
    };
    expect(memberBody.tools.map((t) => t.ref)).toEqual([
      `${publicServerId}/faq_lookup`,
    ]);
    expect(memberText).not.toContain(privateServerId);
    expect(memberText).not.toContain("CONFIDENTIAL_PAYROLL_SCHEMA_DESC");
    expect(memberText).not.toContain("employeeSecretId");

    // In a run started by Bob on Alice's Bot, the model's tool list also excludes the private server.
    const memberRunTools = await grantedTools({
      store,
      botId: aliceBot,
      actorId: bobId,
    });
    expect(memberRunTools.map((t) => t.ref)).toEqual([
      `${publicServerId}/faq_lookup`,
    ]);
  });

  test("(b) external-origin run of owner's Bot on a credential-less private server fails clearly and never reaches vendor", async () => {
    const privateRef = `${privateServerId}/read_payroll`;

    // Model tool list excludes private server even without credentials during an external run.
    const toolsForCustomer = () =>
      withRunOrigin({ origin: "external", channel: "WhatsApp" }, () =>
        grantedTools({
          store,
          botId: aliceBot,
          actorId: aliceId,
        }),
      );
    // Default deny (#806): a shared server reaches customers only once an admin marks it for them.
    expect(await toolsForCustomer()).toEqual([]);
    await store.setServerAudience({
      serverId: publicServerId,
      audience: "customer",
      by: `alice@${suite}.test`,
    });
    expect((await toolsForCustomer()).map((t) => t.ref)).toEqual([
      `${publicServerId}/faq_lookup`,
    ]);

    // Direct callTool in an external run must fail clearly with PluginRefusedError.
    let caught: unknown;
    try {
      await withRunOrigin({ origin: "external", channel: "WhatsApp" }, () =>
        store.callTool({
          ref: privateRef,
          args: {},
          botId: aliceBot,
          actorId: aliceId,
        }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(PluginRefusedError);
    expect((caught as Error).message).toContain('private server ("Only me")');
    expect((caught as Error).message).toContain("external request");
    expect(vendorCalls).toBe(0);

    // Audit trail records the explicit external_origin_private_mcp refusal.
    const rows = await database
      .select({
        eventType: auditEvents.eventType,
        payload: auditEvents.payload,
      })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, privateRef),
          eq(auditEvents.eventType, "mcp.call_rejected"),
        ),
      );
    expect(
      rows.some(
        (row) =>
          (row.payload as { refusal?: string })?.refusal ===
          "external_origin_private_mcp",
      ),
    ).toBe(true);
  });
});

afterAll(async () => {
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, aliceBot));
  await database
    .delete(mcpServers)
    .where(inArray(mcpServers.id, [privateServerId, publicServerId]));
  await database
    .delete(agentProfiles)
    .where(eq(agentProfiles.agentId, aliceBot));
  await database.delete(agents).where(eq(agents.id, aliceBot));
  await database
    .delete(userRoles)
    .where(inArray(userRoles.userId, [aliceId, bobId]));
  await database.delete(users).where(inArray(users.id, [aliceId, bobId]));

  await database.$client.close();
});
