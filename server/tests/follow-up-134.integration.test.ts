import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createAgentTeamStore } from "../src/agents/teams";
import { createAuditStore } from "../src/audit";
import { expandRoutine } from "../src/calendar/expand";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  intelligenceChannelMappings,
  routineRuns,
  routines,
  users,
  workItems,
} from "../src/db/schema";
import {
  callTool as callRoutineTool,
  useRoutineDelegation,
  useRoutineTools,
} from "../src/plugins/builtin-routines";
import {
  ensureAlwaysOnApp,
  personalDefaultsDeps,
} from "../src/plugins/personal-defaults";
import { createPluginStore } from "../src/plugins/store";
import { createRoutineStore } from "../src/routines/store";
import {
  dispatchClaimedRoutines,
  offerDueRoutines,
  ROUTINE_FIRE_KIND,
} from "../src/routines/sweep";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-follow-up-134"),
);
const store = createRoutineStore(database);
const queue = createWorkQueue(database);
const teamStore = createAgentTeamStore(database, profileStore);

const testPrefix = `follow-up-134-${randomUUID()}`;
const createdUserIds: string[] = [];
const createdAgentIds: string[] = [];
const createdChannelIds: string[] = [];
const createdRoutineIds: string[] = [];

function formatLocalIso(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
}

