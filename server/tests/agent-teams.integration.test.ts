import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createAgentTeamRoutes } from "../src/agents/team-routes";
import { createAgentTeamStore, TeamRefusedError } from "../src/agents/teams";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import { agentProfiles, agents, auditEvents, users } from "../src/db/schema";
import {
  useRoutineDelegation,
  useRoutineTools,
} from "../src/plugins/builtin-routines";
import {
  ensureAlwaysOnApp,
  personalDefaultsDeps,
} from "../src/plugins/personal-defaults";
import { createPluginStore } from "../src/plugins/store";
import { createRoutineStore, RoutineRefusedError } from "../src/routines/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const db = createDatabase(testDatabaseUrl(), TEST_POOL);
const suffix = randomUUID();
const a = `team-a-${suffix}`;
const b = `team-b-${suffix}`;
const leader = `team-leader-${suffix}`;
const member = `team-member-${suffix}`;
const outside = `team-outside-${suffix}`;
const profiles = createAgentProfileStore(db);
const store = createAgentTeamStore(db, profiles);
const channels = createChannelStore(
  db,
  profiles,
  createThreadIdentity("teams-test"),
);
const routines = createRoutineStore(db);

afterAll(async () => {
  useRoutineDelegation(null);
  useRoutineTools(null);
  await db.delete(agents).where(inArray(agents.id, [leader, member, outside]));
  await db.delete(users).where(inArray(users.id, [a, b]));
  await db.$client.close();
});

test("teams belong to one person, and a Bot can join multiple teams", async () => {
  for (const id of [a, b])
    await db
      .insert(users)
      .values({ id, email: `${id}@example.test`, name: id });
  for (const [id, owner] of [
    [leader, a],
    [member, a],
    [outside, b],
  ] as const) {
    await db
      .insert(agents)
      .values({ id, name: id, type: "remote_ag_ui", configuration: {} });
    await db.insert(agentProfiles).values({
      agentId: id,
      ownerUserId: owner,
      title: "",
      roleDescription: "",
      avatarSeed: id,
      visibility: "private",
    });
  }
  const first = await store.create(a, {
    name: "One",
    leaderBotId: leader,
    memberBotIds: [member],
  });
  await store.create(a, {
    name: "Two",
    leaderBotId: leader,
    memberBotIds: [member],
  });
  expect(await store.leads(a, leader, member)).toBe(true);
  expect(await store.leads(b, leader, member)).toBe(false);
  expect(await store.leads(a, member, leader)).toBe(false);
  expect(await store.list(b)).toEqual([]);
  expect(
    await store.update(b, first.id, {
      name: "Stolen",
      leaderBotId: leader,
      memberBotIds: [member],
    }),
  ).toBeNull();
  expect(await store.remove(b, first.id)).toBe(false);
  await expect(
    store.create(a, {
      name: "No",
      leaderBotId: leader,
      memberBotIds: [outside],
    }),
  ).rejects.toBeInstanceOf(TeamRefusedError);
  expect(await store.list(a)).toHaveLength(2);
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/me/teams",
    createAgentTeamRoutes(store, async (c, next) => {
      const id = c.req.header("x-test-user") ?? b;
      c.set("actor", { id, email: `${id}@example.test`, role: "admin" });
      await next();
    }),
  );
  const foreignList = await app.request("/api/me/teams");
  expect(await foreignList.json()).toEqual({ teams: [] });
  const foreignDelete = await app.request(`/api/me/teams/${first.id}`, {
    method: "DELETE",
  });
  expect(foreignDelete.status).toBe(404);
  expect(await store.list(a)).toHaveLength(2);
  const channel = await channels.direct({ id: a, role: "user" }, member);
  const input = {
    ownerUserId: a,
    agentId: member,
    delegatedByBotId: leader,
    channelId: channel.id,
    instruction: "Report",
    cron: "0 9 * * *",
    timezone: "UTC",
  };
  let requireApproval = false;
  let asked = false;
  const plugins = createPluginStore({
    brokerProvider: "composio",
    database: db,
    auditStore: createAuditStore(db),
    credentials: {} as never,
    encryptionKey: "x".repeat(44),
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    delegatedRoutineRequiresApproval: async () => requireApproval,
    approvalGate: async (candidate) => {
      asked = candidate.requiresApproval === true;
      if (asked) throw new Error("waiting for approval");
      return undefined;
    },
  });
  await ensureAlwaysOnApp(plugins, {
    ...personalDefaultsDeps(db),
    bots: async () => [leader],
  });
  useRoutineTools(routines);
  useRoutineDelegation({
    allowed: store.leads,
    directChannel: async (owner, target) =>
      (await channels.direct({ id: owner, role: "user" }, target)).id,
    created: async () => {},
  });
  const delegatedCall = () =>
    plugins.callTool({
      ref: "routines/create_routine",
      actorId: a,
      botId: leader,
      args: {
        assigneeBotId: member,
        instruction: "Approved report",
        cron: "0 9 * * *",
        timezone: "UTC",
      },
    });
  requireApproval = true;
  await expect(delegatedCall()).rejects.toThrow("waiting for approval");
  expect(asked).toBe(true);
  expect(await routines.listFor(a)).toHaveLength(0);
  requireApproval = false;
  await delegatedCall();
  expect(asked).toBe(false);
  expect(await routines.listFor(a)).toHaveLength(1);
  const [created] = await routines.listFor(a);
  if (!created) throw new Error("delegated routine missing");
  await routines.remove(a, created.id);
  const [one, two] = await Promise.all([
    routines.create(input),
    routines.create(input),
  ]);
  expect(one.id).toBe(two.id);
  const audit = await db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.targetId, one.id));
  expect(audit).toHaveLength(1);
  expect(audit[0]?.actorUserId).toBe(a);
  expect(audit[0]?.initiatorId).toBe(leader);
  expect(audit[0]?.payload).toEqual({
    createdByAgentId: leader,
    agentId: member,
    delegated: true,
  });
  expect([one, two].filter((routine) => routine.deduplicated)).toHaveLength(1);
  expect(one.agentId).toBe(member);
  await expect(
    routines.create({ ...input, delegatedByBotId: outside }),
  ).rejects.toBeInstanceOf(RoutineRefusedError);
  await routines.remove(a, one.id);
  expect(await routines.listFor(a)).toHaveLength(0);
});
