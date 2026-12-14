import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { peopleInvitations, revokedAccess, users } from "../src/db/schema";
import {
  createSoloBlockers,
  type SoloBlockers,
  type WorkspaceMode,
  type WorkspaceModeStore,
} from "../src/workspace-mode";
import { createWorkspaceModeRoutes } from "../src/workspace-mode-routes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * A switch to Solo waits until the administrator is the only active person and no invitation can
 * still be accepted. The route is checked with fixed counts; the counts themselves are checked against
 * the real tables, by difference, because the test database is shared with other suites.
 */

function app(
  mode: { value: WorkspaceMode },
  blockers: SoloBlockers | undefined,
) {
  const store: WorkspaceModeStore = {
    get: async () => mode.value,
    set: async (next) => {
      mode.value = next;
    },
  };
  const auth: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: "admin-1",
      email: "admin@example.test",
      role: "admin",
    });
    await next();
  };
  return new Hono().route(
    "/api/admin/workspace-mode",
    createWorkspaceModeRoutes(store, "team", auth, undefined, blockers),
  );
}

const fixed = (people: number, invitations: number): SoloBlockers => ({
  activePeople: async () => people,
  openInvitations: async () => invitations,
});

const put = (application: Hono, mode: string) =>
  application.request("/api/admin/workspace-mode", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });

describe("switching to Solo over HTTP", () => {
  test("only the administrator: the switch is accepted", async () => {
    const mode = { value: "company" as WorkspaceMode };
    const response = await put(app(mode, fixed(1, 0)), "solo");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ mode: "solo" });
    expect(mode.value).toBe("solo");
  });

  test("another active person blocks the switch with 409, the administrator counted too", async () => {
    const mode = { value: "company" as WorkspaceMode };
    const response = await put(app(mode, fixed(2, 0)), "solo");
    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      error: "solo_has_people",
      count: 2,
      people: 2,
      invitations: 0,
      message:
        "Remova as outras pessoas e os convites antes de mudar para Solo.",
    });
    expect(mode.value).toBe("company");
  });

  test("an open invitation blocks the switch with 409 even when only the administrator is active", async () => {
    const mode = { value: "company" as WorkspaceMode };
    const response = await put(app(mode, fixed(1, 1)), "solo");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: "solo_has_people",
      count: 1,
      people: 1,
      invitations: 1,
    });
    expect(mode.value).toBe("company");
  });

  test("leaving Solo for company is never blocked by who is there", async () => {
    const mode = { value: "solo" as WorkspaceMode };
    const response = await put(app(mode, fixed(5, 5)), "company");
    expect(response.status).toBe(200);
    expect(mode.value).toBe("company");
  });

  test("without a blockers dependency the switch is not checked, as before", async () => {
    const mode = { value: "company" as WorkspaceMode };
    expect((await put(app(mode, undefined), "solo")).status).toBe(200);
  });
});

describe("the counts against the real tables", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const blockers = createSoloBlockers(database);
  const people: string[] = [];
  const invitationIds: string[] = [];
  const revokedEmails: string[] = [];

  afterEach(async () => {
    for (const email of revokedEmails.splice(0))
      await database
        .delete(revokedAccess)
        .where(eq(revokedAccess.email, email));
    for (const id of invitationIds.splice(0))
      await database
        .delete(peopleInvitations)
        .where(eq(peopleInvitations.id, id));
    for (const id of people.splice(0))
      await database.delete(users).where(eq(users.id, id));
  });

  afterAll(async () => {
    await database.$client.close();
  });

  async function person(revoked = false) {
    const id = `ws-blockers-${randomUUID()}`;
    const email = `${id}@example.test`;
    await database.insert(users).values({ id, email, name: "Blockers" });
    people.push(id);
    if (revoked) {
      await database.insert(revokedAccess).values({ email, revokedBy: "test" });
      revokedEmails.push(email);
    }
    return email;
  }

  async function invitation(options: {
    expiresInDays: number;
    accepted?: boolean;
  }) {
    const id = `ws-blockers-invite-${randomUUID()}`;
    await database.insert(peopleInvitations).values({
      id,
      email: `${id}@example.test`,
      role: "user",
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + options.expiresInDays * 86_400_000),
      acceptedAt: options.accepted ? new Date() : null,
    });
    invitationIds.push(id);
  }

  test("an active person is counted; a revoked one is not", async () => {
    const before = await blockers.activePeople();
    await person();
    expect(await blockers.activePeople()).toBe(before + 1);
    await person(true);
    expect(await blockers.activePeople()).toBe(before + 1);
  });

  test("an open invitation is counted; an expired or accepted one is not", async () => {
    const before = await blockers.openInvitations();
    await invitation({ expiresInDays: 7 });
    expect(await blockers.openInvitations()).toBe(before + 1);
    await invitation({ expiresInDays: -1 });
    await invitation({ expiresInDays: 7, accepted: true });
    expect(await blockers.openInvitations()).toBe(before + 1);
  });
});
