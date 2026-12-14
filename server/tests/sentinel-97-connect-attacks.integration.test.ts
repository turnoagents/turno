import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import type { ActionPolicy } from "../src/computer/policy";
import { createCredential, createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { agents, userRoles, users } from "../src/db/schema/core";
import { agentProfiles } from "../src/db/schema/coworker";
import { mcpServers, mcpTools, pluginGrants } from "../src/db/schema/plugins";
import { readConnectState } from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Sentinel 97 (#810), com PostgreSQL real.
 *
 * O fluxo inteiro: POST /connect com agentIds, state selado, callback do OAuth e
 * applyConnectGrants. O token do fornecedor é respondido por um `fetch` falso; o resto é a rota,
 * o store e o banco de verdade.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const aliceId = `user_alice_${suite}`;
const bobId = `user_bob_${suite}`;
const adminId = `user_admin_${suite}`;
const aliceBot = `bot_alice_${suite}`;
const bobBot = `bot_bob_${suite}`;
const publicBot = `bot_public_${suite}`;
const laterBot = `bot_later_${suite}`;
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };
const credentials = createCredentialStore(database);
const auditStore = createAuditStore(database);

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials,
  encryptionKey: KEY,
  policy: () => policy,
  redirectUri: "https://openbot.test/api/plugins/oauth/callback",
});

let current = { id: aliceId, email: `alice@${suite}.test`, role: "user" };

const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", current as never);
  await next();
};

const roleOf = async (userId: string): Promise<"admin" | "user" | null> => {
  const [row] = await database
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, userId))
    .limit(1);
  return row?.role ?? null;
};

const hono = new Hono().route(
  "/api/plugins",
  createPluginRoutes(store, signedIn, async () => true, {
    publicUrl: "https://openbot.test",
    appUrl: "https://app.openbot.test",
    encryptionKey: KEY,
    personHasAccess: async () => true,
    personRole: roleOf,
  }),
);

const CALLBACK = "http://t/api/plugins/oauth/callback";
const testBots = [aliceBot, bobBot, publicBot, laterBot];

beforeEach(async () => {
  await database
    .delete(pluginGrants)
    .where(inArray(pluginGrants.agentId, testBots));
  await database.delete(mcpServers).where(like(mcpServers.id, `sentinel97-%`));
});

async function seedPerson(id: string, role: "admin" | "user") {
  await database.insert(users).values({
    id,
    email: `${id}@${suite}.test`,
    name: id,
  });
  await database.insert(userRoles).values({ userId: id, role });
}

async function seedBot(
  id: string,
  ownerUserId: string | null,
  visibility: "public" | "private",
) {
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
    visibility,
  });
}

let notionCredentialId: string | undefined;

async function seedNotion(
  tools: { name: string; effect: string | null; destructive?: boolean }[],
) {
  if (!notionCredentialId) {
    const credential = await createCredential(
      {
        encryptionKey: KEY,
        store: credentials,
        auditStore,
      } as never,
      {
        kind: "mcp_oauth_client",
        provider: "notion",
        keyId: `notion_${suite}`,
        metadata: {},
        plaintext: JSON.stringify({
          clientId: `client-${suite}`,
          clientSecret: `secret-${suite}`,
        }),
        actorUserId: adminId,
      },
    );
    notionCredentialId = credential.id;
  }
  await database.delete(mcpServers).where(eq(mcpServers.id, "notion"));
  await database.insert(mcpServers).values({
    id: "notion",
    title: "Notion",
    vendor: "Notion",
    url: "https://mcp.notion.com/mcp",
    provenance: "first-party",
    visibility: null,
    ownerUserId: null,
    credentialId: notionCredentialId,
    accountMode: "personal",
    ownerGrants: "any",
    addedBy: `admin@${suite}.test`,
  });
  if (tools.length > 0) {
    await database.insert(mcpTools).values(
      tools.map((tool) => ({
        serverId: "notion",
        name: tool.name,
        effect: tool.effect,
        destructive: tool.destructive ?? false,
      })),
    );
  }
}

async function withWillingVendor<T>(run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ refresh_token: "rt-1", scope: "read" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = realFetch;
  }
}

