import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createRoutineRoutes } from "../src/routines/routes";
import { cadenceOf, ScheduleRefusedError } from "../src/routines/schedule";
import {
  RoutineNotFoundError,
  RoutineRefusedError,
  type RoutineStore,
  type RoutineSummary,
} from "../src/routines/store";

const actor = {
  id: "user-1",
  email: "member@openbot.test",
  role: "user",
} as const;

function summary(overrides: Partial<RoutineSummary> = {}): RoutineSummary {
  return {
    id: "routine-1",
    agentId: "agent-1",
    instruction: "Post the weather every weekday morning.",
    title: null,
    schedule: "Weekdays at 09:00",
    cron: "0 9 * * 1-5",
    everyNWeeks: null,
    timezone: "UTC",
    enabled: true,
    nextRunAt: new Date("2026-08-27T09:00:00.000Z"),
    channelId: "channel-1",
    dedicatedChannel: false,
    channelName: "Assistant channel",
    channelTitle: "Standup notes",
    channelDeleted: false,
    lastRun: {
      status: "succeeded",
      finishedAt: new Date("2026-08-26T09:00:00.000Z"),
      summary: "The weather is sunny.",
    },
    recentRuns: [
      {
        status: "succeeded",
        startedAt: new Date("2026-08-26T09:00:00.000Z"),
        finishedAt: new Date("2026-08-26T09:00:41.000Z"),
        summary: "The weather is sunny.",
      },
      {
        status: "failed",
        startedAt: new Date("2026-08-25T09:00:00.000Z"),
        finishedAt: new Date("2026-08-25T09:00:05.000Z"),
        summary: "The forecast provider refused.",
      },
    ],
    ...overrides,
  };
}

type StoreCall = [method: keyof RoutineStore, ...arguments_: unknown[]];

function fakeStore(
  overrides: Partial<RoutineStore> = {},
): RoutineStore & { calls: StoreCall[] } {
  const calls: StoreCall[] = [];
  const base: RoutineStore = {
    async create() {
      throw new Error("not used by these tests");
    },
    async conversationFor() {
      throw new Error("not used by these tests");
    },
    async linkGoal() {
      throw new Error("not used by these tests");
    },
    async startManualRun() {
      throw new Error("not used by these tests");
    },
    async listRuns() {
      throw new Error("not used by these tests");
    },
    async reapAbandonedRuns() {
      throw new Error("not used by these tests");
    },
    async markUnschedulable() {
      throw new Error("not used by these tests");
    },
    async listFor(ownerUserId) {
      calls.push(["listFor", ownerUserId]);
      return [summary()];
    },
    async update() {
      throw new Error("not used by these tests");
    },
    async remove(ownerUserId, id) {
      calls.push(["remove", ownerUserId, id]);
    },
    async setEnabled(ownerUserId, id, enabled) {
      calls.push(["setEnabled", ownerUserId, id, enabled]);
    },
    async dueRoutines() {
      return [];
    },
    async recordSweep() {},
    async lastSweptAt() {
      return new Date();
    },
    async advanceNextRun() {
      return false;
    },
    async insertRun() {
      return { runId: "routine_run-1" };
    },
    async runContext() {
      return null;
    },
    async routineForFiring() {
      return null;
    },
    async finishRun() {},
    async consecutiveFailures() {
      return 0;
    },
  };

  return Object.assign(base, overrides, { calls });
}

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", actor);
  await next();
};

const denied: MiddlewareHandler<{ Variables: AppVariables }> = (context) =>
  Promise.resolve(context.json({ error: "denied" }, 401));

function appFor(
  store: RoutineStore,
  middleware: MiddlewareHandler<{ Variables: AppVariables }> = requireUser,
  options: Parameters<typeof createRoutineRoutes>[2] = {},
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/", createRoutineRoutes(store, middleware, options));
  return app;
}

async function json(response: Response) {
  return response.json();
}

