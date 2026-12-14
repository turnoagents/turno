/**
 * #448: the people store is the writer the admin screen reaches the role table through.
 *
 * The gate has to be here, not on the screen: `setRole` is called by the people routes and by
 * anything a future feature adds, and refusing at one caller would leave the other free. These run
 * against a real database because the point is what is (and is not) written.
 */
import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { RoleRefusedError } from "../src/auth/roles";
import { createDatabase } from "../src/db/client";
import { userRoles, users, verifications } from "../src/db/schema";
import { createPeopleStore } from "../src/people/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
afterAll(async () => {
  await database.$client.close();
});

async function person(email: string): Promise<string> {
  const id = `person-${randomUUID()}`;
  await database.insert(users).values({ id, email, name: "Person" });
  return id;
}

async function rolesOf(userId: string) {
  return (
    await database
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(eq(userRoles.userId, userId))
  ).map((row) => row.role);
}

test("identity-only refuses a role for somebody the configuration does not name", async () => {
  const store = createPeopleStore(
    database,
    ["admin@example.test"],
    undefined,
    true,
  );
  const id = await person(`guest-${randomUUID()}@example.test`);

  await expect(store.setRole(id, "user")).rejects.toBeInstanceOf(
    RoleRefusedError,
  );
  // Nothing was written: a refused role leaves the person exactly as they were, with no role at all.
  expect(await rolesOf(id)).toEqual([]);
});

test("identity-only still writes the configured administrator's role", async () => {
  const email = `admin-${randomUUID()}@example.test`;
  const store = createPeopleStore(database, [email], undefined, true);
  const id = await person(email);

  await store.setRole(id, "admin");
  expect(await rolesOf(id)).toEqual(["admin"]);
});

test("with the flag off, the store writes any role, as before", async () => {
  const store = createPeopleStore(database, ["admin@example.test"]);
  const id = await person(`ordinary-${randomUUID()}@example.test`);

  await store.setRole(id, "user");
  expect(await rolesOf(id)).toEqual(["user"]);
});

/**
 * An existing deployment that turns the flag on keeps the roles it already wrote.
 *
 * That is the whole reason this is a writer-side gate and not a migration: the rows stay, only new
 * grants stop. A test here so nobody "fixes" the flag by deleting them.
 */
test("a role written before the flag stays, and only new grants stop", async () => {
  const email = `existing-${randomUUID()}@example.test`;
  const id = await person(email);
  const before = createPeopleStore(database, []);
  await before.setRole(id, "admin");

  const after = createPeopleStore(
    database,
    ["admin@example.test"],
    undefined,
    true,
  );
  await expect(after.setRole(id, "user")).rejects.toBeInstanceOf(
    RoleRefusedError,
  );
  expect(await rolesOf(id)).toEqual(["admin"]);
});

/**
 * #448, review point 2: removing somebody ends the app's tokens in the same transaction.
 *
 * This was a defect on the base: `revoke` deleted the sessions, which ended the cookie and left the
 * app's `oba_` tokens alive — the bearer kept reading the workspace and the refresh minted new ones.
 * The removal has to be one commit, including the rows the authorization server keeps in
 * `verifications` under the `openbot-oauth` identifier.
 */
test("revoking somebody deletes their app tokens, and only theirs", async () => {
  const store = createPeopleStore(database, []);
  const removedEmail = `removed-${randomUUID()}@example.test`;
  const keptEmail = `kept-${randomUUID()}@example.test`;
  const removedId = await person(removedEmail);
  const keptId = await person(keptEmail);

  const token = async (userId: string, id: string) =>
    database.insert(verifications).values({
      id,
      identifier: "openbot-oauth",
      value: JSON.stringify({ kind: "access", userId, clientId: "app" }),
      expiresAt: new Date(Date.now() + 60_000),
    });
  const removedAccess = `oauth:access:${randomUUID()}`;
  const removedRefresh = `oauth:refresh:${randomUUID()}`;
  const keptAccess = `oauth:access:${randomUUID()}`;
  await token(removedId, removedAccess);
  await token(removedId, removedRefresh);
  await token(keptId, keptAccess);
  // A row of another identifier is Better Auth's and must not be touched by this.
  const other = `verify:${randomUUID()}`;
  await database.insert(verifications).values({
    id: other,
    identifier: "email-verification",
    value: JSON.stringify({ userId: removedId }),
    expiresAt: new Date(Date.now() + 60_000),
  });

  await store.revoke(removedId, "admin-1");

  const left = (
    await database
      .select({ id: verifications.id })
      .from(verifications)
      .where(
        sql`${verifications.id} in (${removedAccess}, ${removedRefresh}, ${keptAccess}, ${other})`,
      )
  ).map((row) => row.id);
  expect(left.sort()).toEqual([keptAccess, other].sort());
  // The deny-list row is there, which is what stops the next sign-in.
  expect(await store.isRevoked(removedEmail)).toBe(true);
});

test("restoring somebody does not bring their old tokens back", async () => {
  const store = createPeopleStore(database, []);
  const email = `restored-${randomUUID()}@example.test`;
  const id = await person(email);
  const access = `oauth:access:${randomUUID()}`;
  await database.insert(verifications).values({
    id: access,
    identifier: "openbot-oauth",
    value: JSON.stringify({ kind: "access", userId: id, clientId: "app" }),
    expiresAt: new Date(Date.now() + 60_000),
  });

  await store.revoke(id, "admin-1");
  await store.restore(id);

  expect(await store.isRevoked(email)).toBe(false);
  // A token minted before the removal was destroyed by it; coming back means signing in again.
  expect(
    await database
      .select({ id: verifications.id })
      .from(verifications)
      .where(eq(verifications.id, access)),
  ).toHaveLength(0);
});
