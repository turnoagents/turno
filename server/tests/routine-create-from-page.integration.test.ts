import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { AppVariables } from "../src/auth/guards";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  botTasks,
  channels,
  intelligenceChannelMappings,
  routineRuns,
  routines,
  users,
} from "../src/db/schema";
import { createRoutineRoutes } from "../src/routines/routes";
import { createRoutineRunner } from "../src/routines/runner";
import { createRoutineStore } from "../src/routines/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * New routine, from the Routines page, against a real PostgreSQL: the page's create writes through
 * the same store call a Bot's `create_routine` makes, the routine is listed where the Routines page
 * and the Bot's own Routines page read it, and Run now carries it out through the real runner.
 *
 * The model is the one thing not dialled: `runTurn` is the boundary where a turn would leave for
 * the Bot, so it answers here with what it was asked to do.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const store = createRoutineStore(database);

const testPrefix = `routine-from-page-${randomUUID()}`;
const createdUserIds: string[] = [];
const createdAgentIds: string[] = [];
const createdChannelIds: string[] = [];

afterEach(async () => {
  for (const userId of createdUserIds) {
    await database.delete(routines).where(eq(routines.ownerUserId, userId));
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
  await database.$client.close();
});

async function createUser(): Promise<AgentActor> {
  const id = `${testPrefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Routine Page Test User",
  });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createBot(owner: AgentActor, name: string) {
  const profile = await profileStore.create(owner, {
    name,
    title: "Sales Operations",
    roleDescription: "Summarise new leads.",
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

/** The routines API as the browser reaches it, signed in as `owner`. */
function appFor(owner: AgentActor, runTurn: TurnRunner, withChannels = false) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: owner.id,
      email: `${owner.id}@example.test`,
      role: "user",
    } as AppVariables["actor"]);
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/routines",
    createRoutineRoutes(store, requireUser, {
      runner: createRoutineRunner({
        routineStore: store,
        channelStore,
        runTurn,
      }),
      ...(withChannels ? { channels: channelStore } : {}),
    }),
  );
  return app;
}

function post(app: Hono<{ Variables: AppVariables }>, body: unknown) {
  return app.request("http://openbot.test/api/routines", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

type ListedRoutine = {
  id: string;
  agentId: string;
  schedule: string;
  timezone: string;
  instruction: string;
  title: string | null;
  channel: { id: string };
  dedicatedChannel: boolean;
  enabled: boolean;
  lastRun: { status: string | null } | null;
};

async function listed(app: Hono<{ Variables: AppVariables }>) {
  const response = await app.request("http://openbot.test/api/routines");
  expect(response.status).toBe(200);
  return ((await response.json()) as { routines: ListedRoutine[] }).routines;
}

describe("New routine from the Routines page", () => {
  test("is created through the routine store, listed on both pages, and runs through the real runner", async () => {
    const owner = await createUser();
    const leadsBot = await createBot(owner, "Lead Desk");
    const otherBot = await createBot(owner, "Inbox Helper");
    const channel = await createChannel(owner, [leadsBot]);
    const turns: Parameters<TurnRunner>[0][] = [];
    const app = appFor(owner, async (turn) => {
      turns.push(turn);
      return { replyText: `Done: ${turn.instruction}` };
    });

    // What the form sends for "Every weekday at 9:00 AM", in the person's own time zone.
    const created = await post(app, {
      agentId: leadsBot,
      instruction: "Send me a summary of yesterday's new leads",
      title: "Morning leads",
      cron: "0 9 * * 1-5",
      timezone: "Europe/Madrid",
      channelId: channel.id,
    });
    expect(created.status).toBe(201);
    const { routine } = (await created.json()) as { routine: ListedRoutine };
    expect(routine).toMatchObject({
      agentId: leadsBot,
      title: "Morning leads",
      schedule: "Weekdays at 09:00",
      timezone: "Europe/Madrid",
      enabled: true,
      channel: { id: channel.id },
      dedicatedChannel: false,
    });

    // The Routines page lists every routine; a Bot's page lists only that Bot's, from the same read.
    const all = await listed(app);
    expect(all.map((row) => row.id)).toEqual([routine.id]);
    expect(
      all.filter((row) => row.agentId === leadsBot).map((row) => row.id),
    ).toEqual([routine.id]);
    expect(all.filter((row) => row.agentId === otherBot)).toEqual([]);

    // Run now: the real runner, the real run row, the reply recorded in the conversation.
    const ran = await app.request(
      `http://openbot.test/api/routines/${routine.id}/run`,
      { method: "POST" },
    );
    expect(ran.status).toBe(202);
    const deadline = Date.now() + 10_000;
    let status: string | null = null;
    while (status !== "succeeded" && Date.now() < deadline) {
      const runs = await app.request(
        `http://openbot.test/api/routines/${routine.id}/runs`,
      );
      status =
        ((await runs.json()) as { runs: { status: string }[] }).runs[0]
          ?.status ?? null;
      if (status !== "succeeded")
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(status).toBe("succeeded");
    expect(turns).toHaveLength(1);
    const [executionRow] = await database.execute<{
      execution_channel_id: string;
    }>(sql`select execution_channel_id
        from routine_runs
        where routine_id = ${routine.id} and execution_channel_id is not null
        order by started_at desc limit 1`);
    expect(executionRow?.execution_channel_id).toBeTruthy();
    const execution = await channelStore.get(
      owner,
      executionRow?.execution_channel_id ?? "",
    );
    expect(execution?.threadId).toBeTruthy();
    expect(turns[0]).toMatchObject({
      ownerUserId: owner.id,
      agentId: leadsBot,
      routineId: routine.id,
      threadId: execution?.threadId,
      instruction: "Send me a summary of yesterday's new leads",
    });
    expect((await listed(app))[0]?.lastRun?.status).toBe("succeeded");
    // The firing is isolated (#327): the old conversation is history, the new one holds the reply
    // and does not appear in the sidebar's list.
    const [stored] = await database.execute<{
      last_message: string | null;
      archived_at: Date | null;
    }>(sql`select last_message, archived_at from channels
        where id = ${executionRow?.execution_channel_id ?? ""}`);
    expect(stored?.archived_at).not.toBeNull();
    expect(stored?.last_message).toBe(
      "Done: Send me a summary of yesterday's new leads",
    );
    const [history] = await database
      .select({ lastMessage: channels.lastMessage })
      .from(channels)
      .where(eq(channels.id, channel.id));
    expect(history?.lastMessage).not.toBe(
      "Done: Send me a summary of yesterday's new leads",
    );
    // The main conversation's card is the run row itself (#327).
    const card = await channelStore.mainRuns(owner, leadsBot, { limit: 10 });
    expect(card.runs.find((item) => item.kind === "routine")).toMatchObject({
      kind: "routine",
      status: "done",
      executionChannelId: executionRow?.execution_channel_id,
    });
    const taskId = `task-${randomUUID()}`;
    await database.insert(botTasks).values({
      id: taskId,
      ownerUserId: owner.id,
      agentId: leadsBot,
      channelId: channel.id,
      title: "Review the week's proposals",
      why: "Check prices before sending.",
      origin: "check_in",
    });
    const withTask = await channelStore.mainRuns(owner, leadsBot, {
      limit: 10,
    });
    expect(withTask.runs.find((item) => item.id === taskId)).toMatchObject({
      kind: "task",
      status: "running",
      executionChannelId: channel.id,
    });
  });

  test("a new conversation made for the routine is named, and deleting the routine archives it", async () => {
    /*
     * #633, the orphan topic: the form's "A new conversation" makes a room FOR the routine. It
     * must be named after the routine, and when the routine is deleted the room must be archived —
     * not left live in the sidebar as an empty subject, and not deleted, because its transcript is
     * still history.
     */
    const owner = await createUser();
    const bot = await createBot(owner, "Weekly Desk");
    const app = appFor(owner, async () => ({ replyText: "ok" }), true);

    const created = await post(app, {
      agentId: bot,
      instruction: "Send the weekly report",
      title: "Weekly report",
      cron: "0 9 * * 1",
      timezone: "UTC",
      channelId: "new",
    });
    expect(created.status).toBe(201);
    const { routine } = (await created.json()) as { routine: ListedRoutine };
    expect(routine.channel.id).not.toBe("new");
    expect(routine.dedicatedChannel).toBeTrue();
    createdChannelIds.push(routine.channel.id);

    const [room] = await database
      .select({
        title: channels.title,
        archivedAt: channels.archivedAt,
        deletedAt: channels.deletedAt,
      })
      .from(channels)
      .where(eq(channels.id, routine.channel.id));
    expect(room?.title).toBe("Weekly report");
    expect(room?.archivedAt).toBeNull();
    expect(room?.deletedAt).toBeNull();

    const deleted = await app.request(
      `http://openbot.test/api/routines/${routine.id}`,
      { method: "DELETE" },
    );
    expect(deleted.status).toBe(204);
    expect(await listed(app)).toEqual([]);

    const [after] = await database
      .select({
        archivedAt: channels.archivedAt,
        deletedAt: channels.deletedAt,
      })
      .from(channels)
      .where(eq(channels.id, routine.channel.id));
    expect(after?.archivedAt).toBeInstanceOf(Date);
    expect(after?.deletedAt).toBeNull();
  });

  test("a refused new conversation is taken back with the refusal", async () => {
    const owner = await createUser();
    const bot = await createBot(owner, "Bad Schedule Desk");
    const app = appFor(owner, async () => ({ replyText: "ok" }), true);

    // Under the floor: the store refuses after the room was made.
    const refused = await post(app, {
      agentId: bot,
      instruction: "Too often",
      title: "Every minute",
      cron: "* * * * *",
      timezone: "UTC",
      channelId: "new",
    });
    expect(refused.status).toBe(400);

    // No live room survives the refusal. The row is soft-deleted, like every delete, so it is
    // found by the mark rather than by absence.
    const [litter] = await database
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          eq(channels.name, "Bad Schedule Desk"),
          isNotNull(channels.deletedAt),
        ),
      );
    expect(litter).toBeDefined();
    if (litter) createdChannelIds.push(litter.id);
    const live = await database
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(eq(channels.name, "Bad Schedule Desk"), isNull(channels.deletedAt)),
      );
    expect(live).toEqual([]);
  });

  test("Every hour reads back in words", async () => {
    const owner = await createUser();
    const bot = await createBot(owner, "Ticket Watch");
    const channel = await createChannel(owner, [bot]);
    const app = appFor(owner, async () => ({ replyText: "ok" }));
    const created = await post(app, {
      agentId: bot,
      instruction: "Check for new urgent tickets",
      cron: "0 * * * *",
      timezone: "UTC",
      channelId: channel.id,
    });
    expect(created.status).toBe(201);
    expect(
      ((await created.json()) as { routine: ListedRoutine }).routine.schedule,
    ).toBe("Every hour");
  });

  test("Every N weeks from an anchor is stored and read back in words", async () => {
    const owner = await createUser();
    const bot = await createBot(owner, "Report Desk");
    const channel = await createChannel(owner, [bot]);
    const app = appFor(owner, async () => ({ replyText: "ok" }));
    const created = await post(app, {
      agentId: bot,
      instruction: "Send the fortnightly report",
      cron: "0 9 * * 1",
      timezone: "America/Sao_Paulo",
      channelId: channel.id,
      everyNWeeks: 2,
      // The page sends the chosen start date at local midnight, in ISO.
      anchorAt: "2026-11-16T03:00:00.000Z",
    });
    expect(created.status).toBe(201);
    const { routine } = (await created.json()) as { routine: ListedRoutine };
    expect(routine.schedule).toContain("Every 2 weeks");
    const [stored] = await database
      .select({
        everyNWeeks: routines.everyNWeeks,
        anchorAt: routines.anchorAt,
      })
      .from(routines)
      .where(eq(routines.id, routine.id));
    expect(stored?.everyNWeeks).toBe(2);
    expect(stored?.anchorAt?.toISOString()).toBe("2026-11-16T03:00:00.000Z");
  });

  test("refuses in words a person can act on, and creates nothing", async () => {
    const owner = await createUser();
    const stranger = await createUser();
    const bot = await createBot(owner, "Lead Desk");
    const otherBot = await createBot(owner, "Inbox Helper");
    const channel = await createChannel(owner, [bot]);
    const elsewhere = await createChannel(owner, [otherBot]);
    const strangersChannel = await createChannel(stranger, [
      await createBot(stranger, "Their Bot"),
    ]);
    const app = appFor(owner, async () => ({ replyText: "ok" }));
    const valid = {
      agentId: bot,
      instruction: "Send me the new leads",
      cron: "0 9 * * *",
      timezone: "UTC",
      channelId: channel.id,
    };

    const refusals: [unknown, string][] = [
      [{ ...valid, channelId: undefined }, "Choose a conversation"],
      [{ ...valid, instruction: "  " }, "Say what the Bot should do."],
      [{ ...valid, agentId: "" }, "Choose a Bot for this routine."],
      [{ ...valid, cron: "*/5 * * * *" }, "at most every 15 minutes"],
      // A conversation the Bot is not in, and somebody else's conversation, read the same.
      [{ ...valid, channelId: elsewhere.id }, "This Bot isn't in that"],
      [{ ...valid, channelId: strangersChannel.id }, "This Bot isn't in that"],
      // The N-week pair: both or neither, 1–52, and an ISO date the route can hand to the store.
      [{ ...valid, everyNWeeks: 2 }, "precisa do intervalo e da âncora"],
      [
        { ...valid, anchorAt: "2026-11-16T00:00:00.000Z" },
        "precisa do intervalo e da âncora",
      ],
      [
        { ...valid, everyNWeeks: 0, anchorAt: "2026-11-16T00:00:00.000Z" },
        "de 1 a 52",
      ],
      [
        { ...valid, everyNWeeks: 53, anchorAt: "2026-11-16T00:00:00.000Z" },
        "de 1 a 52",
      ],
      [
        { ...valid, everyNWeeks: "2", anchorAt: "2026-11-16T00:00:00.000Z" },
        "de 1 a 52",
      ],
      [
        { ...valid, everyNWeeks: 2, anchorAt: "not-a-date" },
        "não é uma data válida",
      ],
      [{ ...valid, everyNWeeks: 2, anchorAt: 123 }, "não é uma data válida"],
    ];
    for (const [body, words] of refusals) {
      const response = await post(app, body);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toContain(
        words,
      );
    }
    expect(await listed(app)).toEqual([]);

    // And what one person creates, nobody else sees.
    expect((await post(app, valid)).status).toBe(201);
    const strangerApp = appFor(stranger, async () => ({ replyText: "ok" }));
    expect(await listed(strangerApp)).toEqual([]);
  });
});

