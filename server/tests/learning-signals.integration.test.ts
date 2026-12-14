import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  learningSignals,
  users,
} from "../src/db/schema";
import { readRunEvidence } from "../src/learning/run-evidence";
import {
  checkedSignal,
  createLearningSignals,
  LearningSignalRefused,
  SIGNAL_RETENTION_DAYS,
} from "../src/learning/signals";
import { LOCAL_PERSISTENCE_DDL } from "../src/persistence/schema";
import { createUserPreferencesStore } from "../src/user-preferences";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * The person's side of a run (§ LEARN-LOOP, #115, fatia 1).
 *
 * WHAT IS UNDER TEST IS THE PRIVACY AND THE SCOPE, not the storage: that nothing is written for
 * somebody who did not opt in, that an administrator cannot opt in for them, that the window is 30
 * days, that deleting a conversation takes its evidence in the same commit, that "forget what you
 * learned about me" removes it, and that one person never reads another's — neither their signals nor
 * their runs.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const preferences = createUserPreferencesStore(database);
const learning = createLearningSignals({ database, preferences });
const profiles = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);

const suite = randomUUID();
const alice = `learn-a-${suite}`;
const bob = `learn-b-${suite}`;
const bot = `learn-bot-${suite}`;
const people: string[] = [];
const bots: string[] = [];

async function person(id: string): Promise<void> {
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: id })
    .onConflictDoNothing();
  if (!people.includes(id)) people.push(id);
}

async function makeBot(id: string, owner: string): Promise<void> {
  await database
    .insert(agents)
    .values({ id, name: id, type: "remote_ag_ui", configuration: {} })
    .onConflictDoNothing();
  if (!bots.includes(id)) bots.push(id);
  await profiles
    .create?.(owner, { id, name: id, title: "", roleDescription: "" } as never)
    .catch(() => undefined);
}

const signal = (owner: string, overrides: Record<string, unknown> = {}) => ({
  ownerUserId: owner,
  botId: bot,
  threadId: `thread-${suite}`,
  runId: `run-${randomUUID()}`,
  kind: "deny" as const,
  subject: "tool:send_email",
  ...overrides,
});

afterAll(async () => {
  await database
    .delete(learningSignals)
    .where(inArray(learningSignals.ownerUserId, people));
  await database.delete(users).where(inArray(users.id, people));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.$client.close();
});

describe("a row cannot hold content", () => {
  test("a field outside the closed list is refused, and says which one", () => {
    /*
     * The type already forbids these; this proves the RUNTIME refuses them too. A refusal is the
     * point, not a silent drop: dropping would let a caller believe its words were stored.
     */
    for (const field of ["text", "arguments", "content", "secret"]) {
      expect(() =>
        checkedSignal({
          ...signal(alice),
          [field]: "the person's own words",
        } as never),
      ).toThrow(LearningSignalRefused);
    }
    try {
      checkedSignal({ ...signal(alice), text: "x" } as never);
    } catch (error) {
      expect((error as LearningSignalRefused).reason).toBe("forbidden_field");
      expect((error as LearningSignalRefused).detail).toBe("text");
    }
  });

  test("a subject outside the three shapes is refused here AND by the database", async () => {
    for (const subject of [
      "the person said to send the email",
      "tool:",
      "skill:slug-without-version",
      "routine:",
    ])
      expect(() =>
        checkedSignal({ ...signal(alice), subject } as never),
      ).toThrow(LearningSignalRefused);
    /*
     * The same refusal from Postgres, because the CHECK is the half that holds when a future caller
     * bypasses this module. Written through the driver directly, which is what bypassing looks like.
     */
    await person(alice);
    let refused = false;
    try {
      await database.insert(learningSignals).values({
        ownerUserId: alice,
        botId: bot,
        threadId: `thread-${suite}`,
        runId: `run-direct-${randomUUID()}`,
        kind: "deny",
        subject: "the person said to send the email",
      } as never);
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
  });

  test("the shapes that are allowed pass", () => {
    for (const subject of [
      "tool:send_email",
      `skill:weekly-report@${"a".repeat(64)}`,
      "routine:routine_123",
    ])
      expect(() =>
        checkedSignal({ ...signal(alice), subject } as never),
      ).not.toThrow();
  });

  test("a kind outside the enum is refused", () => {
    expect(() =>
      checkedSignal({ ...signal(alice), kind: "liked" } as never),
    ).toThrow(LearningSignalRefused);
  });
});

describe("nothing is stored without the person's opt-in", () => {
  test("it is off by default, and a record for that person writes nothing", async () => {
    await person(alice);
    await makeBot(bot, alice);
    expect((await preferences.read(alice)).learningSignalsOptIn).toBe(false);
    expect(await learning.record(signal(alice))).toBe(false);
    expect(await learning.list(alice)).toEqual([]);
  });

  test("with the opt-in, the signal is kept", async () => {
    await preferences.patch(alice, { learningSignalsOptIn: true });
    expect(await learning.record(signal(alice))).toBe(true);
    const rows = await learning.list(alice);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.subject).toBe("tool:send_email");
    expect(rows[0]?.kind).toBe("deny");
  });

  test("the same decision in the same run is one row", async () => {
    const runId = `run-dup-${suite}`;
    expect(await learning.record(signal(alice, { runId }))).toBe(true);
    expect(await learning.record(signal(alice, { runId }))).toBe(false);
    const rows = (await learning.list(alice)).filter(
      (row) => row.runId === runId,
    );
    expect(rows).toHaveLength(1);
  });

  test("turning it off stops new rows and keeps the old ones", async () => {
    await preferences.patch(alice, { learningSignalsOptIn: false });
    expect(await learning.record(signal(alice))).toBe(false);
    // What was already recorded is the person's history; opting out is not a silent purge.
    expect((await learning.list(alice)).length).toBeGreaterThan(0);
    await preferences.patch(alice, { learningSignalsOptIn: true });
  });
});

