import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor, AgentProfile } from "../src/agents/profile-types";
import type { AppVariables } from "../src/auth/guards";
import {
  ChannelMoveForbiddenError,
  createChannelStore,
} from "../src/channels/routes";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelMemberships,
  channels,
  projectAgents,
  projectMembers,
  projects,
  users,
} from "../src/db/schema";
import { createProjectInstructionsStore } from "../src/projects/instructions";
import { createProjectRoutes } from "../src/projects/routes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `projects-${randomUUID()}`;
const createdUsers: string[] = [];
const createdChannels: string[] = [];
const createdAgents: string[] = [];

afterEach(async () => {
  for (const channelId of createdChannels.splice(0))
    await database.delete(channels).where(eq(channels.id, channelId));
  await database.delete(projects).where(eq(projects.name, `${prefix}-name`));
  await database.delete(projects).where(eq(projects.name, `${prefix}-renamed`));
  for (const agentId of createdAgents.splice(0))
    await database.delete(agents).where(eq(agents.id, agentId));
  for (const userId of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, userId));
});

afterAll(async () => {
  await database.$client.close();
});

async function person(role: "admin" | "user" = "user") {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Project Person" });
  createdUsers.push(id);
  return { id, role } satisfies AgentActor;
}

function profile(
  id: string,
  visibility: "public" | "private",
  ownerUserId: string | null,
): AgentProfile {
  return {
    id,
    name: id,
    title: "Tester",
    roleDescription: "Tests projects.",
    avatarSeed: id,
    visibility,
    ownerUserId,
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
  };
}

/** A Bot row, because a conversation's roster has a real foreign key into `agents`. */
async function createBot(
  visibility: "public" | "private",
  ownerUserId: string | null,
): Promise<AgentProfile> {
  const id = `${prefix}-bot-${randomUUID()}`;
  await database
    .insert(agents)
    .values({ id, name: id, type: "built_in", configuration: {} });
  await database.insert(agentProfiles).values({
    agentId: id,
    ownerUserId,
    title: "Tester",
    roleDescription: "Tests projects.",
    avatarSeed: id,
    visibility,
  });
  createdAgents.push(id);
  return profile(id, visibility, ownerUserId);
}

/** Only the visibility rule matters here; everything else the real store does is not under test. */
function profilesFor(all: AgentProfile[]): AgentProfileStore {
  const visibleTo = (actor: AgentActor) =>
    all.filter(
      (entry) =>
        entry.visibility === "public" || entry.ownerUserId === actor.id,
    );
  const find = (actor: AgentActor, id: string) =>
    visibleTo(actor).find((entry) => entry.id === id) ?? null;
  return {
    list: async (actor) => visibleTo(actor),
    get: async (actor, id) => find(actor, id),
    getWithin: async (_transaction, actor, id) => find(actor, id),
  } as unknown as AgentProfileStore;
}

const threadIdentity = {
  mint: () => `thread_${randomUUID()}`,
} as Parameters<typeof createChannelStore>[2];

function harness(allProfiles: AgentProfile[], owner: AgentActor) {
  const profiles = profilesFor(allProfiles);
  const channels = createChannelStore(database, profiles, threadIdentity);
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    const header = context.req.header("x-actor-object");
    context.set("actor", header ? (JSON.parse(header) as AgentActor) : owner);
    await next();
  });
  app.route(
    "/api/projects",
    createProjectRoutes(
      { database, profiles, channels },
      async (_context, next) => next(),
    ),
  );
  return { app, channels, profiles };
}

function as(actor: AgentActor) {
  return { "x-actor-object": JSON.stringify(actor) };
}