describe("GET /:id/runs", () => {
  test("each firing carries the conversation it ran in, and the summary beside it (#545)", async () => {
    /*
     * #327 gives every firing an archived conversation of its own and records it on the run row.
     * The page's "Open conversation" needs that id: the routine's own channel is where the run
     * reports, not where its words and answer are, which is the P3 half of the dogfood report.
     */
    const store = fakeStore({
      async listRuns(ownerUserId, id) {
        expect(ownerUserId).toBe(actor.id);
        expect(id).toBe("routine-1");
        return [
          {
            id: "run-2",
            status: "succeeded",
            startedAt: new Date("2026-11-28T12:00:00.000Z"),
            finishedAt: new Date("2026-11-28T12:00:06.000Z"),
            error: null,
            summary: "DOGFOOD: DOGFOOD-ROTINA-OK",
            source: "run_now",
            executionChannelId: "exec-2",
          },
          {
            id: "run-1",
            status: null,
            startedAt: new Date("2026-11-28T11:00:00.000Z"),
            finishedAt: null,
            error: null,
            summary: null,
            source: "schedule",
            // A run that never opened its own conversation says so instead of inventing one.
            executionChannelId: null,
          },
        ];
      },
    });
    const response = await appFor(store).request(
      "http://openbot.test/routine-1/runs",
    );

    expect(response.status).toBe(200);
    const body = (await json(response)) as {
      runs: Array<Record<string, unknown>>;
    };
    expect(body.runs.map((run) => run.executionChannelId)).toEqual([
      "exec-2",
      null,
    ]);
    // A run still in flight reads as running, as the page expects.
    expect(body.runs[1]?.status).toBe("running");
  });
});

describe("GET /:id/runs failure details", () => {
  test("carries the reason and the JSON connect prompt the History parses", async () => {
    const error =
      '[connect-app]{"serverId":"github","title":"GitHub","reason":"reconnect"} ' +
      "The GitHub connection needs to be made again.";
    const store = fakeStore({
      async listRuns() {
        return [
          {
            id: "run-1",
            status: "failed",
            startedAt: new Date("2026-12-04T10:00:00.000Z"),
            finishedAt: new Date("2026-12-04T10:00:18.000Z"),
            error,
            summary: "The GitHub connection needs to be made again.",
            source: "schedule",
            executionChannelId: "exec-1",
          },
        ];
      },
    });
    const response = await appFor(store).request(
      "http://openbot.test/routine-1/runs",
    );

    expect(response.status).toBe(200);
    const body = (await json(response)) as {
      runs: { error: string; summary: string }[];
    };
    expect(body.runs[0]).toMatchObject({
      error,
      summary: body.runs[0]?.summary,
    });
    expect(body.runs[0]?.error).toContain("[connect-app]");
  });
});

