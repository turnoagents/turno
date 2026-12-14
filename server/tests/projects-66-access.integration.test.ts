import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor, AgentProfile } from "../src/agents/profile-types";
import type { AppVariables } from "../src/auth/guards";
import { createChannelStore } from "../src/channels/routes";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  attachments,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  projectMembers,
  projects,
  users,
} from "../src/db/schema";
import { createProjectRoutes } from "../src/projects/routes";
import { projectTools } from "../src/projects/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #353 / PLAYBOOK — the two doors the agent tools and the summary route must keep shut.
 *
 * A project is private (#409): a person who is not a member cannot read it, list it or edit it, and
 * the summary of a project never names a conversation or a file the caller cannot open. These are
 * the server-side checks, not the screen's: the tools are what a Bot holds, so a 404 here is the
 * only thing standing between one person's project and another person's agent.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const aliceId = `prisma66-alice-${suite}`;
const bobId = `prisma66-bob-${suite}`;
const carolId = `prisma66-carol-${suite}`;
const projectA = `project_prisma66_a_${suite}`;
const projectB = `project_prisma66_b_${suite}`;
const botId = `prisma66-bot-${suite}`;
const createdProjects: string[] = [projectA, projectB];

const actor = (id: string): AgentActor => ({ id, role: "user" });

const botProfile: AgentProfile = {
  id: botId,
  name: botId,
  title: "Tester",
  roleDescription: "Tests projects.",
  avatarSeed: botId,
  visibility: "public",
  ownerUserId: null,
  systemOwned: false,
  hidden: false,
  pinned: false,
  deletedAt: null,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
};

const profiles = {
  list: async () => [botProfile],
  get: async (_actor: AgentActor, id: string) =>
    id === botId ? botProfile : null,
  getWithin: async (_transaction: unknown, _actor: AgentActor, id: string) =>
    id === botId ? botProfile : null,
} as unknown as AgentProfileStore;

const threadIdentity = {
  mint: () => `thread_${randomUUID()}`,
} as Parameters<typeof createChannelStore>[2];

const channelStore = createChannelStore(database, profiles, threadIdentity);

function app(): Hono<{ Variables: AppVariables }> {
  const host = new Hono<{ Variables: AppVariables }>();
  host.use("*", async (context, next) => {
    const id = context.req.header("x-actor") ?? "";
    context.set("actor", { id, role: "user" });
    await next();
  });
  host.route(
    "/api/projects",
    createProjectRoutes(
      { database, profiles, channels: channelStore },
      async (_context, next) => next(),
    ),
  );
  return host;
}

async function call(
  host: Hono<{ Variables: AppVariables }>,
  path: string,
  as: string,
) {
  const response = await host.request(`http://turno.test/api/projects${path}`, {
    headers: { "x-actor": as },
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
  };
}

function toolAt(name: string, ownerUserId: string) {
  const tools = projectTools({ database, ownerUserId });
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return async (args: Record<string, unknown>) =>
    JSON.parse(await found.execute(args)) as Record<string, unknown>;
}

let host: Hono<{ Variables: AppVariables }>;
let channelShared = "";
let channelPrivate = "";
let sharedFile = "";

beforeAll(async () => {
  await database.insert(users).values([
    { id: aliceId, email: `${aliceId}@example.test`, name: "Alice" },
    { id: bobId, email: `${bobId}@example.test`, name: "Bob" },
    { id: carolId, email: `${carolId}@example.test`, name: "Carol" },
  ]);
  await database
    .insert(agents)
    .values({ id: botId, name: botId, type: "built_in", configuration: {} });
  await database.insert(agentProfiles).values({
    agentId: botId,
    title: "Tester",
    roleDescription: "Tests projects.",
    avatarSeed: botId,
    visibility: "public",
  });
  await database.insert(projects).values([
    {
      id: projectA,
      name: `Projeto A ${suite}`,
      description: "Da Alice.",
      instructions: "Segredo da Alice.",
      ownerUserId: aliceId,
    },
    {
      id: projectB,
      name: `Projeto B ${suite}`,
      description: "Do Bob.",
      instructions: "Segredo do Bob.",
      ownerUserId: bobId,
    },
  ]);
  await database.insert(projectMembers).values([
    { projectId: projectA, userId: aliceId, role: "owner" },
    { projectId: projectA, userId: bobId, role: "member" },
    { projectId: projectB, userId: bobId, role: "owner" },
  ]);

  const shared = await channelStore.create(
    actor(aliceId),
    [botId],
    undefined,
    projectA,
    `Conversa compartilhada ${suite}`,
  );
  channelShared = shared.id;
  const priv = await channelStore.create(
    actor(aliceId),
    [botId],
    undefined,
    projectA,
    `Conversa só da Alice ${suite}`,
  );
  channelPrivate = priv.id;

  await database
    .insert(channelMemberships)
    .values([
      { channelId: channelShared, userId: bobId },
      { channelId: channelShared, userId: carolId },
      { channelId: channelPrivate, userId: aliceId },
    ])
    .onConflictDoNothing();

  // A conversation is opened by its mapping; the store only lends the thread identity.
  await database
    .insert(intelligenceChannelMappings)
    .values([
      {
        userId: aliceId,
        channelId: channelShared,
        threadId: `thread_a_${suite}`,
      },
      {
        userId: bobId,
        channelId: channelShared,
        threadId: `thread_b_${suite}`,
      },
      {
        userId: aliceId,
        channelId: channelPrivate,
        threadId: `thread_c_${suite}`,
      },
    ])
    .onConflictDoNothing();

  const [file] = await database
    .insert(attachments)
    .values({
      channelId: channelShared,
      uploadedBy: aliceId,
      name: `compartilhado-${suite}.txt`,
      mimeType: "text/plain",
      sizeBytes: 3,
      bytes: Buffer.from("abc"),
      attachedAt: new Date(),
    })
    .returning({ id: attachments.id });
  sharedFile = file.id;
  await database.insert(attachments).values({
    channelId: channelPrivate,
    uploadedBy: aliceId,
    name: `privado-${suite}.txt`,
    mimeType: "text/plain",
    sizeBytes: 3,
    bytes: Buffer.from("xyz"),
    attachedAt: new Date(),
  });

  host = app();
});

afterAll(async () => {
  await database.delete(channels).where(eq(channels.projectId, projectA));
  await database.delete(channels).where(eq(channels.projectId, projectB));
  await database
    .delete(projects)
    .where(inArray(projects.id, createdProjects.filter(Boolean)));
  await database
    .delete(users)
    .where(inArray(users.id, [aliceId, bobId, carolId]));
  await database.delete(agents).where(eq(agents.id, botId));
  await database.$client.close();
});

describe("project agent tools (#353, #409)", () => {
  test("project_get and project_update answer not found for another person's project", async () => {
    const get = toolAt("project_get", aliceId);
    const update = toolAt("project_update", aliceId);

    expect(await get({ projectId: projectB })).toEqual({
      ok: false,
      error: "project_not_found",
    });
    expect(
      await update({ projectId: projectB, name: "Tomado pela Alice" }),
    ).toEqual({ ok: false, error: "project_not_found" });

    const [row] = await database
      .select({ name: projects.name })
      .from(projects)
      .where(eq(projects.id, projectB));
    expect(row.name).toBe(`Projeto B ${suite}`);
  });

  test("a member reads the project but only the owner edits it", async () => {
    const bobGet = toolAt("project_get", bobId);
    const bobUpdate = toolAt("project_update", bobId);
    const aliceUpdate = toolAt("project_update", aliceId);

    expect(await bobGet({ projectId: projectA })).toMatchObject({
      ok: true,
      project: { id: projectA, canManage: false },
    });
    expect(
      await bobUpdate({
        projectId: projectA,
        instructions: "Escrito pelo Bob",
      }),
    ).toEqual({ ok: false, error: "project_manage_forbidden" });

    expect(
      await aliceUpdate({
        projectId: projectA,
        description: "Editado pela dona",
      }),
    ).toEqual({ ok: true, projectId: projectA });
    const [row] = await database
      .select({ description: projects.description })
      .from(projects)
      .where(eq(projects.id, projectA));
    expect(row.description).toBe("Editado pela dona");
  });

  test("project_list shows only readable projects and project_create writes the owner membership", async () => {
    const list = toolAt("project_list", aliceId);
    const created = await toolAt(
      "project_create",
      aliceId,
    )({
      name: `Projeto novo ${suite}`,
    });
    const id = created.project as { id: string };
    createdProjects.push(id.id);

    const listed = await list({});
    const ids = (listed.projects as Array<{ id: string }>).map((p) => p.id);
    expect(ids).toContain(projectA);
    expect(ids).toContain(id.id);
    expect(ids).not.toContain(projectB);

    const [member] = await database
      .select({ role: projectMembers.role })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, id.id));
    expect(member.role).toBe("owner");
  });
});

describe("project summary route (#353)", () => {
  test("lists only the conversations and files the caller can open", async () => {
    const response = await call(host, `/${projectA}/summary`, bobId);
    expect(response.status).toBe(200);
    const summary = response.body?.summary as {
      recentChannels: Array<{ id: string }>;
      recentFiles: Array<{ id: string }>;
    };
    expect(summary.recentChannels.map((entry) => entry.id)).toEqual([
      channelShared,
    ]);
    expect(summary.recentFiles.map((entry) => entry.id)).toEqual([sharedFile]);
    expect(response.text).not.toContain(`Conversa só da Alice ${suite}`);
    expect(response.text).not.toContain(`privado-${suite}.txt`);
  });

  test("a stranger, even with a channel membership, gets 404 for the project", async () => {
    expect((await call(host, `/${projectA}/summary`, carolId)).status).toBe(
      404,
    );
    expect((await call(host, `/${projectB}/summary`, aliceId)).status).toBe(
      404,
    );
  });
});
