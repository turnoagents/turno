import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  projectMembers,
  projects,
  revokedAccess,
  users,
} from "../src/db/schema/core";
import { createProjectRoutes } from "../src/projects/routes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #409b — the list of people a project's owner may invite.
 *
 * The members screen used `/api/admin/people`, which is administrator-only, so an owner who is not
 * an administrator could not add anybody. This route answers the same question narrowed to what an
 * invitation needs: active people of this deployment who are not already in the project.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const alice = `cand-alice-${suite}`; // owner, NOT an admin
const bob = `cand-bob-${suite}`; // member
const carol = `cand-carol-${suite}`; // outside
const dave = `cand-dave-${suite}`; // revoked
const admin = `cand-admin-${suite}`;

const actingPerson = (async (
  context: {
    req: { header: (name: string) => string | undefined };
    set: (key: string, value: unknown) => void;
  },
  next: () => Promise<void>,
) => {
  const id = context.req.header("x-test-actor") ?? "";
  context.set("actor", { id, role: id === admin ? "admin" : "user" });
  await next();
}) as unknown as Parameters<typeof createProjectRoutes>[1];

function app(): Hono<{ Variables: AppVariables }> {
  const host = new Hono<{ Variables: AppVariables }>();
  host.route(
    "/api/projects",
    createProjectRoutes(
      {
        database,
        profiles: { list: async () => [] } as never,
        channels: {} as never,
      },
      actingPerson,
    ),
  );
  return host;
}

const call = (
  host: Hono<{ Variables: AppVariables }>,
  path: string,
  as: string,
) =>
  host.request(`http://turno.test/api/projects${path}`, {
    headers: { "x-test-actor": as },
  });

type Candidate = {
  id: string;
  name: string;
  email: string;
  image: string | null;
};

async function candidates(
  host: Hono<{ Variables: AppVariables }>,
  projectId: string,
  as: string,
  search?: string,
): Promise<{ status: number; candidates: Candidate[] }> {
  const query =
    search === undefined ? "" : `?search=${encodeURIComponent(search)}`;
  const response = await call(
    host,
    `/${projectId}/member-candidates${query}`,
    as,
  );
  if (response.status !== 200)
    return { status: response.status, candidates: [] };
  return {
    status: response.status,
    candidates: ((await response.json()) as { candidates: Candidate[] })
      .candidates,
  };
}

let projectId = "";
let host: Hono<{ Variables: AppVariables }>;

beforeAll(async () => {
  await database.insert(users).values([
    {
      id: alice,
      email: `alice-${suite}@example.test`,
      name: "Alice",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: bob,
      email: `bob-${suite}@example.test`,
      name: "Bob",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: carol,
      email: `carol-${suite}@example.test`,
      name: "Carol",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: dave,
      email: `dave-${suite}@example.test`,
      name: "Dave",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: admin,
      email: `admin-${suite}@example.test`,
      name: "Admin",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);
  // Dave has been removed from the deployment; his row stays, and so does his history.
  await database.insert(revokedAccess).values({
    email: `dave-${suite}@example.test`,
    revokedBy: admin,
  });
  host = app();
  const created = await host.request("http://turno.test/api/projects", {
    method: "POST",
    headers: { "x-test-actor": alice, "content-type": "application/json" },
    body: JSON.stringify({ name: "Projeto" }),
  });
  expect(created.status).toBe(201);
  projectId = ((await created.json()) as { project: { id: string } }).project
    .id;
});

afterAll(async () => {
  await database
    .delete(projectMembers)
    .where(eq(projectMembers.projectId, projectId));
  await database.delete(projects).where(eq(projects.id, projectId));
  await database
    .delete(revokedAccess)
    .where(eq(revokedAccess.email, `dave-${suite}@example.test`));
  await database
    .delete(users)
    .where(inArray(users.id, [alice, bob, carol, dave, admin]));
  await database.$client.end({ timeout: 5 });
});

describe("who may ask", () => {
  test("an owner who is NOT an administrator lists", async () => {
    const answer = await candidates(host, projectId, alice);
    expect(answer.status).toBe(200);
    const ids = answer.candidates.map((person) => person.id);
    expect(ids).toContain(bob);
    expect(ids).toContain(carol);
    // The owner is already a member, so not a candidate.
    expect(ids).not.toContain(alice);
  });

  test("an administrator lists too", async () => {
    expect((await candidates(host, projectId, admin)).status).toBe(200);
  });

  test("a plain member gets 404, like everywhere else in the project", async () => {
    await database
      .insert(projectMembers)
      .values({ projectId, userId: bob, role: "member" });
    expect((await candidates(host, projectId, bob)).status).toBe(404);
    await database.delete(projectMembers).where(eq(projectMembers.userId, bob));
  });

  test("somebody outside gets 404, never a 403", async () => {
    expect((await candidates(host, projectId, carol)).status).toBe(404);
  });
});

describe("who comes back", () => {
  test("a member is not a candidate", async () => {
    await database
      .insert(projectMembers)
      .values({ projectId, userId: carol, role: "member" });
    const ids = (await candidates(host, projectId, alice)).candidates.map(
      (p) => p.id,
    );
    expect(ids).not.toContain(carol);
    await database
      .delete(projectMembers)
      .where(eq(projectMembers.userId, carol));
  });

  test("a revoked person is not a candidate", async () => {
    const ids = (await candidates(host, projectId, alice)).candidates.map(
      (p) => p.id,
    );
    expect(ids).not.toContain(dave);
  });

  test("search matches name and e-mail, ignoring case", async () => {
    const byName = await candidates(host, projectId, alice, "caroL");
    expect(byName.candidates.map((p) => p.id)).toEqual([carol]);

    const byEmail = await candidates(host, projectId, alice, `BOB-${suite}@`);
    expect(byEmail.candidates.map((p) => p.id)).toEqual([bob]);

    const nothing = await candidates(host, projectId, alice, "zzz-nobody");
    expect(nothing.candidates).toEqual([]);
  });

  test("no search returns people in name order, and only those four fields", async () => {
    const answer = await candidates(host, projectId, alice);
    const names = answer.candidates.map((person) => person.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    for (const person of answer.candidates)
      expect(Object.keys(person).sort()).toEqual([
        "email",
        "id",
        "image",
        "name",
      ]);
  });

  test("at most 20, even with more people than that", async () => {
    const crowd = Array.from(
      { length: 24 },
      (_, index) => `cand-crowd-${index}-${suite}`,
    );
    await database.insert(users).values(
      crowd.map((id) => ({
        id,
        email: `${id}@example.test`,
        name: `Crowd ${id}`,
        emailVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    );
    try {
      expect(
        (await candidates(host, projectId, alice)).candidates,
      ).toHaveLength(20);
    } finally {
      await database.delete(users).where(inArray(users.id, crowd));
    }
  });
});
