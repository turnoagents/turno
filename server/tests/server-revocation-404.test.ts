import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { revokedAccess, users } from "../src/db/schema/core";
import { accountServers, serverClaims } from "../src/db/schema/servers";
import { createPeopleStore } from "../src/people/store";
import { ClaimGoneError, createAccountServerStore } from "../src/servers/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #404 M-04 — revoking a person's access ends their claims and registered servers in the same
 * transaction as their sessions, and leaves everybody else's alone.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const removed = `revoked-${suite}`;
const kept = `kept-${suite}`;
const people = createPeopleStore(database, []);
const servers = createAccountServerStore({ database });

beforeAll(async () => {
  await database.insert(users).values([
    {
      id: removed,
      email: `${removed}@example.test`,
      name: "Removida",
      emailVerified: false,
    },
    {
      id: kept,
      email: `${kept}@example.test`,
      name: "Mantida",
      emailVerified: false,
    },
  ]);
});

afterAll(async () => {
  await database
    .delete(serverClaims)
    .where(inArray(serverClaims.ownerUserId, [removed, kept]));
  await database
    .delete(accountServers)
    .where(inArray(accountServers.ownerUserId, [removed, kept]));
  await database
    .delete(revokedAccess)
    .where(inArray(revokedAccess.email, [`${removed}@example.test`]));
  await database.delete(users).where(inArray(users.id, [removed, kept]));
  await database.$client.end({ timeout: 5 });
});

async function registered(userId: string, address: string) {
  const claim = await servers.createClaim(userId, { name: "Servidor" });
  return {
    ...(await servers.register({ claim: claim.claim, address })),
    claim: claim.claim,
  };
}

describe("revoking access", () => {
  test("removes the person's claims and servers and leaves another person's alone", async () => {
    const removedOpen = await servers.createClaim(removed, {
      name: "Claim aberto",
    });
    const removedServer = await registered(
      removed,
      "https://removed-server.example.test",
    );
    const keptServer = await registered(
      kept,
      "https://kept-server.example.test",
    );

    expect(
      await servers.heartbeat(removedServer.server.id, removedServer.token),
    ).not.toBeNull();
    expect(
      await servers.heartbeat(keptServer.server.id, keptServer.token),
    ).not.toBeNull();

    await people.revoke(removed, "admin-1");

    // The claim row and the registered server die together with the sessions.
    const removedClaims = await database
      .select({ id: serverClaims.id })
      .from(serverClaims)
      .where(eq(serverClaims.ownerUserId, removed));
    const removedServers = await database
      .select({ id: accountServers.id })
      .from(accountServers)
      .where(eq(accountServers.ownerUserId, removed));
    expect(removedClaims).toHaveLength(0);
    expect(removedServers).toHaveLength(0);

    // The open claim cannot be spent and the old heartbeat token no longer authenticates.
    await expect(
      servers.register({
        claim: removedOpen.claim,
        address: "https://after-revoke.example.test",
      }),
    ).rejects.toBeInstanceOf(ClaimGoneError);
    expect(
      await servers.heartbeat(removedServer.server.id, removedServer.token),
    ).toBeNull();

    // Even a claim created after the removal cannot be spent: the store checks the deny list
    // inside the same registration transaction (#404).
    const afterRevoke = await servers.createClaim(removed, {
      name: "Depois da revogação",
    });
    await expect(
      servers.register({
        claim: afterRevoke.claim,
        address: "https://after-revoke-2.example.test",
      }),
    ).rejects.toBeInstanceOf(ClaimGoneError);

    // Another person still has their claim and server.
    expect((await servers.list(kept)).map((server) => server.id)).toContain(
      keptServer.server.id,
    );
    expect(
      await servers.heartbeat(keptServer.server.id, keptServer.token),
    ).not.toBeNull();
    expect((await people.find(removed))?.revoked).toBe(true);
    expect((await people.find(kept))?.revoked).toBe(false);
  });
});