async function startConnect(
  actor: { id: string; email: string; role: "user" | "admin" },
  body: unknown,
  serverId = "notion",
) {
  current = actor;
  const response = await hono.request(
    `http://t/api/plugins/servers/${serverId}/connect`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const parsed = (await response.json()) as {
    authorizationUrl?: string;
    error?: string;
  };
  const state = parsed.authorizationUrl
    ? (new URL(parsed.authorizationUrl).searchParams.get("state") ?? "")
    : "";
  return { response, parsed, state };
}

async function callback(state: string, code = "code-1") {
  return hono.request(
    `${CALLBACK}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
  );
}

async function grantsFor(agentId: string) {
  return database
    .select({ ref: pluginGrants.ref, grantedAs: pluginGrants.grantedAs })
    .from(pluginGrants)
    .where(eq(pluginGrants.agentId, agentId))
    .orderBy(pluginGrants.ref);
}

await seedPerson(aliceId, "user");
await seedPerson(bobId, "user");
await seedPerson(adminId, "admin");
await seedBot(aliceBot, aliceId, "private");
await seedBot(bobBot, bobId, "private");
await seedBot(publicBot, null, "public");

const alice = {
  id: aliceId,
  email: `alice@${suite}.test`,
  role: "user" as const,
};
const admin = {
  id: adminId,
  email: `admin@${suite}.test`,
  role: "admin" as const,
};

describe("Sentinel 97: conectar escolhendo agentes (#810)", () => {
  test("o fluxo real concede só ferramentas de leitura", async () => {
    await seedNotion([
      { name: "notion-search", effect: "read" },
      { name: "notion-fetch", effect: "write" },
      { name: "notion-update-page", effect: "read" },
      { name: "notion-new-tool", effect: null },
    ]);

    const started = await startConnect(alice, { agentIds: [aliceBot] });
    expect(started.response.status).toBe(200);
    const decoded = await readConnectState(started.state, KEY);
    expect(decoded?.grantAgents).toEqual([aliceBot]);

    const response = await withWillingVendor(() => callback(started.state));
    expect(response.status).toBe(302);

    // O catálogo diz leitura para notion-fetch, mas o servidor real disse escrita: não entra.
    // notion-search é o único que o catálogo e o servidor chamam de leitura.
    const held = await grantsFor(aliceBot);
    expect(held).toEqual([{ ref: "notion/notion-search", grantedAs: "owner" }]);
  });

  test("servidor vira 'Só eu' durante o login: o callback não pode conceder", async () => {
    await seedNotion([{ name: "notion-search", effect: "read" }]);

    const started = await startConnect(alice, { agentIds: [aliceBot] });
    expect(started.response.status).toBe(200);

    // Um admin torna o servidor privado dele no meio do voo.
    await database
      .update(mcpServers)
      .set({ visibility: "private", ownerUserId: adminId })
      .where(eq(mcpServers.id, "notion"));

    const response = await withWillingVendor(() => callback(started.state));
    expect(response.status).toBe(302);
    expect(await grantsFor(aliceBot)).toEqual([]);
  });

  test("app vira 'shared' durante o login: o callback não concede", async () => {
    await seedNotion([{ name: "notion-search", effect: "read" }]);

    const started = await startConnect(admin, { agentIds: [publicBot] });
    expect(started.response.status).toBe(200);

    await database
      .update(mcpServers)
      .set({ accountMode: "shared" })
      .where(eq(mcpServers.id, "notion"));

    // O store real não carrega accountMode para uma linha não-brokered: a guarda do callback
    // compara com null. O teste da entrega usa um fake que devolve "shared" aqui.
    expect((await store.serverAddress("notion"))?.accountMode).toBe("shared");

    const response = await withWillingVendor(() => callback(started.state));
    expect(response.status).toBe(302);
    expect(await grantsFor(publicBot)).toEqual([]);
  });

  test("não dá para conceder ao Bot privado de outra pessoa, nem como admin", async () => {
    await seedNotion([{ name: "notion-search", effect: "read" }]);

    const asAlice = await startConnect(alice, { agentIds: [bobBot] });
    expect(asAlice.response.status).toBe(403);

    const asAdmin = await startConnect(admin, { agentIds: [bobBot] });
    expect(asAdmin.response.status).toBe(403);

    const all = await startConnect(admin, { agentIds: "all" });
    expect(all.response.status).toBe(200);
    expect((await readConnectState(all.state, KEY))?.grantAgents).not.toContain(
      bobBot,
    );
  });

  test("state adulterado não concede nada e volta para falha", async () => {
    await seedNotion([{ name: "notion-search", effect: "read" }]);

    const started = await startConnect(alice, { agentIds: [aliceBot] });
    expect(started.response.status).toBe(200);
    const at = Math.floor(started.state.length / 2);
    const replacement = started.state[at] === "A" ? "B" : "A";
    const tampered = `${started.state.slice(0, at)}${replacement}${started.state.slice(at + 1)}`;

    const response = await withWillingVendor(() => callback(tampered));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("connected=failed");
    expect(await grantsFor(aliceBot)).toEqual([]);
  });

  test("ferramenta marcada destructive não entra no grant de leitura", async () => {
    await seedNotion([
      { name: "notion-search", effect: "read", destructive: true },
    ]);

    const started = await startConnect(alice, { agentIds: [aliceBot] });
    expect(started.response.status).toBe(200);

    const response = await withWillingVendor(() => callback(started.state));
    expect(response.status).toBe(302);
    expect(await grantsFor(aliceBot)).toEqual([]);
  });

  test("rebaixamento de admin para user no meio do voo não concede ao Bot público", async () => {
    await seedNotion([{ name: "notion-search", effect: "read" }]);
    current = admin;
    const started = await startConnect(admin, { agentIds: "all" });
    expect(started.response.status).toBe(200);

    await database
      .update(userRoles)
      .set({ role: "user" })
      .where(eq(userRoles.userId, adminId));

    const response = await withWillingVendor(() => callback(started.state));
    expect(response.status).toBe(302);
    expect(await grantsFor(publicBot)).toEqual([]);
  });

  test("Bot transferido de dono no meio do voo não recebe o grant", async () => {
    await seedNotion([{ name: "notion-search", effect: "read" }]);
    const started = await startConnect(alice, { agentIds: [aliceBot] });
    expect(started.response.status).toBe(200);

    await database
      .update(agentProfiles)
      .set({ ownerUserId: bobId })
      .where(eq(agentProfiles.agentId, aliceBot));

    const response = await withWillingVendor(() => callback(started.state));
    expect(response.status).toBe(302);
    expect(await grantsFor(aliceBot)).toEqual([]);
  });

  test("GET /api/plugins não mostra o servidor privado de outra pessoa", async () => {
    const privateId = `sentinel97-private-${suite}`;
    await database.insert(mcpServers).values({
      id: privateId,
      title: "Private",
      vendor: "private.example.com",
      url: `https://${privateId}.example.com/mcp`,
      provenance: "custom",
      visibility: "private",
      ownerUserId: adminId,
      addedBy: `admin@${suite}.test`,
    });

    current = alice;
    const response = await hono.request("http://t/api/plugins");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      catalogue: {
        key: string;
        readTools: string[];
        writeTools: string[];
      }[];
      servers: { id: string; visibility: string | null }[];
    };
    expect(body.servers.some((server) => server.id === privateId)).toBe(false);
    const notion = body.catalogue.find((entry) => entry.key === "notion");
    expect(notion?.readTools).toContain("notion-search");
    expect(notion?.writeTools).toContain("notion-update-page");

    // Nem o admin que não é dono, embora admin veja a lista do deployment.
    current = { ...admin, id: `user_other_admin_${suite}` };
    const adminResponse = await hono.request("http://t/api/plugins");
    const adminBody = (await adminResponse.json()) as {
      servers: { id: string }[];
    };
    expect(adminBody.servers.some((server) => server.id === privateId)).toBe(
      false,
    );
  });

  test('"all" não alcança um agente criado depois do clique', async () => {
    await seedNotion([{ name: "notion-search", effect: "read" }]);

    const started = await startConnect(admin, { agentIds: "all" });
    expect(started.response.status).toBe(200);
    const decoded = await readConnectState(started.state, KEY);
    expect(decoded?.grantAgents).toEqual([publicBot]);

    await seedBot(laterBot, null, "public");
    const response = await withWillingVendor(() => callback(started.state));
    expect(response.status).toBe(302);

    const later = await grantsFor(laterBot);
    expect(later).toEqual([]);
  });
});

afterAll(async () => {
  await database
    .delete(pluginGrants)
    .where(like(pluginGrants.agentId, `%${suite}%`));
  await database.delete(mcpServers).where(eq(mcpServers.id, "notion"));
  await database
    .delete(agentProfiles)
    .where(like(agentProfiles.agentId, `%${suite}%`));
  await database.delete(agents).where(like(agents.id, `%${suite}%`));
  await database.delete(userRoles).where(like(userRoles.userId, `%${suite}%`));
  await database.delete(users).where(like(users.id, `%${suite}%`));
  await database.$client.close();
});