describe("GET /", () => {
  test("lists the caller's own routines as words, not cron", async () => {
    const store = fakeStore();
    const response = await appFor(store).request("http://openbot.test/");

    expect(response.status).toBe(200);
    const body = (await json(response)) as Record<string, unknown>;
    expect({ routines: body.routines }).toEqual({
      routines: [
        {
          id: "routine-1",
          agentId: "agent-1",
          schedule: "Weekdays at 09:00",
          cron: "0 9 * * 1-5",
          cadence: { repeat: "weekdays", time: "09:00", weekday: 1 },
          timezone: "UTC",
          instruction: "Post the weather every weekday morning.",
          title: null,
          channel: {
            id: "channel-1",
            name: "Assistant channel",
            title: "Standup notes",
            gone: false,
          },
          dedicatedChannel: false,
          enabled: true,
          nextRunAt: "2026-08-27T09:00:00.000Z",
          lastRun: {
            status: "succeeded",
            at: "2026-08-26T09:00:00.000Z",
            summary: "The weather is sunny.",
          },
          recentRuns: [
            {
              status: "succeeded",
              startedAt: "2026-08-26T09:00:00.000Z",
              finishedAt: "2026-08-26T09:00:41.000Z",
              summary: "The weather is sunny.",
            },
            {
              status: "failed",
              startedAt: "2026-08-25T09:00:00.000Z",
              finishedAt: "2026-08-25T09:00:05.000Z",
              summary: "The forecast provider refused.",
            },
          ],
        },
      ],
    });
    expect(store.calls).toEqual([["listFor", actor.id]]);
  });

  test("marks the routine's own room, and only it, as dedicated", async () => {
    const store = fakeStore({
      listFor: async () => [
        summary({ id: "routine-own", dedicatedChannel: true }),
        summary({ id: "routine-main", dedicatedChannel: false }),
      ],
    });
    const response = await appFor(store).request("http://openbot.test/");
    const body = (await json(response)) as {
      routines: { id: string; dedicatedChannel: boolean }[];
    };
    expect(
      body.routines.map((routine) => [routine.id, routine.dedicatedChannel]),
    ).toEqual([
      ["routine-own", true],
      ["routine-main", false],
    ]);
  });

  test("carries no lastRun when the routine has never fired", async () => {
    const store = fakeStore({
      listFor: async () => [summary({ lastRun: null })],
    });
    const response = await appFor(store).request("http://openbot.test/");

    expect((await json(response)).routines[0].lastRun).toBeNull();
  });

  test("an open run stays an object with a null status, never collapsed to null", async () => {
    const store = fakeStore({
      listFor: async () => [
        summary({ lastRun: { status: null, finishedAt: null, summary: null } }),
      ],
    });
    const response = await appFor(store).request("http://openbot.test/");

    expect((await json(response)).routines[0].lastRun).toEqual({
      status: null,
      at: null,
      summary: null,
    });
  });

  test("a channel with no name and gone reads as gone with a null name", async () => {
    const store = fakeStore({
      listFor: async () => [
        summary({
          channelName: null,
          channelTitle: null,
          channelDeleted: true,
        }),
      ],
    });
    const response = await appFor(store).request("http://openbot.test/");

    expect((await json(response)).routines[0].channel).toEqual({
      id: "channel-1",
      name: null,
      title: null,
      gone: true,
    });
  });

  test("the schedule is words for reading and a cadence for the control; the cron is display only", async () => {
    const store = fakeStore();
    const response = await appFor(store).request("http://openbot.test/");
    const body = await json(response);

    expect(body.routines[0].schedule).toBe("Weekdays at 09:00");
    // The page never parses the expression: the server reads it into a cadence, and the cron
    // travels only to be shown under the schedule control (#294).
    expect(body.routines[0].cadence).toEqual({
      repeat: "weekdays",
      time: "09:00",
      weekday: 1,
    });
    expect(body.routines[0].cron).toBe("0 9 * * 1-5");
  });

  test("refuses without a session, before the store is asked", async () => {
    const store = fakeStore();
    const response = await appFor(store, denied).request(
      "http://openbot.test/",
    );

    expect(response.status).toBe(401);
    expect(store.calls).toEqual([]);
  });
});

