import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, like } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { withRunOrigin } from "../src/agents/run-origin";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import type { ActionPolicy } from "../src/computer/policy";
import { createCredential, createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  credentials as credentialsTable,
  userRoles,
  users,
} from "../src/db/schema/core";
import { agentProfiles } from "../src/db/schema/coworker";
import {
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
} from "../src/db/schema/plugins";
import { sharedUseApprovals } from "../src/db/schema/shared-use";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Sentinel 98 — rodada adversarial na correção dos achados da 95 (#3258) e da 97 (#810).
 *
 * Cada teste codifica o comportamento SEGURO da correção; um que falhasse contra ela seria a prova
 * do achado. Os testes em "observações de fronteira" são informativos: registram o comportamento
 * atual de duas fronteiras que o relatório SENTINEL-98.md deixa para o Atlas decidir.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const aliceId = `user_alice_${suite}`;
const bobId = `user_bob_${suite}`;
const carolId = `user_carol_${suite}`;
const aliceBot = `bot_alice_${suite}`;
const bobBot = `bot_bob_${suite}`;
const unownedBot = `bot_unowned_${suite}`;
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };
const credentialStore = createCredentialStore(database);
const auditStore = createAuditStore(database);

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: credentialStore,
  encryptionKey: KEY,
  policy: () => policy,
});

let current = { id: bobId, email: `bob@${suite}.test`, role: "user" };

const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", current as never);
  await next();
};

const hono = new Hono().route(
  "/api/plugins",
  createPluginRoutes(
    store,
    signedIn,
    async (_actor, botId) =>
      botId === aliceBot || botId === bobBot || botId === unownedBot,
    {
      publicUrl: "https://openbot.test",
      appUrl: "https://app.openbot.test",
      encryptionKey: KEY,
      personHasAccess: async () => true,
    },
  ),
);

const prefix = `sentinel98-${suite}`;

async function seedPeople() {
  await database
    .insert(users)
    .values([
      { id: aliceId, email: `${aliceId}@${suite}.test`, name: "Alice" },
      { id: bobId, email: `${bobId}@${suite}.test`, name: "Bob" },
      { id: carolId, email: `${carolId}@${suite}.test`, name: "Carol" },
    ])
    .onConflictDoNothing();
  await database
    .insert(userRoles)
    .values([
      { userId: aliceId, role: "user" },
      { userId: bobId, role: "user" },
      { userId: carolId, role: "admin" },
    ])
    .onConflictDoNothing();
}

async function seedBot(
  id: string,
  ownerUserId: string | null,
  visibility: "public" | "private" = "private",
) {
  await database
    .insert(agents)
    .values({ id, name: id, type: "built_in", configuration: {} })
    .onConflictDoNothing();
  await database
    .insert(agentProfiles)
    .values({
      agentId: id,
      ownerUserId,
      title: id,
      roleDescription: "test",
      avatarSeed: id,
      visibility,
    })
    .onConflictDoNothing();
}

async function seedServer(
  id: string,
  options: {
    visibility: "private" | "public" | null;
    ownerUserId: string | null;
    addedBy?: string;
    url?: string;
  },
) {
  await database.insert(mcpServers).values({
    id,
    title: `Server ${id}`,
    vendor: "sentinel98.test",
    url: options.url ?? `https://${id}.example.test/mcp`,
    provenance: "custom",
    visibility: options.visibility,
    ownerUserId: options.ownerUserId,
    ownerGrants: "any",
    addedBy: options.addedBy ?? `alice@${suite}.test`,
  });
}

async function seedTool(serverId: string, name: string, effect = "read") {
  await database.insert(mcpTools).values({ serverId, name, effect });
}

async function grant(serverId: string, tool: string, agentId: string) {
  await database.insert(pluginGrants).values({
    kind: "mcp",
    ref: `${serverId}/${tool}`,
    agentId,
    grantedBy: `admin@${suite}.test`,
    grantedAs: "admin",
  });
}

async function refusalFor(ref: string) {
  const rows = await database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.call_rejected"),
        eq(auditEvents.targetId, ref),
      ),
    )
    .orderBy(desc(auditEvents.createdAt))
    .limit(1);
  return (rows[0]?.payload ?? null) as { refusal?: string } | null;
}

function actorFor(id: string, role: "user" | "admin" = "user") {
  return { id, email: `${id}@${suite}.test`, role };
}

await seedPeople();
await seedBot(aliceBot, aliceId);
await seedBot(bobBot, bobId);
await seedBot(unownedBot, null, "public");

