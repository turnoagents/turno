import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { organizationUserStore } from "../src/auth/organization-store";
import {
  createSharedComputerGate,
  guardComputerGateway,
} from "../src/computer/shared-provider-guard";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import type { PeopleInvitations } from "../src/people/invitations";
import { createPeopleProvisioningRoutes } from "../src/people/provisioning-routes";
import type { PeopleStore } from "../src/people/store";
import { testDatabaseUrlFrom } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const dbTest = configured ? describe : describe.skip;

dbTest("S-01 r3: the gate reads the database, not a path list", () => {
  const database = createDatabase(testDatabaseUrlFrom(process.env), {
    max: 4,
  });
  const created: string[] = [];

  async function countOf(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const [row] = await database
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(inArray(users.id, [...ids]));
    return Number(row?.count ?? 0);
  }

  afterAll(async () => {
    if (created.length > 0)
      await database.delete(users).where(inArray(users.id, created));
    await database.$client.close();
  });

  test("organizationAuth materialises 2 users and the gate closes within 2 s", async () => {
    const first = randomUUID();
    const second = randomUUID();
    created.push(first, second);
    const gate = createSharedComputerGate({
      shared: () => true,
      countActive: () => countOf([first, second]),
    });
    await gate.refresh();
    expect(await gate.isBlocked()).toBe(false);

    const materialize = organizationUserStore(database, false, []);
    await materialize({
      id: first,
      email: `${first}@example.com`,
      name: "Org One",
      role: "user",
    });
    await materialize({
      id: second,
      email: `${second}@example.com`,
      name: "Org Two",
      role: "user",
    });

    // The 2 s cache is allowed to hold the old answer; the next count must close it.
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(await gate.isBlocked()).toBe(true);
    const gateway = guardComputerGateway(
      { runCommand: async () => ({ ok: true }) },
      { blocked: () => gate.isBlocked() },
    );
    await expect(gateway.runCommand()).rejects.toBeInstanceOf(Error);
  }, 30_000);

  test("an SSO invitation that inserts users directly closes the gate without a hook", async () => {
    const first = randomUUID();
    const second = randomUUID();
    created.push(first, second);
    const pending = [first, second];
    const gate = createSharedComputerGate({
      shared: () => true,
      countActive: () => countOf([first, second]),
    });
    await gate.refresh();
    expect(await gate.isBlocked()).toBe(false);

    const invitations = {
      async invite(_actor: unknown, input: { email?: unknown }) {
        // Two requests pass the count before either insert, as the concurrent route does.
        await new Promise((resolve) => setTimeout(resolve, 120));
        const id = pending.shift();
        if (!id) throw new Error("unexpected extra invitation");
        const email = String(input.email);
        await database.insert(users).values({
          id,
          email,
          name: email.split("@")[0],
        });
        return {
          id: `inv-${email}`,
          email,
          role: "user" as const,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          acceptUrl: "http://example.test/accept",
          emailSent: false,
          emailTransport: "log" as const,
        };
      },
    } as unknown as PeopleInvitations;
    const store = {
      countActive: () => countOf([first, second]),
      list: async () => ({ people: [], nextCursor: null }),
      find: async (id: string) => ({
        id,
        email: `${id}@example.com`,
        name: "Invited",
        image: null,
        role: "user" as const,
        providers: ["credential"],
        revoked: false,
        configuredAdmin: false,
        lastSignedInAt: null,
      }),
    } as unknown as PeopleStore;

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/admin/people",
      createPeopleProvisioningRoutes(
        {
          invitations,
          store,
          passwordAuth: false,
          computerProviderIsolation: "shared",
          // Deliberately no onPersonActivated: the gate must not depend on a hook.
        },
        async (context, next) => {
          context.set("actor", {
            id: "admin",
            email: "admin@example.com",
            name: "Admin",
            role: "admin",
          });
          await next();
        },
      ),
    );
    const responses = await Promise.all(
      ["sso-invite-a", "sso-invite-b"].map((local) =>
        app.request("/api/admin/people/invitations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: `${local}-${first}@example.com`,
            role: "user",
          }),
        }),
      ),
    );
    expect(responses.every((response) => response.status === 201)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(await gate.isBlocked()).toBe(true);
  }, 30_000);

  test("a second person inserted directly into the database closes the gate within 2 s", async () => {
    const first = randomUUID();
    const second = randomUUID();
    created.push(first, second);
    await database.insert(users).values({
      id: first,
      email: `${first}@example.com`,
    });
    const gate = createSharedComputerGate({
      shared: () => true,
      countActive: () => countOf([first, second]),
    });
    await gate.refresh();
    expect(await gate.isBlocked()).toBe(false);

    await database.insert(users).values({
      id: second,
      email: `${second}@example.com`,
    });
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(await gate.isBlocked()).toBe(true);
  }, 30_000);
});