describe("PUT /:id/enabled", () => {
  test("switches a routine on or off through the authenticated actor", async () => {
    const store = fakeStore();
    const response = await appFor(store).request(
      "http://openbot.test/routine-1/enabled",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      },
    );

    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ enabled: false });
    expect(store.calls).toEqual([["setEnabled", actor.id, "routine-1", false]]);
  });

  test.each([
    ["{", "enabled must be true or false."],
    [JSON.stringify({}), "enabled must be true or false."],
    [JSON.stringify({ enabled: "yes" }), "enabled must be true or false."],
    [JSON.stringify({ enabled: 1 }), "enabled must be true or false."],
  ])("rejects a malformed body: %p", async (body, error) => {
    const store = fakeStore();
    const response = await appFor(store).request(
      "http://openbot.test/routine-1/enabled",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body,
      },
    );

    expect(response.status).toBe(400);
    expect(await json(response)).toEqual({ error });
    expect(store.calls).toEqual([]);
  });

  test("another owner's routine reads exactly like one that does not exist", async () => {
    const store = fakeStore({
      setEnabled: async () => {
        throw new RoutineNotFoundError();
      },
    });
    const missingStore = fakeStore({
      setEnabled: async () => {
        throw new RoutineNotFoundError();
      },
    });

    const notMine = await appFor(store).request(
      "http://openbot.test/somebody-elses-routine/enabled",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      },
    );
    const missing = await appFor(missingStore).request(
      "http://openbot.test/no-such-routine/enabled",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      },
    );

    expect(notMine.status).toBe(404);
    expect(missing.status).toBe(404);
    const notMineBody = await json(notMine);
    expect(notMineBody).toEqual(await json(missing));
    expect(notMineBody).toEqual({ error: "That routine does not exist." });
  });

  test("carries a store refusal's sentence verbatim as a 400", async () => {
    const store = fakeStore({
      setEnabled: async () => {
        throw new RoutineRefusedError(
          "You already have 20 routines switched on. Switch one off before adding another.",
        );
      },
    });
    const response = await appFor(store).request(
      "http://openbot.test/routine-1/enabled",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      },
    );

    expect(response.status).toBe(400);
    expect(await json(response)).toEqual({
      error:
        "You already have 20 routines switched on. Switch one off before adding another.",
    });
  });

  test("refuses without a session, before the store is asked", async () => {
    const store = fakeStore();
    const response = await appFor(store, denied).request(
      "http://openbot.test/routine-1/enabled",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      },
    );

    expect(response.status).toBe(401);
    expect(store.calls).toEqual([]);
  });
});

describe("DELETE /:id", () => {
  test("stops a routine through the authenticated actor", async () => {
    const store = fakeStore();
    const response = await appFor(store).request(
      "http://openbot.test/routine-1",
      { method: "DELETE" },
    );

    expect(response.status).toBe(204);
    expect(store.calls).toEqual([["remove", actor.id, "routine-1"]]);
  });

  test("another owner's routine reads exactly like one that does not exist", async () => {
    const notMineStore = fakeStore({
      remove: async () => {
        throw new RoutineNotFoundError();
      },
    });
    const missingStore = fakeStore({
      remove: async () => {
        throw new RoutineNotFoundError();
      },
    });

    const notMine = await appFor(notMineStore).request(
      "http://openbot.test/somebody-elses-routine",
      { method: "DELETE" },
    );
    const missing = await appFor(missingStore).request(
      "http://openbot.test/no-such-routine",
      { method: "DELETE" },
    );

    expect(notMine.status).toBe(404);
    expect(missing.status).toBe(404);
    const notMineBody = await json(notMine);
    expect(notMineBody).toEqual(await json(missing));
    expect(notMineBody).toEqual({ error: "That routine does not exist." });
  });

  test("refuses without a session, before the store is asked", async () => {
    const store = fakeStore();
    const response = await appFor(store, denied).request(
      "http://openbot.test/routine-1",
      { method: "DELETE" },
    );

    expect(response.status).toBe(401);
    expect(store.calls).toEqual([]);
  });
});