beforeEach(async () => {
  await database
    .delete(sharedUseApprovals)
    .where(like(sharedUseApprovals.serverId, `${prefix}%`));
  await database
    .delete(mcpUserCredentials)
    .where(like(mcpUserCredentials.serverId, `${prefix}%`));
  await database
    .delete(pluginGrants)
    .where(inArray(pluginGrants.agentId, [aliceBot, bobBot, unownedBot]));
  await database.delete(mcpTools).where(like(mcpTools.serverId, `${prefix}%`));
  await database.delete(mcpServers).where(like(mcpServers.id, `${prefix}%`));
});

describe("98 P1 — linha antiga (visibility NULL, 'Todos') não pode ser tomada por um membro", () => {
  test("membro comum não muda a audiência de um servidor legado que não foi ele que adicionou", async () => {
    const id = `${prefix}-legacy`;
    await seedServer(id, {
      visibility: null,
      ownerUserId: null,
      addedBy: `alice@${suite}.test`,
    });
    // A credencial da Alice existe hoje; a troca de audiência por um terceiro a revoga.
    const aliceCredential = await createCredential(
      {
        encryptionKey: KEY,
        store: credentialStore,
        auditStore,
      } as never,
      {
        kind: "mcp_user_token",
        provider: "sentinel98",
        keyId: `alice_${id}`,
        metadata: {},
        plaintext: JSON.stringify({ refresh_token: "alice-refresh" }),
        actorUserId: aliceId,
      },
    );
    await database.insert(mcpUserCredentials).values({
      serverId: id,
      userId: aliceId,
      credentialId: aliceCredential.id,
      scope: "read",
    });
    await grant(id, "read", aliceBot);

    current = actorFor(bobId);
    const response = await hono.request(
      `http://t/api/plugins/servers/${id}/visibility`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: "private" }),
      },
    );

    // NULL lê como "Todos": só um admin pode mudar a audiência.
    expect(response.status).toBe(403);

    const [row] = await database
      .select({
        visibility: mcpServers.visibility,
        ownerUserId: mcpServers.ownerUserId,
      })
      .from(mcpServers)
      .where(eq(mcpServers.id, id))
      .limit(1);
    expect({ visibility: row?.visibility, owner: row?.ownerUserId }).toEqual({
      visibility: null,
      owner: null,
    });
    const held = await database
      .select({ userId: mcpUserCredentials.userId })
      .from(mcpUserCredentials)
      .where(eq(mcpUserCredentials.serverId, id));
    expect(held.map((credential) => credential.userId)).toEqual([aliceId]);
    const [credential] = await database
      .select({ revokedAt: credentialsTable.revokedAt })
      .from(credentialsTable)
      .where(eq(credentialsTable.id, aliceCredential.id))
      .limit(1);
    expect(credential?.revokedAt).toBeNull();
  });
});

