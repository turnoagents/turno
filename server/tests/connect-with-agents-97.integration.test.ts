import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { MCPMock } from "@copilotkit/aimock/mcp";
import { eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import type { ActionPolicy } from "../src/computer/policy";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  users,
} from "../src/db/schema";
import { catalogueEntry } from "../src/plugins/catalogue";
import { readConnectState, redirectUriFor } from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #810 through the real routes, store and PostgreSQL: choosing Bots before the OAuth consent seals
 * that choice in the state, and only after the callback grants the chosen Bot the app's READ tools.
 * The Bot that was not chosen keeps nothing.
 *
 * The route-level suite (`connect-with-agents-97.test.ts`) proves the same rule against an in-memory
 * store. This one proves the handshake, the tool classification and the grant rows survive a real
 * database, so a refactor cannot move the write behind a fake.
 *
 * Notion is the catalogue entry because it is the one user-oauth app that publishes explicit read
 * and write tool names and registers its OAuth client dynamically. The vendor is simulated: the
 * registration and token endpoints answer by hand, and the MCP endpoint is an MCPMock.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);

const SERVER = "notion";
const personId = `user_connect_agents_${suite}`;
const chosenBotId = `agent_connect_agents_chosen_${suite}`;
const otherBotId = `agent_connect_agents_other_${suite}`;
const READ_TOOL = "notion-search";
const WRITE_TOOL = "notion-create-pages";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const PUBLIC_URL = "https://openbot.test";
const APP_URL = "https://app.openbot.test";
const CLIENT_ID = `dyn-${suite}`;
const REFRESH_TOKEN = `rt-${suite}`;
const ACCESS_TOKEN = `at-${suite}`;
const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };

const entry = catalogueEntry(SERVER);
if (entry?.auth.kind !== "user-oauth") {
  throw new Error("notion is not a user-oauth catalogue entry");
}
if (!entry.host) {
  throw new Error("notion has no host to list tools from");
}
const VENDOR = entry.host;

const realVault = createCredentialStore(database);
const createdCredentials = new Set<string>();
const vault = {
  ...realVault,
  create: async (
    value: Parameters<typeof realVault.create>[0],
    executor?: Parameters<typeof realVault.create>[1],
  ) => {
    const row = await realVault.create(value, executor);
    createdCredentials.add(row.id);
    return row;
  },
  rotate: async (
    value: Parameters<typeof realVault.rotate>[0],
    executor?: Parameters<typeof realVault.rotate>[1],
  ) => {
    const row = await realVault.rotate(value, executor);
    createdCredentials.add(row.id);
    return row;
  },
};

const store = createPluginStore({
  brokerProvider: "composio",
  // The MCP server under test runs on loopback: the deployment's deliberate private-host exception.
  allowPrivateHosts: true,
  // The vendor is simulated by this suite's own function, and the MCP connection deliberately does
  // not use the process's `fetch`: it resolves and pins the address itself. The seam is how a
  // simulated vendor is still reachable; production supplies neither.
  mcpFetch: (input, init) => vendor(input, init),
  database,
  auditStore: createAuditStore(database),
  credentials: vault,
  encryptionKey: KEY,
  policy: () => policy,
  redirectUri: redirectUriFor(PUBLIC_URL),
});

function signedIn(): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: personId,
      email: `${personId}@openbot.test`,
      role: "admin",
    } as never);
    await next();
  };
}

const hono = new Hono().route(
  "/api/plugins",
  createPluginRoutes(store, signedIn(), async () => true, {
    publicUrl: PUBLIC_URL,
    appUrl: APP_URL,
    encryptionKey: KEY,
    personHasAccess: async (userId) => userId === personId,
    // The callback re-checks the person's role at that moment; this deployment says admin.
    personRole: async (userId) => (userId === personId ? "admin" : null),
  }),
);

const mock = new MCPMock();
mock.addTool({
  name: READ_TOOL,
  description: "Search pages and databases, read-only.",
  inputSchema: { type: "object", properties: {} },
});
mock.addTool({
  name: WRITE_TOOL,
  description: "Create pages, which is a write.",
  inputSchema: { type: "object", properties: {} },
});
let mockUrl = "";

const realFetch = globalThis.fetch;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Notion, as far as this deployment can tell. */
async function vendor(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname === "/register") {
    return json({ client_id: CLIENT_ID });
  }
  if (url.pathname === "/token") {
    const params = new URLSearchParams(String(init?.body));
    if (params.get("client_id") !== CLIENT_ID) {
      return json({ error: "invalid_client" }, 401);
    }
    if (params.get("grant_type") === "authorization_code") {
      return json({ refresh_token: REFRESH_TOKEN, scope: "" });
    }
    if (
      params.get("grant_type") === "refresh_token" &&
      params.get("refresh_token") === REFRESH_TOKEN
    ) {
      return json({ access_token: ACCESS_TOKEN, expires_in: 3600 });
    }
    return json({ error: "invalid_grant" }, 400);
  }
  // The MCP endpoint answers only the person's token, which is what makes Notion per-person.
  const authorization = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  ).get("authorization");
  if (authorization !== `Bearer ${ACCESS_TOKEN}`) {
    return json({ error: "invalid_token" }, 401);
  }
  return realFetch(mockUrl, init);
}

