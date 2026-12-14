import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createCalendarRoutes } from "../src/calendar/routes";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  boardItems,
  botTasks,
  channels,
  routineRuns,
  routines,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/*
 * The Calendar (#328).
 *
 * The three things this file holds together are the ones a calendar gets wrong: an occurrence in a
 * zone across a DST change, a run that started late for its scheduled minute, and a routine so
 * frequent that drawing each occurrence would bury the month.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);
const NOW = new Date("2026-03-06T12:00:00.000Z");

db("the Calendar", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono<{ Variables: AppVariables }>;
  let ownerId = "";
  let dailyAgent = "";
  let freqAgent = "";
  let pausedAgent = "";
  let taskAgent = "";
  let routineChannel = "";
  let taskChannel = "";

  const asOwner: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: ownerId,
      email: `${ownerId}@example.test`,
      role: "user",
    });
    await next();
  };

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    ownerId = `cal-owner-${suite}`;
    dailyAgent = `cal-daily-${suite}`;
    freqAgent = `cal-freq-${suite}`;
    pausedAgent = `cal-paused-${suite}`;
    taskAgent = `cal-task-${suite}`;
    await database
      .insert(users)
      .values({ id: ownerId, email: `${ownerId}@example.test`, name: "Ana" });
    await database.insert(agents).values([
      { id: dailyAgent, name: "Atlas", type: "built_in", configuration: {} },
      { id: freqAgent, name: "Pulse", type: "built_in", configuration: {} },
      { id: pausedAgent, name: "Night", type: "built_in", configuration: {} },
      { id: taskAgent, name: "Tasker", type: "built_in", configuration: {} },
    ]);
    await database.insert(agentProfiles).values([
      {
        agentId: dailyAgent,
        ownerUserId: ownerId,
        title: "Atlas",
        roleDescription: "Assist",
        avatarSeed: "seed-atlas",
        avatarUpdatedAt: new Date("2026-02-01T10:00:00Z"),
        visibility: "private",
      },
      {
        agentId: freqAgent,
        ownerUserId: ownerId,
        title: "Pulse",
        roleDescription: "Assist",
        avatarSeed: "seed-pulse",
        visibility: "private",
      },
      {
        agentId: pausedAgent,
        ownerUserId: ownerId,
        title: "Night",
        roleDescription: "Assist",
        avatarSeed: "seed-night",
        visibility: "private",
      },
      {
        agentId: taskAgent,
        ownerUserId: ownerId,
        title: "Tasker",
        roleDescription: "Assist",
        avatarSeed: "seed-task",
        visibility: "private",
      },
    ]);
    routineChannel = `cal-routine-channel-${suite}`;
    taskChannel = `cal-task-channel-${suite}`;
    await database.insert(channels).values([
      {
        id: routineChannel,
        name: "Routines",
        description: "Where routines post.",
      },
      { id: taskChannel, name: "Tasks", description: "Where tasks live." },
    ]);

    await database.insert(routines).values([
      {
        id: `cal-daily-routine-${suite}`,
        ownerUserId: ownerId,
        agentId: dailyAgent,
        channelId: routineChannel,
        instruction: "Send the morning briefing.",
        title: "Morning briefing",
        cron: "0 9 * * *",
        timezone: "America/New_York",
        enabled: true,
        nextRunAt: NOW,
      },
      {
        id: `cal-freq-routine-${suite}`,
        ownerUserId: ownerId,
        agentId: freqAgent,
        channelId: routineChannel,
        instruction: "Check the queue.",
        title: "Heartbeat",
        cron: "*/5 * * * *",
        timezone: "UTC",
        enabled: true,
        nextRunAt: NOW,
      },
      {
        id: `cal-paused-routine-${suite}`,
        ownerUserId: ownerId,
        agentId: pausedAgent,
        channelId: routineChannel,
        instruction: "Close the day.",
        title: "Evening check",
        cron: "0 18 * * *",
        timezone: "UTC",
        enabled: false,
        nextRunAt: NOW,
      },
    ]);

    await database.insert(routineRuns).values([
      {
        id: `cal-run-succeeded-${suite}`,
        routineId: `cal-daily-routine-${suite}`,
        startedAt: new Date("2026-03-02T14:10:00Z"),
        scheduledFor: new Date("2026-03-02T14:00:00Z"),
        finishedAt: new Date("2026-03-02T14:20:00Z"),
        status: "succeeded",
        summary: "Briefing sent.",
        source: "schedule",
      },
      {
        id: `cal-run-waiting-${suite}`,
        routineId: `cal-daily-routine-${suite}`,
        startedAt: new Date("2026-03-03T14:00:00Z"),
        scheduledFor: new Date("2026-03-03T14:00:00Z"),
        finishedAt: new Date("2026-03-03T14:05:00Z"),
        status: "waiting",
        summary: "Waiting for your approval.",
        source: "schedule",
      },
    ]);

    await database.insert(botTasks).values({
      id: `cal-task-${suite}`,
      ownerUserId: ownerId,
      agentId: taskAgent,
      channelId: taskChannel,
      title: "Send proposal",
      origin: "board",
    });
    await database.insert(boardItems).values([
      {
        id: `cal-card-task-${suite}`,
        ownerUserId: ownerId,
        title: "Send proposal",
        createdByKind: "person",
        createdById: ownerId,
        status: "in_progress",
        dueOn: "2026-03-05",
        position: 0,
        taskId: `cal-task-${suite}`,
        assigneeKind: "agent",
        assigneeId: taskAgent,
      },
      {
        id: `cal-card-open-${suite}`,
        ownerUserId: ownerId,
        title: "Review contract",
        createdByKind: "person",
        createdById: ownerId,
        status: "todo",
        dueOn: "2026-03-06",
        position: 1,
        assigneeKind: "agent",
        assigneeId: taskAgent,
      },
      {
        id: `cal-card-person-${suite}`,
        ownerUserId: ownerId,
        title: "Personal errand",
        createdByKind: "person",
        createdById: ownerId,
        status: "todo",
        dueOn: "2026-03-07",
        position: 2,
      },
    ]);

    app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/calendar",
      createCalendarRoutes({
        database,
        requireUser: asOwner,
        now: () => NOW,
        company: async () => false,
      }),
    );
  });

  afterAll(async () => {
    await database
      .delete(boardItems)
      .where(eq(boardItems.ownerUserId, ownerId));
    await database.delete(botTasks).where(eq(botTasks.ownerUserId, ownerId));
    await database.delete(routines).where(eq(routines.ownerUserId, ownerId));
    await database
      .delete(channels)
      .where(inArray(channels.id, [routineChannel, taskChannel]));
    await database.delete(users).where(eq(users.id, ownerId));
    await database
      .delete(agents)
      .where(
        inArray(agents.id, [dailyAgent, freqAgent, pausedAgent, taskAgent]),
      );
    await database.$client.close();
  });

  const get = async (query: string) => {
    const response = await app.request(`/api/calendar?${query}`);
    return {
      response,
      body: (await response.json()) as Record<string, unknown>,
    };
  };

  test("future occurrences keep the routine zone across DST", async () => {
    const { response, body } = await get(
      `from=2026-03-07T00:00:00.000Z&to=2026-03-09T00:00:00.000Z&agentId=${dailyAgent}`,
    );
    expect(response.status).toBe(200);
    const items = body.items as Array<{
      id: string;
      kind: string;
      start: string;
      paused: boolean;
      routine: { timezone: string; schedule: string };
      agent: {
        id: string;
        name: string;
        avatarSeed: string;
        avatarImageUrl: string | null;
      };
    }>;
    expect(items.map((item) => item.kind)).toEqual(["routine", "routine"]);
    expect(items.map((item) => item.start)).toEqual([
      "2026-03-07T14:00:00.000Z",
      "2026-03-08T13:00:00.000Z",
    ]);
    expect(items[0]?.routine.timezone).toBe("America/New_York");
    expect(items[0]?.routine.schedule).toBe("Every day at 09:00");
    expect(items[0]?.paused).toBe(false);
    expect(items[0]?.estimatedMinutes).toBe(10);
    expect(items[0]?.end).toBe("2026-03-07T14:10:00.000Z");
    expect(items[0]?.agent).toMatchObject({
      id: dailyAgent,
      name: "Atlas",
      avatarSeed: "seed-atlas",
    });
    expect(items[0]?.agent.avatarImageUrl).toContain("/api/agents/");
    expect(body.window).toMatchObject({
      from: "2026-03-07T00:00:00.000Z",
      to: "2026-03-09T00:00:00.000Z",
      timezone: "UTC",
    });
  });

  test("a month of a daily routine has one item per day, not one per scan", async () => {
    const { body } = await get(
      `from=2026-03-07T00:00:00.000Z&to=2026-04-07T00:00:00.000Z&agentId=${dailyAgent}`,
    );
    const items = body.items as Array<{ kind: string; start: string }>;
    expect(items).toHaveLength(31);
    expect(items.every((item) => item.kind === "routine")).toBe(true);
    expect(items[0]?.start).toBe("2026-03-07T14:00:00.000Z");
    expect(items.at(-1)?.start).toBe("2026-04-06T13:00:00.000Z");
  });

  test("a past run uses its scheduled minute, state, duration and link", async () => {
    const { body } = await get(
      `from=2026-03-01T00:00:00.000Z&to=2026-03-04T00:00:00.000Z&agentId=${dailyAgent}`,
    );
    const runs = (body.items as Array<Record<string, unknown>>).filter(
      (item) => item.kind === "run",
    );
    expect(runs).toHaveLength(2);
    expect(runs.map((run) => run.status)).toEqual(["succeeded", "waiting"]);
    expect(runs[0]?.start).toBe("2026-03-02T14:00:00.000Z");
    expect(runs[0]?.end).toBe("2026-03-02T14:20:00.000Z");
    expect(runs[0]?.durationMinutes).toBe(10);
    expect(String(runs[0]?.href)).toContain(`/channel/${routineChannel}`);
    expect(String(runs[0]?.href)).toContain("run=cal-run-succeeded-");
    expect(runs[0]?.lastRun).toMatchObject({ status: "waiting" });
  });

  test("a five-minute routine is one summary instead of sixty blocks", async () => {
    const { body } = await get(
      `from=2026-03-06T12:00:00.000Z&to=2026-03-06T17:00:00.000Z&agentId=${freqAgent}`,
    );
    const items = body.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "routine",
      summary: true,
      occurrenceCount: 61,
      recurrence: { everyMinutes: 5 },
      start: "2026-03-06T12:00:00.000Z",
      paused: false,
    });
  });

  test("task due dates are all-day items with the agent that owns them", async () => {
    const { body } = await get(
      `from=2026-03-05T00:00:00.000Z&to=2026-03-08T23:59:59.000Z&timezone=America/Sao_Paulo&agentId=${taskAgent}`,
    );
    const tasks = (body.items as Array<Record<string, unknown>>).filter(
      (item) => item.kind === "task",
    );
    expect(tasks).toHaveLength(2);
    expect(tasks.map((task) => task.date)).toEqual([
      "2026-03-05",
      "2026-03-06",
    ]);
    expect(tasks[0]?.allDay).toBe(true);
    expect(tasks[0]?.start).toBeNull();
    expect(tasks[0]?.status).toBe("in_progress");
    expect(tasks[0]?.task).toMatchObject({
      boardItemId: `cal-card-task-${suite}`,
      status: "in_progress",
    });
    expect(tasks[1]?.task).toMatchObject({
      boardItemId: `cal-card-open-${suite}`,
      id: null,
    });
    expect((tasks[0]?.agent as { name: string } | undefined)?.name).toBe(
      "Tasker",
    );
    // A person's own card with no agent is not work the Calendar draws for an agent.
    expect(JSON.stringify(body)).not.toContain("Personal errand");
  });

  test("a paused routine still appears, marked paused", async () => {
    const { body } = await get(
      `from=2026-03-07T00:00:00.000Z&to=2026-03-08T00:00:00.000Z&agentId=${pausedAgent}`,
    );
    const items = body.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "routine",
      paused: true,
      start: "2026-03-07T18:00:00.000Z",
    });
  });

  test("refuses an invalid or oversized window and a bad timezone", async () => {
    const missing = await get("from=2026-03-01T00:00:00.000Z");
    expect(missing.response.status).toBe(400);
    expect(missing.body).toMatchObject({
      error: { code: "calendar.invalid_window" },
    });

    const large = await get(
      "from=2026-01-01T00:00:00.000Z&to=2026-06-01T00:00:00.000Z",
    );
    expect(large.response.status).toBe(400);
    expect(large.body).toMatchObject({
      error: { code: "calendar.window_too_large" },
    });

    const zone = await get(
      "from=2026-03-01T00:00:00.000Z&to=2026-03-02T00:00:00.000Z&timezone=Mars/Olympus",
    );
    expect(zone.response.status).toBe(400);
    expect(zone.body).toMatchObject({
      error: { code: "calendar.invalid_timezone" },
    });
  });
});
