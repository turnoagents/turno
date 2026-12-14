import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { createAgentFolderRoutes } from "../src/agents/folder-routes";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { agentProfiles, agents, users } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * FOLDERS OF AGENTS, AND WHOSE THEY ARE (`#128` item e).
 *
 * The rules under test are the ones a screen depends on and a mistake in would be silent:
 *
 * - A folder is the person's: another person's folder is a 404, and their arrangement is unchanged.
 * - One folder per agent per person: putting an agent that was in one folder into another MOVES it.
 * - The list is replaced as a whole, in the order given, which is what a drag sends.
 * - Deleting a folder leaves the agents in the plain list — nothing about a Bot is touched.
 * - A name repeats only in a different case if the database allows it, and it does not.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID();
const alice = `fold-a-${suite}`;
const bob = `fold-b-${suite}`;
const botA = `fold-bot-a-${suite}`;
const botB = `fold-bot-b-${suite}`;
const people: string[] = [];
const bots: string[] = [];
const folders: string[] = [];

const requireUser =
  (actor: string): MiddlewareHandler<{ Variables: AppVariables }> =>
  async (c, next) => {
    c.set("actor", {
      id: actor,
      email: `${actor}@example.test`,
      role: "user",
    } as never);
    await next();
  };

const app = (actor: string) => {
  const routes = createAgentFolderRoutes({
    database,
    requireUser: requireUser(actor),
  });
  // Mounted under the same prefix the server uses, so paths in the test match production.
  const { Hono } = require("hono") as typeof import("hono");
  const root = new Hono<{ Variables: AppVariables }>();
  root.route("/api/agent-folders", routes);
  return root;
};

beforeAll(async () => {
  await database
    .insert(users)
    .values([
      { id: alice, email: `${alice}@example.test`, name: alice },
      { id: bob, email: `${bob}@example.test`, name: bob },
    ])
    .onConflictDoNothing();
  people.push(alice, bob);
  await database
    .insert(agents)
    .values([
      { id: botA, name: "Financeiro", type: "built_in", configuration: {} },
      { id: botB, name: "Jurídico", type: "built_in", configuration: {} },
    ])
    .onConflictDoNothing();
  /*
   * The route checks an agent against the PROFILES, not the bare `agents` row: a membership for an
   * agent with no profile would draw a blank line in a folder. The rows are made the way the app
   * makes them — an `agents` row and its profile together.
   */
  await database
    .insert(agentProfiles)
    .values([
      {
        agentId: botA,
        ownerUserId: alice,
        title: "Financeiro",
        roleDescription: "Cuida das contas.",
        avatarSeed: botA,
        visibility: "private",
      },
      {
        agentId: botB,
        ownerUserId: alice,
        title: "Jurídico",
        roleDescription: "Cuida dos contratos.",
        avatarSeed: botB,
        visibility: "private",
      },
    ])
    .onConflictDoNothing();
  bots.push(botA, botB);
});

afterAll(async () => {
  if (folders.length > 0)
    await database
      .execute(`delete from agent_folder where id = any($1)` as never)
      .catch(() => undefined);
  await database
    .execute(
      `delete from agent_folder where owner_user_id = any($1::text[])` as never,
    )
    .catch(() => undefined);
  await database.delete(users).where(inArray(users.id, people));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.$client.close();
});

const create = async (actor: string, name: string) => {
  const response = await app(actor).request("/api/agent-folders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const body = (await response.json()) as {
    folder?: { id: string; name: string; position: number; agentIds: string[] };
    error?: string;
  };
  if (body.folder) folders.push(body.folder.id);
  return { status: response.status, body };
};

const setAgents = (actor: string, id: string, agentIds: string[]) =>
  app(actor).request(`/api/agent-folders/${id}/agents`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentIds }),
  });

const listOf = async (actor: string) => {
  const response = await app(actor).request("/api/agent-folders");
  const body = (await response.json()) as {
    folders: Array<{ id: string; name: string; agentIds: string[] }>;
  };
  return body.folders;
};