beforeAll(async () => {
  // `notion` is the catalogue's id, not one this suite invents, so a row already there is somebody
  // else's and this suite would replace its tools. Refused rather than risked.
  const [existing] = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, SERVER));
  if (existing) {
    throw new Error(
      "The test database already has a notion server row, so this suite will not run against it.",
    );
  }

  mockUrl = await mock.start();
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const target = String(input instanceof Request ? input.url : input);
    return target.startsWith(VENDOR)
      ? vendor(input, init)
      : realFetch(input, init);
  }) as typeof fetch;

  await database
    .insert(users)
    .values({
      id: personId,
      email: `${personId}@openbot.test`,
      name: personId,
      emailVerified: false,
    })
    .onConflictDoNothing();
  await database
    .insert(agents)
    .values([
      {
        id: chosenBotId,
        name: chosenBotId,
        type: "built_in",
        configuration: {},
      },
      { id: otherBotId, name: otherBotId, type: "built_in", configuration: {} },
    ])
    .onConflictDoNothing();
  await database
    .insert(agentProfiles)
    .values([
      {
        agentId: chosenBotId,
        title: "",
        roleDescription: "",
        avatarSeed: chosenBotId,
        visibility: "public",
      },
      {
        agentId: otherBotId,
        title: "",
        roleDescription: "",
        avatarSeed: otherBotId,
        visibility: "public",
      },
    ])
    .onConflictDoNothing();
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await mock.stop?.();
  await database
    .delete(pluginGrants)
    .where(inArray(pluginGrants.agentId, [chosenBotId, otherBotId]));
  await database
    .delete(mcpUserCredentials)
    .where(eq(mcpUserCredentials.userId, personId));
  await database.delete(mcpTools).where(eq(mcpTools.serverId, SERVER));
  await database.delete(mcpServers).where(eq(mcpServers.id, SERVER));
  if (createdCredentials.size > 0) {
    await database
      .delete(credentials)
      .where(inArray(credentials.id, [...createdCredentials]));
  }
  await database
    .delete(agentProfiles)
    .where(inArray(agentProfiles.agentId, [chosenBotId, otherBotId]));
  await database
    .delete(agents)
    .where(inArray(agents.id, [chosenBotId, otherBotId]));
  await database.delete(users).where(eq(users.id, personId));
  await database.$client.end({ timeout: 5 });
});

describe("connecting an app while choosing the Bots (#810), through PostgreSQL", () => {
  test("grants only the chosen Bot, and only the app's read tools, after the callback", async () => {
    await store.addServer({ key: SERVER, by: personId });

    const grantsBefore = await database
      .select({
        agentId: pluginGrants.agentId,
        ref: pluginGrants.ref,
      })
      .from(pluginGrants)
      .where(inArray(pluginGrants.agentId, [chosenBotId, otherBotId]));
    expect(grantsBefore).toEqual([]);
    expect(await store.connectionsFor(personId)).toEqual([]);

    const started = await hono.request(
      `http://t/api/plugins/servers/${SERVER}/connect`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: [chosenBotId] }),
      },
    );
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const stateParam =
      new URL(authorizationUrl).searchParams.get("state") ?? "";
    expect(stateParam.length).toBeGreaterThan(0);

    // The choice travels sealed server-side; nothing is granted before the person finishes consent.
    const sealed = await readConnectState(stateParam, KEY);
    expect(sealed?.grantAgents).toEqual([chosenBotId]);
    expect(
      await database
        .select({ ref: pluginGrants.ref })
        .from(pluginGrants)
        .where(inArray(pluginGrants.agentId, [chosenBotId, otherBotId])),
    ).toEqual([]);
    expect(await store.connectionsFor(personId)).toEqual([]);

    const back = await hono.request(
      `http://t/api/plugins/oauth/callback?code=code-${suite}&state=${encodeURIComponent(stateParam)}`,
    );
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe(
      `${APP_URL}/connections/${SERVER}`,
    );

    // The connection exists, and the advertised tools were classified: one read, one write.
    expect(
      (await store.connectionsFor(personId)).map((row) => row.serverId),
    ).toEqual([SERVER]);
    const tools = await store.appTools(SERVER);
    expect(
      tools.find((tool) => tool.ref === `${SERVER}/${READ_TOOL}`)?.read,
    ).toBe(true);
    expect(
      tools.find((tool) => tool.ref === `${SERVER}/${WRITE_TOOL}`)?.read,
    ).toBe(false);

    // Only the chosen Bot holds anything, and only the read tool.
    const grantsAfter = await database
      .select({
        agentId: pluginGrants.agentId,
        kind: pluginGrants.kind,
        ref: pluginGrants.ref,
        grantedBy: pluginGrants.grantedBy,
        grantedAs: pluginGrants.grantedAs,
      })
      .from(pluginGrants)
      .where(inArray(pluginGrants.agentId, [chosenBotId, otherBotId]));
    expect(grantsAfter).toEqual([
      {
        agentId: chosenBotId,
        kind: "mcp",
        ref: `${SERVER}/${READ_TOOL}`,
        grantedBy: personId,
        grantedAs: "admin",
      },
    ]);

    const chosenHeld = (await store.listForAgent(chosenBotId)).tools
      .map((tool) => tool.ref)
      .filter((ref) => ref.startsWith(`${SERVER}/`));
    expect(chosenHeld).toEqual([`${SERVER}/${READ_TOOL}`]);
    const otherHeld = (await store.listForAgent(otherBotId)).tools
      .map((tool) => tool.ref)
      .filter((ref) => ref.startsWith(`${SERVER}/`));
    expect(otherHeld).toEqual([]);
  });
});
