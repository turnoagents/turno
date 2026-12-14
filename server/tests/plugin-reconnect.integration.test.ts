import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import {
  type CredentialStoreValue,
  createCredentialStore,
  encryptSecret,
} from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  credentials as credentialRows,
  mcpServers,
  mcpUserCredentials,
  users,
} from "../src/db/schema";
import {
  accessGrantExpired,
  encodeAccessOnlyGrant,
} from "../src/plugins/access-only-grant";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The proof the draft was missing: a `user-oauth` connection's two ways of going stale, and a
 * reconnect racing the old credential's death, against a real PostgreSQL.
 *
 * WHAT IS REAL HERE. The database, the vault, the plugin store and the MCP client. The vendor is a
 * local HTTP server that answers 401, which is the shape a revoked or expired grant takes at the
 * transport. The point is not that the vendor says no; it is what this deployment writes down when
 * it does, and that two calls happening at once cannot leave a live token with no row or a row
 * naming a dead one.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const userId = `user_reconnect_${suite}`;
/**
 * Gmail, because it is one of the ten new connectors and its people-consent grants are the ones
 * that can arrive without a refresh token — the branch this suite exists for. The row is the
 * suite's own on a scratch database; {@link createdServerRow} records whether this run may remove
 * it, so a run against a database somebody else uses cannot take their connector away.
 */
const serverId = "gmail-mcp";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

let createdServerRow = false;
/** Whether this run put the deployment's OAuth client on the row, and may take it away. */
let installedClientId: string | null = null;

/**
 * The vendor, at the one seam every MCP request passes: global `fetch`. The catalogue pins the
 * host, so a local server cannot stand in for it; answering 401 for any request is exactly what a
 * revoked grant produces at this layer, and it keeps the test off the network.
 */