describe("a folder is the person's own arrangement", () => {
  test("it is created, listed, and starts empty", async () => {
    const { status, body } = await create(alice, "Financeiro");
    expect(status).toBe(201);
    expect(body.folder?.agentIds).toEqual([]);
    const listed = await listOf(alice);
    expect(listed.some((folder) => folder.name === "Financeiro")).toBe(true);
  });

  test("one person never sees another's folders", async () => {
    const before = await listOf(bob);
    expect(before.some((folder) => folder.name === "Financeiro")).toBe(false);
    // And Bob cannot decide anything about Alice's folder: it is "not found", not "forbidden".
    const mine = (await listOf(alice))[0];
    if (!mine) throw new Error("no folder");
    const renamed = await app(bob).request(`/api/agent-folders/${mine.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Roubada" }),
    });
    expect(renamed.status).toBe(404);
    const still = (await listOf(alice)).find((folder) => folder.id === mine.id);
    expect(still?.name).toBe("Financeiro");
  });

  test("the same name twice, in any case, is refused in words", async () => {
    const { status } = await create(alice, "financeiro");
    expect(status).toBe(409);
  });
});

describe("one folder per agent, and the list is replaced whole", () => {
  test("the agents are listed in the order they were sent", async () => {
    const mine = (await listOf(alice))[0];
    if (!mine) throw new Error("no folder");
    const response = await setAgents(alice, mine.id, [botB, botA]);
    expect(response.status).toBe(200);
    const listed = (await listOf(alice)).find(
      (folder) => folder.id === mine.id,
    );
    expect(listed?.agentIds).toEqual([botB, botA]);
  });

  test("moving an agent to another folder moves it, it does not copy it", async () => {
    const second = await create(alice, "Jurídico");
    if (!second.body.folder) throw new Error("no second folder");
    const first = (await listOf(alice)).find(
      (folder) => folder.name === "Financeiro",
    );
    if (!first) throw new Error("no first folder");
    // botB goes to the new folder; it must leave the first one.
    await setAgents(alice, second.body.folder.id, [botB]);
    const listed = await listOf(alice);
    expect(listed.find((f) => f.id === first.id)?.agentIds).not.toContain(botB);
    expect(
      listed.find((f) => f.id === second.body.folder.id)?.agentIds,
    ).toEqual([botB]);
  });

  test("an agent that is not available is refused, and nothing is written", async () => {
    const mine = (await listOf(alice))[0];
    if (!mine) throw new Error("no folder");
    const response = await setAgents(alice, mine.id, [botA, "no-such-bot"]);
    expect(response.status).toBe(400);
    const listed = (await listOf(alice)).find(
      (folder) => folder.id === mine.id,
    );
    expect(listed?.agentIds).not.toContain("no-such-bot");
  });
});

describe("deleting a folder", () => {
  test("it ends the arrangement and leaves the agents alone", async () => {
    const target = (await listOf(alice)).find(
      (folder) => folder.name === "Jurídico",
    );
    if (!target) throw new Error("no target");
    const response = await app(alice).request(
      `/api/agent-folders/${target.id}`,
      { method: "DELETE" },
    );
    expect(response.status).toBe(204);
    const listed = await listOf(alice);
    expect(listed.some((folder) => folder.id === target.id)).toBe(false);
    // The Bot still exists as a Bot; only the filing is gone.
    const [row] = await database
      .select({ id: agents.id })
      .from(agents)
      .where(inArray(agents.id, [botB]));
    expect(row?.id).toBe(botB);
  });

  test("somebody else's folder is not found, and stays", async () => {
    const mine = (await listOf(alice))[0];
    if (!mine) throw new Error("no folder");
    const response = await app(bob).request(`/api/agent-folders/${mine.id}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(404);
    expect((await listOf(alice)).some((folder) => folder.id === mine.id)).toBe(
      true,
    );
  });
});
