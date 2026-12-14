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
import { mcpServers } from "../src/db/schema/plugins";
import { redirectUriFor } from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Ataques da Sentinel à entrega 95, item 3 (#3258), com PostgreSQL de verdade.
 *
 * O que se prova aqui: a migração 0175 deixa as linhas antigas como "Todos", e a lista esconde o
 * "Só eu" de quem não é dono. O que NÃO se prova aqui (ver sentinel-95-findings.test.ts): que o run
 * de um Bot respeite a mesma visibilidade.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const aliceId = `user_alice_${suite}`;
const bobId = `user_bob_${suite}`;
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

let current = { id: aliceId, email: `alice@${suite}.test`, role: "admin" };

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

const prefix = `sentinel95-${suite}`;
const legacyId = `${prefix}-legacy`;
const privateId = `${prefix}-private`;

afterAll(async () => {
  await database.delete(mcpServers).where(like(mcpServers.id, `${prefix}%`));
  await database.delete(agents).where(like(agents.id, `${prefix}%`));
  await database.$client.close();
});

describe("Sentinel 95: visibilidade com banco real (#3258)", () => {
  test("a migração 0175 deixa o servidor antigo (visibility NULL) visível para todos", async () => {
    await database.insert(mcpServers).values({
      id: legacyId,
      title: `Legacy ${suite}`,
      vendor: "legacy.example.com",
      url: `https://${legacyId}.example.com/mcp`,
      provenance: "custom",
      visibility: null,
      ownerUserId: null,
      addedBy: `alice@${suite}.test`,
    });

    const visibleToBob = await store.listServers({ viewerId: bobId });
    expect(visibleToBob.some((row) => row.id === legacyId)).toBe(true);

    const [row] = await database
      .select({ visibility: mcpServers.visibility })
      .from(mcpServers)
      .where(like(mcpServers.id, legacyId));
    expect(row?.visibility).toBeNull();
  });

  test("o 'Só eu' fica oculto para outra pessoa, inclusive admin", async () => {
    await database.insert(mcpServers).values({
      id: privateId,
      title: `Private ${suite}`,
      vendor: "private.example.com",
      url: `https://${privateId}.example.com/mcp`,
      provenance: "custom",
      visibility: "private",
      ownerUserId: aliceId,
      addedBy: `alice@${suite}.test`,
    });

    current = { id: bobId, email: `bob@${suite}.test`, role: "admin" };
    const response = await hono.request("http://t/api/plugins");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      servers: { id: string }[];
    };
    expect(body.servers.map((row) => row.id)).not.toContain(privateId);

    const update = await hono.request(
      `http://t/api/plugins/servers/${privateId}/visibility`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: "private" }),
      },
    );
    expect(update.status).toBe(404);
  });
});
