import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AgentActor } from "../src/agents/profile-types";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  channels,
  intelligenceChannelMappings,
  projectMembers,
  projects,
  userRoles,
  users,
} from "../src/db/schema/core";
import { createProjectInstructionsStore } from "../src/projects/instructions";
import { createProjectRoutes } from "../src/projects/routes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #409 — a project is private, with an invitation.
 *
 * The list and the detail used to answer every signed-in person, and the instructions of a project
 * reached any run in one of its conversations. Each test here is one of those doors: B cannot see
 * A's project in the list, cannot open it, and does not receive its instructions — until A adds
 * them, and again after A removes them.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const alice = `proj-alice-${suite}`;
const bob = `proj-bob-${suite}`;
const admin = `proj-admin-${suite}`;

const INSTRUCTIONS = `Segredo do projeto da Alice ${suite}.`;

function actor(id: string, role: "user" | "admin" = "user"): AgentActor {
  return { id, role };
}

/** The session stand-in: the person is the header, and the admin is the admin account. */
const actingPerson = (async (
  context: {
    req: { header: (name: string) => string | undefined };
    set: (k: string, v: unknown) => void;
  },
  next: () => Promise<void>,
) => {
  const id = context.req.header("x-test-actor") ?? "";
  context.set("actor", { id, role: id === admin ? "admin" : "user" });
  await next();
}) as unknown as Parameters<typeof createProjectRoutes>[1];

/** A Hono app carrying only the project routes, with the acting person taken from a header. */
function app(): Hono<{ Variables: AppVariables }> {
  const routes = createProjectRoutes(
    {
      database,
      profiles: {
        list: async () => [],
      } as never,
      channels: {} as never,
      personExists: async (userId) => [alice, bob, admin].includes(userId),
    },
    actingPerson,
  );
  const host = new Hono<{ Variables: AppVariables }>();
  host.route("/api/projects", routes);
  return host;
}

const call = (
  host: Hono<{ Variables: AppVariables }>,
  path: string,
  as: string,
  init?: RequestInit,
) =>
  host.request(`http://turno.test/api/projects${path === "/" ? "" : path}`, {
    ...init,
    headers: {
      "x-test-actor": as,
      "content-type": "application/json",
      ...(init?.headers as Record<string, string> | undefined),
    },
  });

let projectId = "";
let host: Hono<{ Variables: AppVariables }>;
const instructions = createProjectInstructionsStore(database);