async function createUser(): Promise<AgentActor> {
  const id = `${testPrefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Follow-Up 134 User",
  });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createAgent(owner: AgentActor, name = "Follow-Up Bot") {
  const profile = await profileStore.create(owner, {
    name,
    title: "Assistant",
    roleDescription: "Follow up on tasks.",
    visibility: "private",
  });
  createdAgentIds.push(profile.id);
  return profile.id;
}

async function createChannel(owner: AgentActor, agentIds: string[]) {
  const channel = await channelStore.create(owner, agentIds);
  createdChannelIds.push(channel.id);
  return channel;
}

beforeEach(async () => {
  await database.delete(workItems).where(eq(workItems.kind, ROUTINE_FIRE_KIND));
  useRoutineTools(store);
  useRoutineDelegation(null);
});

afterEach(async () => {
  await database.delete(workItems).where(eq(workItems.kind, ROUTINE_FIRE_KIND));
  for (const routineId of createdRoutineIds.splice(0)) {
    await database
      .delete(routineRuns)
      .where(eq(routineRuns.routineId, routineId));
    await database.delete(routines).where(eq(routines.id, routineId));
  }
  for (const channelId of createdChannelIds.splice(0)) {
    await database
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, channelId));
    await database.delete(channels).where(eq(channels.id, channelId));
  }
  for (const agentId of createdAgentIds.splice(0)) {
    await database
      .delete(agentProfiles)
      .where(eq(agentProfiles.agentId, agentId));
    await database.delete(agents).where(eq(agents.id, agentId));
  }
  for (const userId of createdUserIds.splice(0)) {
    await database.delete(users).where(eq(users.id, userId));
  }
});

afterAll(async () => {
  await database.delete(workItems).where(eq(workItems.kind, ROUTINE_FIRE_KIND));
  await database.$client.close();
});

describe("One-shot follow-up (134) — real Postgres", () => {
  test("schedule 2 min ahead via schedule_follow_up: sweep fires once in the right channel, sets enabled=false and next_run_at=null", async () => {
    const owner = await createUser();
    const botId = await createAgent(owner);
    const channel = await createChannel(owner, [botId]);

    const twoMinAhead = new Date(Date.now() + 2 * 60_000);
    const atLocal = formatLocalIso(twoMinAhead, "UTC");

    const res = await callRoutineTool(
      { url: "builtin://routines", actorId: owner.id, botId },
      "schedule_follow_up",
      {
        at: atLocal,
        timezone: "UTC",
        instruction: "Ask how the client call went.",
        title: "Client call follow-up",
        channelId: channel.id,
      },
    );
    expect(res.isError).toBe(false);
    expect(res.text).toContain("UTC");

    const listed = await store.listFor(owner.id);
    expect(listed).toHaveLength(1);
    const created = listed[0];
    expect(created).toBeDefined();
    if (!created) throw new Error("expected created follow-up");
    createdRoutineIds.push(created.id);
    expect(created.firesOnce).toBe(true);
    expect(created.enabled).toBe(true);
    expect(created.channelId).toBe(channel.id);
    expect(created.nextRunAt).not.toBeNull();

    // Move next_run_at to 10s ago so Postgres `now()` sees it as due.
    const dueStamp = new Date(Date.now() - 10_000);
    dueStamp.setMilliseconds(0);
    await database
      .update(routines)
      .set({ nextRunAt: dueStamp })
      .where(eq(routines.id, created.id));

    const dispatched: string[] = [];
    const dispatch = async (runId: string) => {
      dispatched.push(runId);
    };

    const { offered } = await offerDueRoutines({
      routineStore: store,
      queue,
      dispatch,
      owner: "sweep-a",
      now: () => new Date(),
    });
    expect(offered).toEqual([created.id]);

    const report = await dispatchClaimedRoutines({
      routineStore: store,
      queue,
      dispatch,
      owner: "sweep-a",
    });
    expect(report.fired).toEqual([created.id]);
    expect(dispatched).toHaveLength(1);

    // Verify run targets the right channel.
    const [runRow] = await database
      .select()
      .from(routineRuns)
      .where(eq(routineRuns.routineId, created.id));
    expect(runRow).toBeDefined();
    if (!runRow) throw new Error("expected run row");
    const ctx = await store.runContext(runRow.id);
    expect(ctx?.channelId).toBe(channel.id);

    // Verify routine is now disabled with next_run_at = null.
    const [afterRow] = await database
      .select()
      .from(routines)
      .where(eq(routines.id, created.id));
    expect(afterRow?.enabled).toBe(false);
    expect(afterRow?.nextRunAt).toBeNull();
  });

  test("two concurrent sweeps in the same minute fire once, and a server restart after firing never fires again", async () => {
    const owner = await createUser();
    const botId = await createAgent(owner);
    const channel = await createChannel(owner, [botId]);

    const created = await store.create({
      ownerUserId: owner.id,
      agentId: botId,
      channelId: channel.id,
      instruction: "Check invoice status.",
      firesOnce: true,
      at: formatLocalIso(new Date(Date.now() + 5 * 60_000), "UTC"),
      timezone: "UTC",
    });
    createdRoutineIds.push(created.id);

    const dueStamp = new Date(Date.now() - 5_000);
    dueStamp.setMilliseconds(0);
    await database
      .update(routines)
      .set({ nextRunAt: dueStamp })
      .where(eq(routines.id, created.id));

    const dispatched: string[] = [];
    const dispatch = async (runId: string) => {
      dispatched.push(runId);
    };

    // Two concurrent sweeps in the same minute.
    await Promise.all([
      offerDueRoutines({
        routineStore: store,
        queue,
        dispatch,
        owner: "replica-1",
      }),
      offerDueRoutines({
        routineStore: store,
        queue,
        dispatch,
        owner: "replica-2",
      }),
    ]);

    const [r1, r2] = await Promise.all([
      dispatchClaimedRoutines({
        routineStore: store,
        queue,
        dispatch,
        owner: "replica-1",
      }),
      dispatchClaimedRoutines({
        routineStore: store,
        queue,
        dispatch,
        owner: "replica-2",
      }),
    ]);
    expect(r1.fired.length + r2.fired.length).toBe(1);
    expect(dispatched).toHaveLength(1);

    // Simulate server restart with fresh store & queue instances.
    const restartedStore = createRoutineStore(database);
    const restartedQueue = createWorkQueue(database);
    const afterRestartOffer = await offerDueRoutines({
      routineStore: restartedStore,
      queue: restartedQueue,
      dispatch,
      owner: "restarted-server",
    });
    expect(afterRestartOffer.offered).toEqual([]);
    const afterRestartDispatch = await dispatchClaimedRoutines({
      routineStore: restartedStore,
      queue: restartedQueue,
      dispatch,
      owner: "restarted-server",
    });
    expect(afterRestartDispatch.fired).toEqual([]);
    expect(dispatched).toHaveLength(1);
  });

  test("deleting a follow-up before its scheduled time prevents it from firing", async () => {
    const owner = await createUser();
    const botId = await createAgent(owner);
    const channel = await createChannel(owner, [botId]);

    const created = await store.create({
      ownerUserId: owner.id,
      agentId: botId,
      channelId: channel.id,
      instruction: "Remind me about the demo.",
      firesOnce: true,
      at: formatLocalIso(new Date(Date.now() + 5 * 60_000), "UTC"),
      timezone: "UTC",
    });
    createdRoutineIds.push(created.id);

    const delRes = await callRoutineTool(
      { url: "builtin://routines", actorId: owner.id, botId },
      "delete_routine",
      { id: created.id },
    );
    expect(delRes.isError).toBe(false);

    const dispatched: string[] = [];
    const { offered } = await offerDueRoutines({
      routineStore: store,
      queue,
      dispatch: async (id) => {
        dispatched.push(id);
      },
      owner: "sweep-del",
    });
    expect(offered).toEqual([]);
    expect(dispatched).toEqual([]);
  });

  test("rejects dates in the past and dates more than 365 days ahead with clear messages", async () => {
    const owner = await createUser();
    const botId = await createAgent(owner);
    const channel = await createChannel(owner, [botId]);

    const pastRes = await callRoutineTool(
      { url: "builtin://routines", actorId: owner.id, botId },
      "schedule_follow_up",
      {
        at: "2020-01-01T09:00",
        timezone: "UTC",
        instruction: "Too late.",
        channelId: channel.id,
      },
    );
    expect(pastRes.isError).toBe(true);
    expect(pastRes.text.toLowerCase()).toContain("past");

    const farFuture = new Date(Date.now() + 400 * 86_400_000);
    const farRes = await callRoutineTool(
      { url: "builtin://routines", actorId: owner.id, botId },
      "schedule_follow_up",
      {
        at: formatLocalIso(farFuture, "UTC"),
        timezone: "UTC",
        instruction: "Way too far.",
        channelId: channel.id,
      },
    );
    expect(farRes.isError).toBe(true);
    expect(farRes.text).toContain("365");
  });

  test("timezone conversion: 2026-12-15T09:00 in America/Sao_Paulo becomes 12:00 UTC", async () => {
    const owner = await createUser();
    const botId = await createAgent(owner);
    const channel = await createChannel(owner, [botId]);

    const created = await store.create({
      ownerUserId: owner.id,
      agentId: botId,
      channelId: channel.id,
      instruction: "Check quarterly numbers.",
      firesOnce: true,
      at: "2026-12-15T09:00",
      timezone: "America/Sao_Paulo",
      now: new Date("2026-12-13T12:00:00.000Z"),
    });
    createdRoutineIds.push(created.id);

    expect(created.nextRunAt?.toISOString()).toBe("2026-12-15T12:00:00.000Z");
    expect(created.cron).toBe("0 9 15 12 *");
    expect(created.firesOnce).toBe(true);
  });

  test("update_routine changes the scheduled date of a one-shot follow-up", async () => {
    const owner = await createUser();
    const botId = await createAgent(owner);
    const channel = await createChannel(owner, [botId]);

    const initialAt = formatLocalIso(
      new Date(Date.now() + 2 * 86_400_000),
      "UTC",
    );
    const created = await store.create({
      ownerUserId: owner.id,
      agentId: botId,
      channelId: channel.id,
      instruction: "Send contract reminder.",
      firesOnce: true,
      at: initialAt,
      timezone: "UTC",
    });
    createdRoutineIds.push(created.id);

    const movedDate = new Date(Date.now() + 5 * 86_400_000);
    const movedAt = formatLocalIso(movedDate, "UTC");
    const updateRes = await callRoutineTool(
      { url: "builtin://routines", actorId: owner.id, botId },
      "update_routine",
      { id: created.id, at: movedAt },
    );
    expect(updateRes.isError).toBe(false);

    const [updated] = await store.listFor(owner.id);
    expect(updated?.firesOnce).toBe(true);
    expect(updated?.nextRunAt?.toISOString().slice(0, 16)).toBe(movedAt);
  });

  test("calendar expandRoutine shows 1 occurrence before firing and 0 after done", () => {
    const fireAt = new Date("2026-12-15T12:00:00.000Z");
    const after = new Date("2026-12-14T00:00:00.000Z");
    const to = new Date("2026-12-20T00:00:00.000Z");

    const before = expandRoutine(
      {
        cron: "0 9 15 12 *",
        timezone: "America/Sao_Paulo",
        everyNWeeks: null,
        anchorAt: null,
        firesOnce: true,
        enabled: true,
        nextRunAt: fireAt,
      },
      after,
      to,
    );
    expect(before.occurrences).toEqual([fireAt]);
    expect(before.occurrenceCount).toBe(1);

    const done = expandRoutine(
      {
        cron: "0 9 15 12 *",
        timezone: "America/Sao_Paulo",
        everyNWeeks: null,
        anchorAt: null,
        firesOnce: true,
        enabled: false,
        nextRunAt: null,
      },
      after,
      to,
    );
    expect(done.occurrences).toEqual([]);
    expect(done.occurrenceCount).toBe(0);
  });

  test("delegated approval applies to schedule_follow_up the same way as create_routine", async () => {
    const owner = await createUser();
    const leader = await createAgent(owner, "Team Leader");
    const member = await createAgent(owner, "Team Member");
    const team = await teamStore.create(owner.id, {
      name: "Follow-up Squad",
      leaderBotId: leader,
      memberBotIds: [member],
    });
    expect(team.id).toBeTruthy();

    let requireApproval = true;
    let asked = false;
    const plugins = createPluginStore({
      brokerProvider: "composio",
      database,
      auditStore: createAuditStore(database),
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
      ...personalDefaultsDeps(database),
      bots: async () => [leader],
    });
    useRoutineTools(store);
    useRoutineDelegation({
      allowed: teamStore.leads,
      directChannel: async (ownerId, target) => {
        const ch = await channelStore.direct(
          { id: ownerId, role: "user" },
          target,
        );
        createdChannelIds.push(ch.id);
        return ch.id;
      },
      created: async () => {},
    });

    const atLocal = formatLocalIso(
      new Date(Date.now() + 2 * 86_400_000),
      "UTC",
    );
    const callDelegated = () =>
      plugins.callTool({
        ref: "routines/schedule_follow_up",
        actorId: owner.id,
        botId: leader,
        args: {
          assigneeBotId: member,
          at: atLocal,
          timezone: "UTC",
          instruction: "Check with the vendor.",
        },
      });

    await expect(callDelegated()).rejects.toThrow("waiting for approval");
    expect(asked).toBe(true);
    expect(await store.listFor(owner.id)).toHaveLength(0);

    requireApproval = false;
    await callDelegated();
    expect(asked).toBe(false);
    const listed = await store.listFor(owner.id);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.firesOnce).toBe(true);
    if (listed[0]) createdRoutineIds.push(listed[0].id);
  });
});