describe("The Routines page's rows (#294)", () => {
  test("each row carries its last twelve firings newest first, and the schedule control's read", async () => {
    const owner = await createUser();
    const bot = await createBot(owner, "Row Desk");
    const channel = await createChannel(owner, [bot]);
    const app = appFor(owner, async () => ({ replyText: "ok" }));
    const created = await post(app, {
      agentId: bot,
      instruction: "Triage the inbox",
      title: "Morning triage",
      cron: "30 8 * * 1-5",
      timezone: "UTC",
      channelId: channel.id,
    });
    expect(created.status).toBe(201);
    const { routine } = (await created.json()) as { routine: ListedRoutine };

    // Fourteen firings, one a day, the oldest failed: the strip keeps the twelve newest.
    const day = 86_400_000;
    const base = Date.now() - 20 * day;
    for (let index = 0; index < 14; index += 1) {
      await database.insert(routineRuns).values({
        id: `${testPrefix}-run-${index}`,
        routineId: routine.id,
        startedAt: new Date(base + index * day),
        finishedAt: new Date(base + index * day + 41_000),
        status: index === 0 ? "failed" : "succeeded",
        source: "schedule",
      });
    }
    const rows = await listed(app);
    const row = rows.find((candidate) => candidate.id === routine.id) as
      | (ListedRoutine & {
          cron: string;
          cadence: { repeat: string; time: string } | null;
          recentRuns: { status: string | null; startedAt: string }[];
        })
      | undefined;
    expect(row?.cron).toBe("30 8 * * 1-5");
    expect(row?.cadence).toMatchObject({ repeat: "weekdays", time: "08:30" });
    expect(row?.recentRuns).toHaveLength(12);
    expect(row?.recentRuns[0]?.startedAt).toBe(
      new Date(base + 13 * day).toISOString(),
    );
    expect(row?.recentRuns.every((run) => run.status === "succeeded")).toBe(
      true,
    );

    // The control's write: one field, the next firing recomputed, the row answered.
    const changed = await app.request(
      `http://openbot.test/api/routines/${routine.id}/schedule`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cron: "0 10 * * 5" }),
      },
    );
    expect(changed.status).toBe(200);
    const after = ((await changed.json()) as { routine: typeof row }).routine;
    expect(after?.cron).toBe("0 10 * * 5");
    expect(after?.cadence).toMatchObject({ repeat: "weekly", time: "10:00" });

    // The floor still applies to this write.
    const tooOften = await app.request(
      `http://openbot.test/api/routines/${routine.id}/schedule`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cron: "* * * * *" }),
      },
    );
    expect(tooOften.status).toBe(400);
  });
});

