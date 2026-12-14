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
import { agents } from "../src/db/schema/core";
import { mcpServers, mcpTools, pluginGrants } from "../src/db/schema/plugins";
import { redirectUriFor } from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Sentinel 95, item 3 (#3258): provas dos achados. Cada teste codifica o comportamento SEGURO e
 * falha contra a entrega atual; a mensagem do `expect` mostra o que aconteceu de fato.
 *
 * Achado A: `POST /servers/:id/connect` não consulta a visibilidade. Outra pessoa (ou um admin)
 * alcança o servidor "Só eu" de alguém e o serviço tenta registrar o cliente OAuth, devolvendo 502
 * com o título do servidor alheio em vez do 404 que a lista e o update já dão.
 *
 * Achado B: virar "Só eu" remove as credenciais das outras pessoas, mas não retira os grants dos
 * Bots delas. O Bot continua com a ferramenta do servidor que a lista já esconde.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const aliceId = `user_alice_${suite}`;
const bobId = `user_bob_${suite}`;
const botId = `sentinel95-bot-${suite}`;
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

const current = { id: bobId, email: `bob@${suite}.test`, role: "member" };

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
  }),
);

const prefix = `sentinel95f-${suite}`;
const oauthId = `${prefix}-oauth`;
const grantedId = `${prefix}-granted`;

afterAll(async () => {
  await database.delete(mcpServers).where(like(mcpServers.id, `${prefix}%`));
  await database.delete(agents).where(like(agents.id, `${prefix}%`));
  await database.$client.close();
});

describe("Sentinel 95: achados do 'Só eu' (#3258)", () => {
  test("A: conectar ao servidor 'Só eu' de outra pessoa deve dar 404", async () => {
    await database.insert(mcpServers).values({
      id: oauthId,
      title: `Alice OAuth ${suite}`,
      vendor: "oauth.example.com",
      url: `https://${oauthId}.example.com/mcp`,
      provenance: "custom",
      visibility: "private",
      ownerUserId: aliceId,
      addedBy: `alice@${suite}.test`,
      oauth: {
        authorizationServer: "http://127.0.0.1:9",
        resource: `https://${oauthId}.example.com/mcp`,
        metadata: {
          issuer: "http://127.0.0.1:9",
          authorization_endpoint: "http://127.0.0.1:9/authorize",
          token_endpoint: "http://127.0.0.1:9/token",
          registration_endpoint: "http://127.0.0.1:9/register",
        },
      },
    });

    const response = await hono.request(
      `http://t/api/plugins/servers/${oauthId}/connect`,
      { method: "POST" },
    );
    const body = (await response.json()) as { error?: string };

    expect(body.error ?? "").not.toContain(`Alice OAuth ${suite}`);
    expect(response.status).toBe(404);
  });

  test("B: virar 'Só eu' deve tirar a ferramenta do Bot de outra pessoa", async () => {
    await database.insert(mcpServers).values({
      id: grantedId,
      title: `Granted ${suite}`,
      vendor: "granted.example.com",
      url: `https://${grantedId}.example.com/mcp`,
      provenance: "custom",
      visibility: "public",
      ownerUserId: null,
      addedBy: `alice@${suite}.test`,
    });
    await database.insert(mcpTools).values({
      serverId: grantedId,
      name: "do_thing",
    });
    await database.insert(agents).values({
      id: botId,
      name: `Bob bot ${suite}`,
      type: "built_in",
      configuration: {},
    });
    await database.insert(pluginGrants).values({
      kind: "mcp",
      ref: `${grantedId}/do_thing`,
      agentId: botId,
      grantedBy: `admin@${suite}.test`,
      grantedAs: "admin",
    });

    // O admin torna o servidor privado da Alice; a credencial do Bob sai, o grant do Bot fica.
    await store.setServerVisibility({
      serverId: grantedId,
      visibility: "private",
      ownerUserId: aliceId,
      by: `alice@${suite}.test`,
    });

    const hiddenFromBob = await store.listServers({ viewerId: bobId });
    expect(hiddenFromBob.some((row) => row.id === grantedId)).toBe(false);

    const seenByBob = await store.appAccessForBot({
      userId: bobId,
      agentId: botId,
      composioConfigured: false,
    });
    expect(seenByBob.map((app) => app.key)).not.toContain(grantedId);

    const held = await store.listForAgent(botId);
    expect(held.tools.map((tool) => tool.ref)).not.toContain(
      `${grantedId}/do_thing`,
    );
  });
});