describe("98 — limpeza transacional do 'Só eu'", () => {
  test("credenciais, grants e aprovações de terceiros saem; os do dono ficam; prefixo e '/' não escapam", async () => {
    const id = `${prefix}-clean`;
    const related = `${id}-b`;
    await seedServer(id, {
      visibility: "public",
      ownerUserId: null,
      url: "http://127.0.0.1:9/mcp",
    });
    await seedServer(related, {
      visibility: "public",
      ownerUserId: null,
      url: "http://127.0.0.1:9/mcp",
    });
    await seedTool(id, "do_thing");
    await seedTool(id, "tool/sub");
    await seedTool(related, "other");
    await grant(id, "do_thing", aliceBot);
    await grant(id, "do_thing", bobBot);
    await grant(id, "tool/sub", bobBot);
    await grant(related, "other", bobBot);
    await database.insert(sharedUseApprovals).values([
      {
        agentId: aliceBot,
        serverId: id,
        audience: "owner",
        outsideInput: false,
        approvedBy: `admin@${suite}.test`,
        approvedAs: "admin",
      },
      {
        agentId: bobBot,
        serverId: id,
        audience: "owner",
        outsideInput: false,
        approvedBy: `admin@${suite}.test`,
        approvedAs: "admin",
      },
    ]);
    const credentialIds: Record<string, string> = {};
    for (const [person, userId] of [
      ["alice", aliceId],
      ["bob", bobId],
    ] as const) {
      const credential = await createCredential(
        {
          encryptionKey: KEY,
          store: credentialStore,
          auditStore,
        } as never,
        {
          kind: "mcp_user_token",
          provider: "sentinel98",
          keyId: `${person}_${id}`,
          metadata: {},
          plaintext: JSON.stringify({ refresh_token: `${person}-refresh` }),
          actorUserId: userId,
        },
      );
      credentialIds[person] = credential.id;
      await database.insert(mcpUserCredentials).values({
        serverId: id,
        userId,
        credentialId: credential.id,
        scope: "read",
      });
    }

    await store.setServerVisibility({
      serverId: id,
      visibility: "private",
      ownerUserId: aliceId,
      by: `alice@${suite}.test`,
    });

    const heldCredentials = await database
      .select({ userId: mcpUserCredentials.userId })
      .from(mcpUserCredentials)
      .where(eq(mcpUserCredentials.serverId, id));
    expect(heldCredentials.map((row) => row.userId)).toEqual([aliceId]);
    const revoked = await database
      .select({
        id: credentialsTable.id,
        revokedAt: credentialsTable.revokedAt,
      })
      .from(credentialsTable)
      .where(inArray(credentialsTable.id, Object.values(credentialIds)));
    const revokedById = new Map(revoked.map((row) => [row.id, row.revokedAt]));
    expect(revokedById.get(credentialIds.alice)).toBeNull();
    expect(revokedById.get(credentialIds.bob)).not.toBeNull();

    const grants = await database
      .select({ ref: pluginGrants.ref, agentId: pluginGrants.agentId })
      .from(pluginGrants)
      .where(inArray(pluginGrants.agentId, [aliceBot, bobBot]));
    grants.sort((left, right) =>
      `${left.ref}|${left.agentId}`.localeCompare(
        `${right.ref}|${right.agentId}`,
      ),
    );
    expect(grants).toEqual([
      { ref: `${related}/other`, agentId: bobBot },
      { ref: `${id}/do_thing`, agentId: aliceBot },
    ]);

    const approvals = await database
      .select({ agentId: sharedUseApprovals.agentId })
      .from(sharedUseApprovals)
      .where(eq(sharedUseApprovals.serverId, id));
    expect(approvals.map((row) => row.agentId)).toEqual([aliceBot]);
  });

  test("addCustomServer recusa id com '/'", async () => {
    await expect(
      store.addCustomServer({
        id: `${prefix}/escape`,
        title: "Escape",
        url: "https://escape.example.test/mcp",
        by: `alice@${suite}.test`,
      }),
    ).rejects.toThrow();
  });
});

describe("98 — leituras depois do 'Só eu'", () => {
  test("lista, apps, giveable e inspectApp escondem de terceiros, inclusive do Bot de outra pessoa", async () => {
    const id = `${prefix}-read`;
    await seedServer(id, {
      visibility: "private",
      ownerUserId: aliceId,
    });
    await seedTool(id, "read");
    await grant(id, "read", aliceBot);
    await grant(id, "read", bobBot);

    expect(
      (await store.listServers({ viewerId: aliceId })).some(
        (server) => server.id === id,
      ),
    ).toBe(true);
    for (const viewer of [bobId, carolId]) {
      expect(
        (await store.listServers({ viewerId: viewer })).some(
          (server) => server.id === id,
        ),
      ).toBe(false);
    }

    expect(
      (await store.listForAgent(aliceBot)).tools.map((tool) => tool.ref),
    ).toContain(`${id}/read`);
    expect(
      (await store.listForAgent(bobBot)).tools.map((tool) => tool.ref),
    ).not.toContain(`${id}/read`);

    // O Bot da Alice não aparece para o Bob, e nem para o próprio Bob quando ele fala com o Bot
    // dela num Espaço (a checagem por pessoa).
    expect(
      (
        await store.appAccessForBot({
          userId: aliceId,
          agentId: aliceBot,
          composioConfigured: false,
        })
      ).map((app) => app.key),
    ).toContain(id);
    for (const [userId, agentId] of [
      [bobId, bobBot],
      [bobId, aliceBot],
    ] as const) {
      expect(
        (
          await store.appAccessForBot({
            userId,
            agentId,
            composioConfigured: false,
          })
        ).map((app) => app.key),
      ).not.toContain(id);
    }

    expect(
      (
        await store.giveableApps({ userId: aliceId, composioConfigured: false })
      ).map((app) => app.key),
    ).toContain(id);
    expect(
      (
        await store.giveableApps({ userId: bobId, composioConfigured: false })
      ).map((app) => app.key),
    ).not.toContain(id);

    expect(
      await store.inspectApp({
        app: id,
        agentId: aliceBot,
        userId: aliceId,
        composioConfigured: false,
      }),
    ).not.toBeNull();
    expect(
      await store.inspectApp({
        app: id,
        agentId: aliceBot,
        userId: bobId,
        composioConfigured: false,
      }),
    ).toBeNull();
    expect(
      await store.inspectApp({
        app: id,
        agentId: bobBot,
        userId: aliceId,
        composioConfigured: false,
      }),
    ).toBeNull();
  });
});