describe("Editing a routine from the page", () => {
  test("changes the words and where it publishes, with the owner's same checks", async () => {
    const owner = await createUser();
    const bot = await createBot(owner, "Report Desk");
    const oldChannel = await createChannel(owner, [bot]);
    const newChannel = await createChannel(owner, [bot]);
    const app = appFor(owner, async () => ({ replyText: "ok" }), true);

    const created = await post(app, {
      agentId: bot,
      instruction: "Send the old report",
      title: "Old report",
      cron: "0 9 * * 1",
      timezone: "UTC",
      channelId: oldChannel.id,
    });
    const { routine } = (await created.json()) as { routine: ListedRoutine };

    const edited = await app.request(
      `http://openbot.test/api/routines/${routine.id}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          instruction: "Send the new report",
          title: "New report",
          channelId: newChannel.id,
        }),
      },
    );
    expect(edited.status).toBe(200);
    const body = (await edited.json()) as { routine: ListedRoutine };
    expect(body.routine).toMatchObject({
      id: routine.id,
      instruction: "Send the new report",
      title: "New report",
      channel: { id: newChannel.id },
    });
    expect((await listed(app))[0]).toMatchObject({
      instruction: "Send the new report",
      title: "New report",
      channel: { id: newChannel.id },
    });
  });

  test("a new dedicated conversation replaces and archives the old room", async () => {
    const owner = await createUser();
    const bot = await createBot(owner, "Weekly Desk");
    const app = appFor(owner, async () => ({ replyText: "ok" }), true);

    const created = await post(app, {
      agentId: bot,
      instruction: "Send the weekly report",
      title: "Weekly report",
      cron: "0 9 * * 1",
      timezone: "UTC",
      channelId: "new",
    });
    const { routine } = (await created.json()) as { routine: ListedRoutine };
    const oldRoom = routine.channel.id;
    createdChannelIds.push(oldRoom);

    const edited = await app.request(
      `http://openbot.test/api/routines/${routine.id}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: "new",
          instruction: "Send the weekly report, revised",
        }),
      },
    );
    expect(edited.status).toBe(200);
    const body = (await edited.json()) as { routine: ListedRoutine };
    const newRoom = body.routine.channel.id;
    expect(newRoom).not.toBe(oldRoom);
    createdChannelIds.push(newRoom);

    const [old] = await database
      .select({ archivedAt: channels.archivedAt })
      .from(channels)
      .where(eq(channels.id, oldRoom));
    const [fresh] = await database
      .select({ archivedAt: channels.archivedAt })
      .from(channels)
      .where(eq(channels.id, newRoom));
    expect(old?.archivedAt).toBeInstanceOf(Date);
    expect(fresh?.archivedAt).toBeNull();
  });

  test("another owner's routine reads as missing and is not changed", async () => {
    const owner = await createUser();
    const other = await createUser();
    const bot = await createBot(owner, "Private Desk");
    const channel = await createChannel(owner, [bot]);
    const app = appFor(owner, async () => ({ replyText: "ok" }), true);
    const otherApp = appFor(other, async () => ({ replyText: "ok" }), true);

    const created = await post(app, {
      agentId: bot,
      instruction: "Send the private report",
      cron: "0 9 * * 1",
      timezone: "UTC",
      channelId: channel.id,
    });
    const { routine } = (await created.json()) as { routine: ListedRoutine };

    const edited = await otherApp.request(
      `http://openbot.test/api/routines/${routine.id}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instruction: "Do something else" }),
      },
    );
    expect(edited.status).toBe(404);
    expect(await edited.json()).toEqual({
      error: "That routine does not exist.",
    });
    expect((await listed(app))[0]?.instruction).toBe("Send the private report");
  });
});