function vendorRefuses(delayMs: number) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    if (delayMs > 0) await Bun.sleep(delayMs);
    return new Response("unauthorized", { status: 401 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/** The vault, with the real store behind it and only the secret read spelled out. */
const vaultStore = createCredentialStore(database);
const vault = {
  readSecret: async (id: string) => {
    const [row] = await database
      .select({
        encryptedValue: credentialRows.encryptedValue,
        revokedAt: credentialRows.revokedAt,
      })
      .from(credentialRows)
      .where(eq(credentialRows.id, id));
    return row ?? null;
  },
  create: (value: CredentialStoreValue) => vaultStore.create(value),
  updateSecret: vaultStore.updateSecret,
  rotate: (value: CredentialStoreValue & { previousCredentialId: string }) =>
    vaultStore.rotate(value),
  findLiveByKey: vaultStore.findLiveByKey,
  isLive: vaultStore.isLive,
  revoke: vaultStore.revoke,
};

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: vault,
  encryptionKey: KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

async function connectionRow() {
  const [row] = await database
    .select({
      credentialId: mcpUserCredentials.credentialId,
      scope: mcpUserCredentials.scope,
    })
    .from(mcpUserCredentials)
    .where(
      and(
        eq(mcpUserCredentials.serverId, serverId),
        eq(mcpUserCredentials.userId, userId),
      ),
    );
  return row ?? null;
}

async function credentialState(id: string) {
  const [row] = await database
    .select({ revokedAt: credentialRows.revokedAt })
    .from(credentialRows)
    .where(eq(credentialRows.id, id));
  return row ?? null;
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({
      id: userId,
      email: `${userId}@openbot.test`,
      name: userId,
      emailVerified: false,
    })
    .onConflictDoNothing();

  const [existing] = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  if (!existing) {
    createdServerRow = true;
    await database.insert(mcpServers).values({
      id: serverId,
      title: "Gmail",
      vendor: "Google",
      url: "https://gmailmcp.googleapis.com/mcp/v1",
      provenance: "first-party",
    });
  }
  /*
   * A `user-oauth` listing refuses before it can reach the vendor without the deployment's client,
   * which is the state a real deployment is in until an admin pastes one. The test is about the
   * 401 after that step, so it installs a client the way the admin path does: encrypted, in the
   * vault, and pointed at by the server row.
   */
  const client = { clientId: "gmail-test-client", clientSecret: "test-secret" };
  const [credential] = await database
    .insert(credentialRows)
    .values({
      kind: "mcp_oauth_client",
      provider: serverId,
      keyId: "oauth-client",
      metadata: { clientId: client.clientId },
      encryptedValue: await encryptSecret(KEY, JSON.stringify(client)),
    })
    .returning({ id: credentialRows.id });
  if (!credential) throw new Error("client was not stored");
  installedClientId = credential.id;
  await database
    .update(mcpServers)
    .set({ credentialId: credential.id })
    .where(eq(mcpServers.id, serverId));
});

afterAll(async () => {
  await database
    .delete(mcpUserCredentials)
    .where(
      and(
        eq(mcpUserCredentials.serverId, serverId),
        eq(mcpUserCredentials.userId, userId),
      ),
    );
  await database
    .delete(credentialRows)
    .where(
      and(
        eq(credentialRows.kind, "mcp_user_token"),
        eq(credentialRows.provider, serverId),
        eq(credentialRows.keyId, userId),
      ),
    );
  if (createdServerRow)
    await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  if (installedClientId)
    await database
      .delete(credentialRows)
      .where(eq(credentialRows.id, installedClientId));
  await database.delete(users).where(eq(users.id, userId));
  // This file opened the pool; the suite runs every file in one process, so it closes it too.
  await database.$client.end({ timeout: 5 });
});

describe("a person's own connection against a real database", () => {
  test("an expired access-only grant reads as needing reconnection", async () => {
    await store.recordConnection({
      serverId,
      userId,
      refreshToken: encodeAccessOnlyGrant({
        accessToken: "expired-access",
        expiresAt: Date.now() - 60_000,
      }),
      scope: "https://www.googleapis.com/auth/gmail.readonly",
    });

    const [row] = await store.connectionsFor(userId);
    expect(row?.revoked).toBe(true);
    const held = await connectionRow();
    expect(held).not.toBeNull();
    const credential = await credentialState(held!.credentialId);
    // The expiry is metadata, not a revocation: the vault row is live until something acts on it.
    expect(credential?.revokedAt).toBeNull();
    expect(accessGrantExpired({ accessOnlyExpiresAt: Date.now() - 1 })).toBe(
      true,
    );
  });

  test("a 401 from the vendor marks the connection and revokes only the token that earned it", async () => {
    const restore = vendorRefuses(0);
    try {
      await store.recordConnection({
        serverId,
        userId,
        refreshToken: encodeAccessOnlyGrant({
          accessToken: "stale-access",
          expiresAt: null,
        }),
        scope: "https://www.googleapis.com/auth/gmail.readonly",
      });
      const before = await connectionRow();

      await store.refreshTools(serverId, userId);
      const after = await connectionRow();
      expect(after?.credentialId).toBe(before!.credentialId);
      const credential = await credentialState(before!.credentialId);
      expect(credential?.revokedAt).not.toBeNull();
      const [row] = await store.connectionsFor(userId);
      expect(row?.revoked).toBe(true);
    } finally {
      restore();
    }
  });

  test("a reconnect racing the old token's 401 keeps the new connection live and unduplicated", async () => {
    const restore = vendorRefuses(150);
    try {
      await store.recordConnection({
        serverId,
        userId,
        refreshToken: encodeAccessOnlyGrant({
          accessToken: "old-access",
          expiresAt: null,
        }),
        scope: "https://www.googleapis.com/auth/gmail.readonly",
      });
      const old = await connectionRow();

      /*
       * The 401 is already in flight when the person reconnects: the old listing holds the old
       * credential id and will revoke it on the way out. The reconnect swaps in a new row in the
       * meantime. What must survive is the NEW token and the single connection row that names it.
       */
      const refreshing = store.refreshTools(serverId, userId);
      await Bun.sleep(40);
      await store.recordConnection({
        serverId,
        userId,
        refreshToken: encodeAccessOnlyGrant({
          accessToken: "new-access",
          expiresAt: null,
        }),
        scope: "https://www.googleapis.com/auth/gmail.readonly",
      });
      await refreshing;

      const after = await connectionRow();
      expect(after).not.toBeNull();
      expect(after!.credentialId).not.toBe(old!.credentialId);
      const oldCredential = await credentialState(old!.credentialId);
      const newCredential = await credentialState(after!.credentialId);
      expect(oldCredential?.revokedAt).not.toBeNull();
      expect(newCredential?.revokedAt).toBeNull();

      const live = await vault.findLiveByKey({
        kind: "mcp_user_token",
        provider: serverId,
        keyId: userId,
      });
      expect(live?.id).toBe(after!.credentialId);
      const [connection] = await store.connectionsFor(userId);
      expect(connection?.revoked).toBe(false);
    } finally {
      restore();
    }
  });

  test("disconnecting ends the row and the vault secret, and claims only what it did", async () => {
    // Linear has no revocation endpoint in the catalogue, so no vendor call is made here.
    const linearServerId = "linear";
    const [existing] = await database
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(eq(mcpServers.id, linearServerId));
    const createdLinear = !existing;
    if (createdLinear)
      await database.insert(mcpServers).values({
        id: linearServerId,
        title: "Linear",
        vendor: "Linear",
        url: "https://mcp.linear.app/mcp",
        provenance: "first-party",
      });
    try {
      await store.recordConnection({
        serverId: linearServerId,
        userId,
        refreshToken: encodeAccessOnlyGrant({
          accessToken: "linear-access",
          expiresAt: null,
        }),
        scope: "read",
      });

      const answer = await store.disconnectUserConnection({
        serverId: linearServerId,
        userId,
        by: userId,
      });
      expect(answer).toEqual({
        disconnected: true,
        remoteRevocation: "unavailable",
        manageAccessUrl: null,
      });

      const [connection] = await database
        .select({ credentialId: mcpUserCredentials.credentialId })
        .from(mcpUserCredentials)
        .where(
          and(
            eq(mcpUserCredentials.serverId, linearServerId),
            eq(mcpUserCredentials.userId, userId),
          ),
        );
      expect(connection).toBeUndefined();

      const [credential] = await database
        .select({ revokedAt: credentialRows.revokedAt })
        .from(credentialRows)
        .where(
          and(
            eq(credentialRows.kind, "mcp_user_token"),
            eq(credentialRows.provider, linearServerId),
            eq(credentialRows.keyId, userId),
          ),
        );
      expect(credential?.revokedAt).not.toBeNull();

      const [audit] = await database
        .select({ eventType: auditEvents.eventType })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.account_disconnected"),
            eq(auditEvents.targetId, linearServerId),
          ),
        );
      expect(audit?.eventType).toBe("mcp.account_disconnected");

      // Repeating it settles rather than refusing.
      const again = await store.disconnectUserConnection({
        serverId: linearServerId,
        userId,
        by: userId,
      });
      expect(again.disconnected).toBe(true);
    } finally {
      await database
        .delete(mcpUserCredentials)
        .where(
          and(
            eq(mcpUserCredentials.serverId, linearServerId),
            eq(mcpUserCredentials.userId, userId),
          ),
        );
      await database
        .delete(credentialRows)
        .where(
          and(
            eq(credentialRows.kind, "mcp_user_token"),
            eq(credentialRows.provider, linearServerId),
            eq(credentialRows.keyId, userId),
          ),
        );
      if (createdLinear)
        await database
          .delete(mcpServers)
          .where(eq(mcpServers.id, linearServerId));
    }
  });
});