describe("98 — o portão do callTool", () => {
  test("actorId vazio não atravessa dono de Bot; menção de terceiro num Espaço não chama o servidor do dono", async () => {
    const id = `${prefix}-call`;
    await seedServer(id, {
      visibility: "private",
      ownerUserId: aliceId,
      url: "http://127.0.0.1:9/mcp",
    });
    await seedTool(id, "read");
    await grant(id, "read", aliceBot);
    await grant(id, "read", bobBot);
    await grant(id, "read", unownedBot);
    const ref = `${id}/read`;

    const refused = async (actorId: string, botId: string) => {
      try {
        await store.callTool({
          ref,
          args: {},
          botId,
          actorId,
          initiator: { kind: "person", id: actorId || "system" },
        });
        return null;
      } catch (error) {
        return error instanceof PluginRefusedError ? error.message : error;
      }
    };

    // Rotina/sistema (actorId ""): o dono do Bot ainda manda. Bot de outra pessoa e Bot sem dono
    // continuam fora.
    expect(await refused("", bobBot)).not.toBeNull();
    expect(await refused("", unownedBot)).not.toBeNull();
    // A menção de um terceiro num Espaço ao Bot do dono: o ator é o terceiro, então recusa.
    expect(await refused(bobId, aliceBot)).not.toBeNull();
    expect((await refusalFor(ref))?.refusal).toBe("private_server_hidden");

    // O dono e o sistema no Bot do dono passam pelo portão privado e só param na rede de teste.
    for (const actorId of [aliceId, ""]) {
      let error: unknown = null;
      try {
        await store.callTool({
          ref,
          args: {},
          botId: aliceBot,
          actorId,
          initiator: { kind: "person", id: aliceId },
        });
      } catch (caught) {
        error = caught;
      }
      expect(error instanceof PluginRefusedError).toBe(false);
    }
  });

  test("corrida: lista lida antes do 'Só eu' não serve depois; o dono continua", async () => {
    const id = `${prefix}-race`;
    await seedServer(id, {
      visibility: "public",
      ownerUserId: null,
      url: "http://127.0.0.1:9/mcp",
    });
    await seedTool(id, "read");
    await grant(id, "read", aliceBot);
    await grant(id, "read", bobBot);
    const ref = `${id}/read`;

    // O run do Bot do Bob carrega a ferramenta antes da virada.
    expect(
      (await store.listForAgent(bobBot)).tools.map((tool) => tool.ref),
    ).toContain(ref);

    await store.setServerVisibility({
      serverId: id,
      visibility: "private",
      ownerUserId: aliceId,
      by: `alice@${suite}.test`,
    });

    // Mesmo um grant criado por outro caminho depois da virada (a limpeza não o viu) não vale:
    // o portão de leitura refaz a checagem.
    await grant(id, "read", bobBot);

    // A chamada com a lista em cache é barrada no portão, não na lista.
    let bobError: unknown = null;
    try {
      await store.callTool({
        ref,
        args: {},
        botId: bobBot,
        actorId: bobId,
        initiator: { kind: "person", id: bobId },
      });
    } catch (error) {
      bobError = error;
    }
    expect(bobError).toBeInstanceOf(PluginRefusedError);
    expect((await refusalFor(ref))?.refusal).toBe("private_server_hidden");

    // O dono, no Bot dele, segue passando do portão.
    let aliceError: unknown = null;
    try {
      await store.callTool({
        ref,
        args: {},
        botId: aliceBot,
        actorId: aliceId,
        initiator: { kind: "person", id: aliceId },
      });
    } catch (error) {
      aliceError = error;
    }
    expect(aliceError instanceof PluginRefusedError).toBe(false);
  });
});

