import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { modelAccounts, users } from "../src/db/schema";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import { createModelAccountStore } from "../src/model-accounts/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * A RENAME SURVIVES THE REQUEST IT WAS MADE IN (#129).
 *
 * THE SPLIT THIS FILE GUARDS. The CEO saw "renaming lets you type but doesn't save", and the cause
 * was on the screen (`accountName` drew the e-mail over the saved label), not here — but nothing
 * proved that at the time: `model-accounts-rename.test.ts` runs the route against a FAKE store, so it
 * passes whether or not the real store writes the row. This file is the other half, against Postgres
 * and the real store: the PATCH must leave the new label in the row, and a read that follows (the
 * reload) must answer with it. If this ever fails, the defect is genuinely the server's; while it
 * passes, a report of "it didn't save" points at the screen.
 *
 * The account is a SUBSCRIPTION with an `accountIdentifier`, because that is the shape the reported
 * bug had: a Claude plan whose name was hidden under its e-mail.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createModelAccountStore(database);
const prefix = `rename-${randomUUID()}`;
const me = `${prefix}-me`;
const created: string[] = [];

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  c,
  next,
) => {
  c.set("actor", {
    id: me,
    email: `${me}@example.test`,
    role: "user",
  } as never);
  await next();
};

/** The pool answers one entry, as a real provider would for a stored account. */
const pool = {
  invoke: async () => ({
    accounts: [
      {
        id: "entry-1",
        priority: 0,
        status: "ok",
        pausedUntil: null,
        lastErrorCode: null,
      },
    ],
    strategy: "fill_first",
    createdId: null,
  }),
} as never;

const app = createModelAccountsRoutes({
  pool,
  // The pool here is the fake above; the read must use it, not a real home (#415).
  readPool: async (scope, provider) =>
    (await pool.invoke(scope, provider, "list", {})) as never,
  store,
  requireUser,
  company: false,
  personalEnabled: () => true,
});

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: me, email: `${me}@example.test`, name: me });
});

afterAll(async () => {
  if (created.length > 0)
    await database
      .delete(modelAccounts)
      .where(inArray(modelAccounts.id, created));
  await database.delete(users).where(inArray(users.id, [me]));
  await database.$client.close();
});

async function account(label: string) {
  /*
   * One pool entry per row: `model_accounts_pool_person_idx` is unique on (owner, pool entry), so
   * two accounts of one person may not point at the same entry. Each test gets its own.
   */
  const entry = `entry-${randomUUID().slice(0, 8)}`;
  const [row] = await database
    .insert(modelAccounts)
    .values({
      ownerType: "person",
      ownerUserId: me,
      provider: "claude-code",
      label,
      poolEntryId: entry,
      priority: 0,
      status: "ok",
      kind: "subscription",
      accountIdentifier: "ana@exemplo.test",
    })
    .returning();
  if (!row) throw new Error("insert failed");
  created.push(row.id);
  return row;
}

const rename = (id: string, label: string) =>
  app.request(`/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label }),
  });

describe("a rename is written, and read back", () => {
  test("the row holds the new name after the request", async () => {
    const row = await account("Conta 1");
    const response = await rename(row.id, "Trabalho");
    expect(response.status).toBe(200);
    // The answer the screen receives, which is what it re-renders from.
    const body = (await response.json()) as { account: { label: string } };
    expect(body.account.label).toBe("Trabalho");
    // And the row itself: this is the half the fake store could not prove.
    const stored = await store.get({ kind: "person", userId: me }, row.id);
    expect(stored?.label).toBe("Trabalho");
    // Nothing else moved.
    expect(stored?.kind).toBe("subscription");
    expect(stored?.accountIdentifier).toBe("ana@exemplo.test");
    // The pool entry never moves on a rename.
    expect(stored?.poolEntryId).toBe(row.poolEntryId);
  });

  test("a reload reads the saved name, not a default", async () => {
    /*
     * The reload is `GET /`, which is what the screen calls after the mutation — the same read the
     * person triggers by coming back to the page. This is the assertion the CEO's report was about.
     */
    const row = await account("Conta 1");
    expect((await rename(row.id, "Pessoal")).status).toBe(200);
    const listed = await app.request("/");
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      accounts: Array<{ id: string; label: string }>;
    };
    const found = body.accounts.find((item) => item.id === row.id);
    expect(found?.label).toBe("Pessoal");
  });

  test("renaming the same account twice keeps the last name", async () => {
    const row = await account("Conta 1");
    await rename(row.id, "Primeiro");
    await rename(row.id, "Segundo");
    const stored = await store.get({ kind: "person", userId: me }, row.id);
    expect(stored?.label).toBe("Segundo");
  });

  test("a refused name writes nothing at all", async () => {
    const row = await account("Conta 1");
    const refused = await rename(row.id, "   ");
    expect(refused.status).toBe(400);
    const stored = await store.get({ kind: "person", userId: me }, row.id);
    expect(stored?.label).toBe("Conta 1");
  });
});