beforeAll(async () => {
  await database.insert(users).values([
    {
      id: alice,
      email: `${alice}@example.test`,
      name: "Alice",
      emailVerified: false,
      role: "user",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: bob,
      email: `${bob}@example.test`,
      name: "Bob",
      emailVerified: false,
      role: "user",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: admin,
      email: `${admin}@example.test`,
      name: "Admin",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);
  // The role the app reads: `user_roles`, not a column on the person.
  await database.insert(userRoles).values({ userId: admin, role: "admin" });
  host = app();

  // Alice creates the project through the route, so the owner row is written by the code under test.
  const created = await call(host, "/", alice, {
    method: "POST",
    body: JSON.stringify({
      name: "Projeto privado",
      instructions: INSTRUCTIONS,
    }),
  });
  expect(created.status).toBe(201);
  projectId = ((await created.json()) as { project: { id: string } }).project
    .id;

  // A conversation inside the project, mapped to a thread, so the instruction read can be asked.
  const channelId = `channel_${suite}`;
  await database.insert(channels).values({
    id: channelId,
    name: "Conversa do projeto",
    description: "",
    ownerUserId: alice,
    projectId,
  });
  await database
    .insert(intelligenceChannelMappings)
    .values({ threadId: `thread_${suite}`, channelId, userId: alice });
});

afterAll(async () => {
  await database
    .delete(projectMembers)
    .where(eq(projectMembers.projectId, projectId));
  await database
    .delete(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.threadId, `thread_${suite}`));
  await database.delete(channels).where(eq(channels.id, `channel_${suite}`));
  await database.delete(projects).where(eq(projects.id, projectId));
  await database.delete(userRoles).where(eq(userRoles.userId, admin));
  await database.delete(users).where(inArray(users.id, [alice, bob, admin]));
  await database.$client.end({ timeout: 5 });
});

describe("the list and the detail", () => {
  test("the owner sees it; somebody else gets neither the row nor the detail", async () => {
    const mine = (await (await call(host, "/", alice)).json()) as {
      projects: { id: string }[];
    };
    expect(mine.projects.map((p) => p.id)).toContain(projectId);

    const theirs = (await (await call(host, "/", bob)).json()) as {
      projects: { id: string }[];
    };
    expect(theirs.projects.map((p) => p.id)).not.toContain(projectId);

    // The detail is the 404 an unknown id gets, never a 403 that confirms it exists.
    expect((await call(host, `/${projectId}`, bob)).status).toBe(404);
  });

  test("an administrator sees it", async () => {
    const list = (await (await call(host, "/", admin)).json()) as {
      projects: { id: string }[];
    };
    expect(list.projects.map((p) => p.id)).toContain(projectId);
    expect((await call(host, `/${projectId}`, admin)).status).toBe(200);
  });

  test("adding B lets them see it, and removing takes it away again", async () => {
    const added = await call(host, `/${projectId}/members`, alice, {
      method: "POST",
      body: JSON.stringify({ userId: bob }),
    });
    expect(added.status).toBe(201);

    const seen = (await (await call(host, "/", bob)).json()) as {
      projects: { id: string }[];
    };
    expect(seen.projects.map((p) => p.id)).toContain(projectId);
    expect((await call(host, `/${projectId}`, bob)).status).toBe(200);

    expect(
      (
        await call(host, `/${projectId}/members/${bob}`, alice, {
          method: "DELETE",
        })
      ).status,
    ).toBe(204);

    const again = (await (await call(host, "/", bob)).json()) as {
      projects: { id: string }[];
    };
    expect(again.projects.map((p) => p.id)).not.toContain(projectId);
    expect((await call(host, `/${projectId}`, bob)).status).toBe(404);
  });

  test("only the owner or an administrator adds people", async () => {
    const refused = await call(host, `/${projectId}/members`, bob, {
      method: "POST",
      body: JSON.stringify({ userId: bob }),
    });
    // Bob cannot read the project, so this is the same 404 before any permission is discussed.
    expect(refused.status).toBe(404);
  });

  test("the owner is never removed", async () => {
    const response = await call(host, `/${projectId}/members/${alice}`, alice, {
      method: "DELETE",
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("owner_cannot_be_removed");
  });

  test("an invitation cannot make somebody the owner", async () => {
    const response = await call(host, `/${projectId}/members`, alice, {
      method: "POST",
      body: JSON.stringify({ userId: bob, role: "owner" }),
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("invalid_role");
  });

  test("a member has to be somebody of this deployment", async () => {
    const response = await call(host, `/${projectId}/members`, alice, {
      method: "POST",
      body: JSON.stringify({ userId: "stranger-from-nowhere" }),
    });
    expect(response.status).toBe(400);
  });
});

describe("the instructions a run receives", () => {
  const thread = `thread_${suite}`;

  test("the owner and an administrator receive them; a stranger does not", async () => {
    const aliceInstructions = await instructions(actor(alice))(thread);
    expect(aliceInstructions).toContain("<project_instructions>");
    expect(aliceInstructions).toContain(INSTRUCTIONS);
    const adminInstructions = await instructions(actor(admin, "admin"))(thread);
    expect(adminInstructions).toContain("<project_instructions>");
    expect(adminInstructions).toContain(INSTRUCTIONS);
    // The door the audit was about: a run in the project's conversation, read by somebody outside.
    expect(await instructions(actor(bob))(thread)).toBeNull();
  });

  test("after being added B receives them, and after being removed B does not", async () => {
    await call(host, `/${projectId}/members`, alice, {
      method: "POST",
      body: JSON.stringify({ userId: bob }),
    });
    const bobInstructions = await instructions(actor(bob))(thread);
    expect(bobInstructions).toContain("<project_instructions>");
    expect(bobInstructions).toContain(INSTRUCTIONS);

    await call(host, `/${projectId}/members/${bob}`, alice, {
      method: "DELETE",
    });
    expect(await instructions(actor(bob))(thread)).toBeNull();
  });

  test("a thread outside a project gets nothing, for anybody", async () => {
    expect(
      await instructions(actor(alice))("thread_that_is_nowhere"),
    ).toBeNull();
  });
});