async function call(
  app: Hono<{ Variables: AppVariables }>,
  method: string,
  path: string,
  actor: AgentActor,
  body?: unknown,
) {
  const response = await app.request(path, {
    method,
    headers: {
      ...as(actor),
      "content-type": "application/json",
    } as Record<string, string>,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
  };
}

describe("projects on the server", () => {
  test("creates, lists, reads, renames and deletes a project", async () => {
    const owner = await person();
    const agent = await createBot("public", null);
    const { app } = harness([agent], owner);

    const created = await call(app, "POST", "/api/projects", owner, {
      name: `${prefix}-name`,
      icon: "rocket",
      description: "Launch the site.",
      instructions: "Answer in Portuguese.",
    });
    expect(created.status).toBe(201);
    const project = created.body?.project as { id: string };
    expect(project.id.startsWith("project_")).toBe(true);

    const list = await call(app, "GET", "/api/projects", owner);
    expect(list.status).toBe(200);
    expect(
      (list.body?.projects as { id: string }[] | undefined)?.some(
        (entry) => entry.id === project.id,
      ),
    ).toBe(true);

    const detail = await call(app, "GET", `/api/projects/${project.id}`, owner);
    expect(detail.status).toBe(200);
    expect(
      (detail.body?.project as { instructions: string } | undefined)
        ?.instructions,
    ).toBe("Answer in Portuguese.");

    const renamed = await call(
      app,
      "PATCH",
      `/api/projects/${project.id}`,
      owner,
      { name: `${prefix}-renamed` },
    );
    expect(renamed.status).toBe(200);
    expect((renamed.body?.project as { name: string } | undefined)?.name).toBe(
      `${prefix}-renamed`,
    );

    const removed = await call(
      app,
      "DELETE",
      `/api/projects/${project.id}`,
      owner,
    );
    expect(removed.status).toBe(204);
    expect(
      (await call(app, "GET", `/api/projects/${project.id}`, owner)).status,
    ).toBe(404);
  });

  test("validates the fields and refuses an empty patch", async () => {
    const owner = await person();
    const { app } = harness([], owner);

    expect(
      (await call(app, "POST", "/api/projects", owner, { name: "  " })).status,
    ).toBe(400);
    expect(
      (
        await call(app, "POST", "/api/projects", owner, {
          name: `${prefix}-name`,
          icon: "not-an-icon",
        })
      ).status,
    ).toBe(400);
    const created = await call(app, "POST", "/api/projects", owner, {
      name: `${prefix}-name`,
    });
    const id = (created.body as { project: { id: string } }).project.id;
    expect(
      (await call(app, "PATCH", `/api/projects/${id}`, owner, {})).status,
    ).toBe(400);
  });

  test("only the owner or an admin manages it", async () => {
    const owner = await person();
    const other = await person();
    const admin = await person("admin");
    const { app } = harness([], owner);

    const created = await call(app, "POST", "/api/projects", owner, {
      name: `${prefix}-name`,
    });
    const id = (created.body as { project: { id: string } }).project.id;

    /*
     * #409 made a project private, so a stranger no longer reaches the permission check: the
     * project does not exist for them, and the answer is the 404 an unknown id gets. A person who
     * CAN read it (a member) but does not own it is the case that still gets 403 below.
     */
    expect(
      (await call(app, "PATCH", `/api/projects/${id}`, other, { name: "x" }))
        .status,
    ).toBe(404);
    expect(
      (
        await call(app, "POST", `/api/projects/${id}/agents`, other, {
          agentId: "any",
        })
      ).status,
    ).toBe(404);
    await database
      .insert(projectMembers)
      .values({ projectId: id, userId: other.id, role: "member" });
    expect(
      (await call(app, "PATCH", `/api/projects/${id}`, other, { name: "x" }))
        .status,
    ).toBe(403);
    // An administrator can manage a project they do not own, because the installation owns it.
    expect(
      (
        await call(app, "PATCH", `/api/projects/${id}`, admin, {
          description: "Admin edit.",
        })
      ).status,
    ).toBe(200);
  });

  test("the roster is advisory, visible-only, and adds the Bots a conversation already uses", async () => {
    const owner = await person();
    const publicBot = await createBot("public", null);
    const privateBot = await createBot("private", owner.id);
    const { app, channels: channelStore } = harness(
      [publicBot, privateBot],
      owner,
    );

    const created = await call(app, "POST", "/api/projects", owner, {
      name: `${prefix}-name`,
    });
    const id = (created.body as { project: { id: string } }).project.id;

    const added = await call(app, "POST", `/api/projects/${id}/agents`, owner, {
      agentId: publicBot.id,
    });
    expect(added.status).toBe(200);
    expect(
      (added.body?.agents as { id: string }[] | undefined)?.map(
        (entry) => entry.id,
      ) ?? [],
    ).toEqual([publicBot.id]);

    const channel = await channelStore.create(
      owner,
      [publicBot.id],
      undefined,
      id,
    );
    createdChannels.push(channel.id);
    const grouped = await call(
      app,
      "GET",
      `/api/projects/${id}/channels`,
      owner,
    );
    expect(grouped.status).toBe(200);
    expect(
      (
        grouped.body?.channels as
          | { id: string; projectId: string }[]
          | undefined
      )?.[0],
    ).toMatchObject({ id: channel.id, projectId: id });

    const detail = await call(app, "GET", `/api/projects/${id}`, owner);
    expect(
      (detail.body?.project as { agentCount: number } | undefined)?.agentCount,
    ).toBe(1);
    expect(
      (detail.body?.project as { channelCount: number } | undefined)
        ?.channelCount,
    ).toBe(1);

    // A Bot this person cannot see is not revealed by adding it, and does not enter the roster.
    const invisible = await call(
      app,
      "POST",
      `/api/projects/${id}/agents`,
      owner,
      { agentId: `${prefix}-missing` },
    );
    expect(invisible.status).toBe(404);
  });

  test("deleting a project only ungroups its conversations", async () => {
    const owner = await person();
    const bot = await createBot("public", null);
    const { app, channels: channelStore } = harness([bot], owner);
    const created = await call(app, "POST", "/api/projects", owner, {
      name: `${prefix}-name`,
      instructions: "Keep it short.",
    });
    const id = (created.body as { project: { id: string } }).project.id;
    const channel = await channelStore.create(owner, [bot.id], undefined, id);
    createdChannels.push(channel.id);

    expect(
      (await call(app, "DELETE", `/api/projects/${id}`, owner)).status,
    ).toBe(204);
    const [row] = await database
      .select({ projectId: channels.projectId })
      .from(channels)
      .where(eq(channels.id, channel.id));
    expect(row?.projectId).toBeNull();
    const roster = await database
      .select({ agentId: projectAgents.agentId })
      .from(projectAgents)
      .where(eq(projectAgents.projectId, id));
    expect(roster).toHaveLength(0);
  });

  test("a project's instructions are read by its owner in the thread that belongs to it", async () => {
    const owner = await person();
    const bot = await createBot("public", null);
    const { app, channels: channelStore } = harness([bot], owner);
    const created = await call(app, "POST", "/api/projects", owner, {
      name: `${prefix}-name`,
      instructions: "Cite the source in every answer.",
    });
    const id = (created.body as { project: { id: string } }).project.id;
    const channel = await channelStore.create(owner, [bot.id], undefined, id);
    createdChannels.push(channel.id);
    const threadId = channel.threadId;

    // Read by the person, not only by the thread (#409): the owner receives it.
    const load = createProjectInstructionsStore(database)({
      id: owner.id,
      role: owner.role,
    });
    const loaded = await load(threadId);
    expect(loaded).toContain("<project_instructions>");
    expect(loaded).toContain("Cite the source in every answer.");
    expect(await load(`thread_${randomUUID()}`)).toBeNull();
  });

  test("only the person who started a conversation moves it between projects", async () => {
    const owner = await person();
    const member = await person();
    const bot = await createBot("public", null);
    const { app, channels: channelStore } = harness([bot], owner);
    const created = await call(app, "POST", "/api/projects", owner, {
      name: `${prefix}-name`,
    });
    const id = (created.body as { project: { id: string } }).project.id;
    const channel = await channelStore.create(owner, [bot.id], undefined, null);
    createdChannels.push(channel.id);
    await database
      .insert(channelMemberships)
      .values({ channelId: channel.id, userId: member.id });

    await expect(
      channelStore.setProject(member, channel.id, id),
    ).rejects.toBeInstanceOf(ChannelMoveForbiddenError);
    const moved = await channelStore.setProject(owner, channel.id, id);
    expect(moved.projectId).toBe(id);
  });
});