describe("PUT /:id/schedule", () => {
  test("changes only the expression, through the store's own update, and answers the row", async () => {
    const updates: unknown[][] = [];
    const store = fakeStore({
      update: async (...args) => {
        updates.push(args);
        return {} as never;
      },
    });
    const response = await appFor(store).request(
      "http://openbot.test/routine-1/schedule",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cron: "30 8 * * 1" }),
      },
    );
    expect(response.status).toBe(200);
    expect(updates).toEqual([
      [
        actor.id,
        "routine-1",
        { cron: "30 8 * * 1", everyNWeeks: null, anchorAt: null },
      ],
    ]);
    expect((await json(response)).routine.id).toBe("routine-1");
  });

  test("an empty expression is a 400 and touches nothing", async () => {
    const store = fakeStore({
      update: async () => {
        throw new Error("must not be called");
      },
    });
    const response = await appFor(store).request(
      "http://openbot.test/routine-1/schedule",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cron: "  " }),
      },
    );
    expect(response.status).toBe(400);
  });

  test("a schedule the floor refuses reaches the page as its own sentence", async () => {
    const store = fakeStore({
      update: async () => {
        throw new ScheduleRefusedError(
          "Routines can run at most every 15 minutes.",
        );
      },
    });
    const response = await appFor(store).request(
      "http://openbot.test/routine-1/schedule",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cron: "* * * * *" }),
      },
    );
    expect(response.status).toBe(400);
    expect((await json(response)).error).toContain("15 minutes");
  });

  test("somebody else's routine is a 404", async () => {
    const store = fakeStore({
      update: async () => {
        throw new RoutineNotFoundError();
      },
    });
    const response = await appFor(store).request(
      "http://openbot.test/other/schedule",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cron: "0 9 * * *" }),
      },
    );
    expect(response.status).toBe(404);
  });
});

describe("cadenceOf", () => {
  test("reads the four shapes the page edits, and nothing else", () => {
    expect(cadenceOf("0 9 * * 1-5", null)).toEqual({
      repeat: "weekdays",
      time: "09:00",
      weekday: 1,
    });
    expect(cadenceOf("5 14 * * *", null)).toEqual({
      repeat: "daily",
      time: "14:05",
      weekday: 1,
    });
    expect(cadenceOf("30 8 * * 4", null)).toEqual({
      repeat: "weekly",
      time: "08:30",
      weekday: 4,
    });
    expect(cadenceOf("10 * * * *", null)).toEqual({
      repeat: "hourly",
      time: "00:10",
      weekday: 1,
    });
    expect(cadenceOf("0 9 1 * *", null)).toBeNull();
    expect(cadenceOf("0 9 * * 1,3", null)).toBeNull();
    expect(cadenceOf("*/20 * * * *", null)).toBeNull();
    expect(cadenceOf("0 9 * * 1", 2)).toBeNull();
  });
});