describe("the owner's scope, on every read", () => {
  test("one person never reads another's signals", async () => {
    await person(bob);
    await preferences.patch(bob, { learningSignalsOptIn: true });
    expect((await learning.list(alice)).length).toBeGreaterThan(0);
    expect(await learning.list(bob)).toEqual([]);
    // And the count a distillation would read is scoped the same way.
    expect(await learning.since(bob, bot, null)).toBe(0);
    expect(await learning.since(alice, bot, null)).toBeGreaterThan(0);
  });

  test("forgetting one person leaves the other's evidence", async () => {
    await learning.record(signal(bob));
    expect((await learning.list(bob)).length).toBeGreaterThan(0);
    const removed = await learning.forgetPerson(bob);
    expect(removed).toBeGreaterThan(0);
    expect(await learning.list(bob)).toEqual([]);
    expect((await learning.list(alice)).length).toBeGreaterThan(0);
  });
});

describe("retention", () => {
  test("the window is 30 days and the sweep removes only what is older", async () => {
    expect(SIGNAL_RETENTION_DAYS).toBe(30);
    const old = `run-old-${suite}`;
    const fresh = `run-fresh-${suite}`;
    await learning.record(signal(alice, { runId: old }));
    await learning.record(signal(alice, { runId: fresh }));
    await database
      .update(learningSignals)
      .set({ createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) })
      .where(eq(learningSignals.runId, old));
    const removed = await learning.sweepRetention();
    const left = await learning.list(alice);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(left.some((row) => row.runId === old)).toBe(false);
    expect(left.some((row) => row.runId === fresh)).toBe(true);
  });
});

describe("a deleted conversation takes its evidence", () => {
  test("the channel delete removes it in the same transaction", async () => {
    /*
     * Deleting a conversation is a SOFT delete, so a foreign key never fires. This is the hook the
     * channel store calls, exercised through the real store with a real channel.
     */
    await person(alice);
    if (!(await preferences.read(alice)).learningSignalsOptIn)
      await preferences.patch(alice, { learningSignalsOptIn: true });
    const threadId = `thread-delete-${suite}`;
    const channelId = `channel_${randomUUID()}`;
    await database.insert(channels).values({
      id: channelId,
      name: "Conversa",
      description: "",
    });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: alice });
    await database
      .insert(intelligenceChannelMappings)
      .values({ channelId, userId: alice, threadId });
    const wrote = await learning.record(signal(alice, { threadId }));
    expect(wrote).toBe(true);

    const store = createChannelStore(
      database,
      profiles,
      createThreadIdentity("learn-delete-test"),
      {
        onDeleted: async (transaction, input) => {
          await learning.forgetConversationOn(transaction, input.threadId);
        },
      },
    );
    const deleted = await store.softDelete(
      { id: alice, role: "user" },
      channelId,
    );
    /*
     * Scoped to THIS thread, not to the person: another test in this file records for the same person
     * concurrently, and "the person has no rows at all" would pass or fail on timing rather than on
     * the behaviour. The row for this conversation is the evidence, and it must be gone.
     */
    const all = await database
      .select({ threadId: learningSignals.threadId })
      .from(learningSignals)
      .where(eq(learningSignals.ownerUserId, alice));
    expect(deleted).toBe(true);
    expect(all.filter((row) => row.threadId === threadId)).toHaveLength(0);
  });
});

describe("the reader is scoped to the person, on real runs", () => {
  test("one person's pass never sees another's runs", async () => {
    /*
     * The runs come from the table the runner writes, created by its own runtime DDL rather than by a
     * migration, so this test creates it the way the server does. Each person gets a conversation of
     * their own, and the read is asked as each of them.
     */
    await database.execute(LOCAL_PERSISTENCE_DDL as never);
    await person(alice);
    await person(bob);
    const run = (threadId: string, runId: string, tool: string) => ({
      id: threadId,
      userId: threadId.startsWith("th-a-") ? alice : bob,
      agentId: bot,
      runId,
      events: [
        {
          type: "TOOL_CALL_START",
          toolCallId: `call-${runId}`,
          toolCallName: tool,
        },
        { type: "RUN_FINISHED" },
      ],
    });
    for (const item of [
      run(`th-a-${suite}`, `r-a-${suite}`, "read_file"),
      run(`th-b-${suite}`, `r-b-${suite}`, "send_email"),
    ]) {
      await database.execute(
        `INSERT INTO local_thread (id, user_id, agent_id) VALUES ('${item.id}', '${item.userId}', '${item.agentId}') ON CONFLICT DO NOTHING` as never,
      );
      await database.execute(
        `INSERT INTO local_thread_run (run_id, thread_id, agent_id, events) VALUES ('${item.runId}', '${item.id}', '${item.agentId}', '${JSON.stringify(item.events)}'::jsonb) ON CONFLICT DO NOTHING` as never,
      );
    }
    const asAlice = await readRunEvidence(database, {
      ownerUserId: alice,
      agentId: bot,
      since: null,
    });
    const asBob = await readRunEvidence(database, {
      ownerUserId: bob,
      agentId: bot,
      since: null,
    });
    expect(asAlice.map((item: { runId: string }) => item.runId)).toEqual([
      `r-a-${suite}`,
    ]);
    expect(asBob.map((item: { runId: string }) => item.runId)).toEqual([
      `r-b-${suite}`,
    ]);
    expect(asAlice[0].toolNames).toEqual(["read_file"]);
    // And nothing of the events themselves comes back.
    expect(JSON.stringify(asAlice)).not.toContain("TOOL_CALL_START");
  });
});