describe("98 — observações de fronteira", () => {
  test("o Bot do dono não lista os refs do servidor privado para quem só pode usar o Bot", async () => {
    const id = `${prefix}-for`;
    await seedServer(id, {
      visibility: "private",
      ownerUserId: aliceId,
    });
    await seedTool(id, "read");
    await grant(id, "read", aliceBot);

    current = actorFor(bobId);
    const response = await hono.request(`http://t/api/plugins/for/${aliceBot}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      tools: { ref: string }[];
    };
    // A regra "Só eu" vale também para a lista: nome, descrição e schema não chegam ao Bob.
    expect(body.tools.map((tool) => tool.ref)).not.toContain(`${id}/read`);
  });

  test("run externo do dono não alcança um servidor privado, mesmo sem credencial", async () => {
    const id = `${prefix}-external`;
    await seedServer(id, {
      visibility: "private",
      ownerUserId: aliceId,
      url: "http://127.0.0.1:9/mcp",
    });
    await seedTool(id, "read");
    await grant(id, "read", aliceBot);
    const ref = `${id}/read`;

    let error: unknown = null;
    try {
      await withRunOrigin("external", () =>
        store.callTool({
          ref,
          args: {},
          botId: aliceBot,
          actorId: aliceId,
          initiator: { kind: "person", id: aliceId },
        }),
      );
    } catch (caught) {
      error = caught;
    }
    // O ator é o dono, mas quem fala é um cliente: "Só eu" recusa a chamada antes da rede.
    expect(error instanceof PluginRefusedError).toBe(true);
  });
});

describe("98 — rotas com banco real", () => {
  test("connect, visibility, delete, refresh e account-mode respondem 404 igual a id inexistente", async () => {
    const id = `${prefix}-routes`;
    const missing = `${prefix}-missing`;
    await seedServer(id, {
      visibility: "private",
      ownerUserId: aliceId,
    });

    current = actorFor(bobId);
    const admin = actorFor(carolId, "admin");
    const cases: {
      label: string;
      method: string;
      suffix: string;
      actor: typeof current;
      body?: unknown;
    }[] = [
      {
        label: "connect",
        method: "POST",
        suffix: "/connect",
        actor: current,
        body: { agentIds: [bobBot] },
      },
      {
        label: "visibility",
        method: "PUT",
        suffix: "/visibility",
        actor: current,
        body: { visibility: "public" },
      },
      { label: "delete", method: "DELETE", suffix: "", actor: current },
      {
        label: "refresh",
        method: "POST",
        suffix: "/refresh",
        actor: admin,
      },
      {
        label: "account-mode",
        method: "PUT",
        suffix: "/account-mode",
        actor: admin,
        body: { mode: "shared" },
      },
      {
        label: "oauth-client",
        method: "POST",
        suffix: "/oauth-client",
        actor: admin,
        body: { clientId: "cid", clientSecret: "secret" },
      },
      {
        label: "owner-grants",
        method: "PUT",
        suffix: "/owner-grants",
        actor: admin,
        body: { ownerGrants: "any" },
      },
    ];

    for (const entry of cases) {
      current = entry.actor;
      const init = (body: unknown): RequestInit => ({
        method: entry.method,
        ...(body !== undefined
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      });
      const priv = await hono.request(
        `http://t/api/plugins/servers/${id}${entry.suffix}`,
        init(entry.body),
      );
      const miss = await hono.request(
        `http://t/api/plugins/servers/${missing}${entry.suffix}`,
        init(entry.body),
      );
      expect({
        route: entry.label,
        status: priv.status,
        body: await priv.text(),
      }).toEqual({
        route: entry.label,
        status: miss.status,
        body: await miss.text(),
      });
    }
  });

  test("connect com agentIds do Bob num servidor privado da Alice é 404 e não chega ao fornecedor", async () => {
    const id = `${prefix}-connect`;
    await seedServer(id, {
      visibility: "private",
      ownerUserId: aliceId,
      url: `http://127.0.0.1:9/mcp`,
    });
    current = actorFor(bobId);
    const response = await hono.request(
      `http://t/api/plugins/servers/${id}/connect`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: [bobBot] }),
      },
    );
    expect(response.status).toBe(404);
  });
});

afterAll(async () => {
  await database
    .delete(sharedUseApprovals)
    .where(like(sharedUseApprovals.serverId, `${prefix}%`));
  await database
    .delete(mcpUserCredentials)
    .where(like(mcpUserCredentials.serverId, `${prefix}%`));
  await database
    .delete(pluginGrants)
    .where(inArray(pluginGrants.agentId, [aliceBot, bobBot, unownedBot]));
  await database.delete(mcpTools).where(like(mcpTools.serverId, `${prefix}%`));
  await database.delete(mcpServers).where(like(mcpServers.id, `${prefix}%`));
  await database
    .delete(agentProfiles)
    .where(inArray(agentProfiles.agentId, [aliceBot, bobBot, unownedBot]));
  await database
    .delete(agents)
    .where(inArray(agents.id, [aliceBot, bobBot, unownedBot]));
  await database
    .delete(userRoles)
    .where(inArray(userRoles.userId, [aliceId, bobId, carolId]));
  await database
    .delete(users)
    .where(inArray(users.id, [aliceId, bobId, carolId]));
  await database.$client.close();
});