describe("PUT /:id", () => {
  function editableStore(
    overrides: Partial<RoutineStore> = {},
    initial: Partial<RoutineSummary> = {},
  ) {
    const store = fakeStore({
      listFor: async () => [summary(initial)],
      update: async (ownerUserId, id, patch) => {
        store.calls.push(["update", ownerUserId, id, patch]);
        return {} as never;
      },
      ...overrides,
    });
    return store;
  }

  function channels() {
    const calls: unknown[] = [];
    const value = {
      async create(...args: unknown[]) {
        calls.push(["create", ...args]);
        return { id: "channel-new" };
      },
      async softDelete(...args: unknown[]) {
        calls.push(["softDelete", ...args]);
      },
      async archive(...args: unknown[]) {
        calls.push(["archive", ...args]);
      },
      async direct() {
        return { id: "channel-direct" };
      },
    };
    return { calls, value: value as never };
  }

  test("edits the instruction, the title and where it publishes", async () => {
    const store = editableStore();
    const channel = channels();
    const response = await appFor(store, requireUser, {
      channels: channel.value,
    }).request("http://openbot.test/routine-1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        instruction: "Send the new report.",
        title: "Weekly report",
        channelId: "channel-2",
      }),
    });

    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({
      routine: { id: "routine-1" },
    });
    expect(store.calls.at(-1)).toEqual([
      "update",
      actor.id,
      "routine-1",
      {
        instruction: "Send the new report.",
        title: "Weekly report",
        channelId: "channel-2",
        dedicatedChannel: false,
      },
    ]);
    expect(channel.calls).toEqual([]);
  });

  test("a null title clears the name", async () => {
    const store = editableStore();
    const response = await appFor(store).request(
      "http://openbot.test/routine-1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: null }),
      },
    );

    expect(response.status).toBe(200);
    expect(store.calls.at(-1)?.[3]).toEqual({ title: "" });
  });

  test("a new dedicated conversation is created and the old one is archived", async () => {
    const store = editableStore(
      {},
      {
        channelId: "channel-old",
        dedicatedChannel: true,
      },
    );
    const channel = channels();
    const response = await appFor(store, requireUser, {
      channels: channel.value,
    }).request("http://openbot.test/routine-1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelId: "new", title: "Weekly report" }),
    });

    expect(response.status).toBe(200);
    expect(store.calls.at(-1)?.[3]).toMatchObject({
      channelId: "channel-new",
      dedicatedChannel: true,
    });
    expect(channel.calls[0]?.[0]).toBe("create");
    expect(channel.calls[1]).toEqual(["archive", actor, "channel-old"]);
  });

  test("choosing an existing conversation clears the dedicated mark and archives the old room", async () => {
    const store = editableStore(
      {},
      {
        channelId: "channel-old",
        dedicatedChannel: true,
      },
    );
    const channel = channels();
    const response = await appFor(store, requireUser, {
      channels: channel.value,
    }).request("http://openbot.test/routine-1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelId: "channel-2" }),
    });

    expect(response.status).toBe(200);
    expect(store.calls.at(-1)?.[3]).toEqual({
      channelId: "channel-2",
      dedicatedChannel: false,
    });
    expect(channel.calls).toEqual([["archive", actor, "channel-old"]]);
  });

  test("rechoosing the same dedicated conversation keeps it", async () => {
    const store = editableStore(
      {},
      {
        channelId: "channel-old",
        dedicatedChannel: true,
      },
    );
    await appFor(store).request("http://openbot.test/routine-1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelId: "channel-old" }),
    });

    expect(store.calls.at(-1)?.[3]).toEqual({
      channelId: "channel-old",
      dedicatedChannel: true,
    });
  });

  test("a routine that is not this owner's is a 404 and is not changed", async () => {
    const store = fakeStore({
      listFor: async () => [],
      update: async () => {
        throw new Error("must not be called");
      },
    });
    const response = await appFor(store).request(
      "http://openbot.test/somebody-elses-routine",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instruction: "Do it." }),
      },
    );

    expect(response.status).toBe(404);
    expect(await json(response)).toEqual({
      error: "That routine does not exist.",
    });
    expect(store.calls).toEqual([]);
  });

  test.each([
    [JSON.stringify({}), "Say what to change."],
    [JSON.stringify({ instruction: 1 }), "Say what the Bot should do."],
    [JSON.stringify({ title: 1 }), "The name must be text."],
    [
      JSON.stringify({ channelId: "" }),
      "Choose a conversation for it to post in.",
    ],
    ["{", "Say what to change."],
  ])("rejects a malformed body: %p", async (body, error) => {
    const store = editableStore();
    const response = await appFor(store).request(
      "http://openbot.test/routine-1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body,
      },
    );

    expect(response.status).toBe(400);
    expect(await json(response)).toEqual({ error });
    expect(store.calls).toEqual([]);
  });

  test("a store refusal is carried verbatim, and a room created in the attempt is archived", async () => {
    const store = editableStore({
      update: async () => {
        throw new RoutineRefusedError("Say what the Bot should do.");
      },
    });
    const channel = channels();
    const response = await appFor(store, requireUser, {
      channels: channel.value,
    }).request("http://openbot.test/routine-1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelId: "new" }),
    });

    expect(response.status).toBe(400);
    expect(await json(response)).toEqual({
      error: "Say what the Bot should do.",
    });
    expect(channel.calls).toEqual([
      [
        "create",
        actor,
        ["agent-1"],
        undefined,
        null,
        "Post the weather every weekday morning.",
        false,
      ],
      ["softDelete", actor, "channel-new"],
    ]);
  });
});
