import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { learningSignals, users } from "../src/db/schema";
import {
  createDecisionObserver,
  routineSubject,
  skillSubject,
  toolSubject,
} from "../src/learning/decisions";
import { createSignalRetention } from "../src/learning/retention";
import { createLearningSignals } from "../src/learning/signals";
import { createUserPreferencesStore } from "../src/user-preferences";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * THE FOUR GESTURES, AS EVIDENCE (§ LEARN-LOOP, #115, fatia 2).
 *
 * WHAT IS UNDER TEST IS WHAT GETS RECORDED AND WHAT MUST NOT. Each entry point names a decision, and
 * three rules hold across all of them: nothing is written unless the person opted in, nothing is
 * written without a run to point at (because the distiller reads that run's events), and a failure to
 * note a decision never reaches the gesture that made it.
 *
 * THE SUBJECT SHAPES ARE TESTED HERE AS A CONTRACT. `signals.ts` refuses anything outside three
 * patterns, and the database repeats the refusal. An approval's `toolRef` is `<server>/<tool>`, which
 * is NOT one of those shapes, so the conversion has its own tests — the alternative was widening the
 * pattern to accept any string, which would have let a sentence through.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const preferences = createUserPreferencesStore(database);
const signals = createLearningSignals({ database, preferences });

const suite = randomUUID();
const alice = `dec-a-${suite}`;
const bob = `dec-b-${suite}`;
const bot = `dec-bot-${suite}`;
const people: string[] = [];

async function person(id: string): Promise<void> {
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: id })
    .onConflictDoNothing();
  if (!people.includes(id)) people.push(id);
}

afterAll(async () => {
  await database
    .delete(learningSignals)
    .where(inArray(learningSignals.ownerUserId, people));
  await database.delete(users).where(inArray(users.id, people));
  await database.$client.close();
});

/** An observer whose run resolver answers whatever the test says a conversation has. */
function observer(runs: Record<string, string> = {}, optedInRun = true) {
  const logged: Array<Record<string, unknown>> = [];
  return {
    logged,
    decisions: createDecisionObserver({
      signals,
      latestRun: async (threadId) =>
        optedInRun ? (runs[threadId] ?? null) : null,
      log: (line) => logged.push(line),
    }),
  };
}

describe("the subject shapes a gesture turns into", () => {
  test("an approval's tool ref becomes a tool subject", () => {
    // The refs approvals carry: a server-qualified one and a bare one.
    // The underscore is legal in the shape, so it is kept: the subject names the tool as it is.
    expect(toolSubject("gmail/send_email")).toBe("tool:send_email");
    expect(toolSubject("send_email")).toBe("tool:send_email");
    expect(toolSubject("github/create_issue")).toBe("tool:create_issue");
  });

  test("a ref that would break the shape is shortened, not passed through", () => {
    // The database CHECK allows one token; a sentence must never reach it.
    expect(toolSubject("a tool the person asked about")).toBe(
      "tool:a-tool-the-person-asked-about",
    );
    expect(toolSubject("/")).toBeNull();
    expect(toolSubject("")).toBeNull();
  });

  test("a skill subject needs the version hash the row carries", () => {
    const hash = "c".repeat(64);
    expect(skillSubject("Weekly Report", hash)).toBe(
      `skill:weekly-report@${hash}`,
    );
    // No version, or one that is not a sha256, is not a subject.
    expect(skillSubject("weekly-report", "v3")).toBeNull();
    expect(skillSubject("", hash)).toBeNull();
  });

  test("a routine subject is the id it already is, or nothing", () => {
    expect(routineSubject("routine_123")).toBe("routine:routine_123");
    expect(routineSubject("a routine with spaces")).toBeNull();
    expect(routineSubject("")).toBeNull();
  });
});

describe("an approval answer becomes a signal", () => {
  test("allow is an approval, deny is a denial, handled is an approval", async () => {
    await person(alice);
    await preferences.patch(alice, { learningSignalsOptIn: true });
    const { decisions } = observer();

    /*
     * ONE RUN EACH, because a row is unique on (run, kind, subject): the same run deciding the same
     * thing twice is one event, which is the idempotency `signals.ts` already enforces. Giving each
     * answer its own run is what a real conversation does — every turn is a run.
     */
    for (const [decision, kind] of [
      ["allow", "approve"],
      ["deny", "deny"],
      ["handled", "approve"],
    ] as const) {
      const thread = `thread-ap-${decision}-${suite}`;
      const run = `run-ap-${decision}-${suite}`;
      const { decisions: one } = observer({ [thread]: run });
      expect(
        await one.approvalDecided({
          ownerUserId: alice,
          botId: bot,
          threadId: thread,
          runId: run,
          toolRef: "gmail/send_email",
          decision,
        }),
      ).toBe(true);
      const rows = await signals.list(alice);
      expect(
        rows.filter(
          (row) =>
            row.runId === run &&
            row.kind === kind &&
            row.subject === "tool:send_email",
        ),
      ).toHaveLength(1);
    }
    // `allow` and `handled` are both acceptance, and the store keeps them apart by run.
    const approvals = (await signals.list(alice)).filter(
      (row) => row.kind === "approve" && row.subject === "tool:send_email",
    );
    expect(approvals.map((row) => row.runId).sort()).toEqual([
      `run-ap-allow-${suite}`,
      `run-ap-handled-${suite}`,
    ]);
    void decisions;
  });

  test("two answers about different tools are two rows", async () => {
    const thread = `thread-two-${suite}`;
    const run = `run-two-${suite}`;
    const { decisions } = observer({ [thread]: run });
    await decisions.approvalDecided({
      ownerUserId: alice,
      botId: bot,
      threadId: thread,
      runId: run,
      toolRef: "gmail/send_email",
      decision: "allow",
    });
    await decisions.approvalDecided({
      ownerUserId: alice,
      botId: bot,
      threadId: thread,
      runId: run,
      toolRef: "calendar/create_event",
      decision: "deny",
    });
    const rows = (await signals.list(alice)).filter((row) => row.runId === run);
    expect(rows.map((row) => row.subject).sort()).toEqual([
      "tool:create_event",
      "tool:send_email",
    ]);
  });
});

describe("nothing is written without opt-in, or without a run", () => {
  test("a person who did not opt in records nothing, and is not an error", async () => {
    await person(bob);
    const thread = `thread-bob-${suite}`;
    const run = `run-bob-${suite}`;
    const { decisions } = observer({ [thread]: run });
    expect(
      await decisions.approvalDecided({
        ownerUserId: bob,
        botId: bot,
        threadId: thread,
        runId: run,
        toolRef: "gmail/send_email",
        decision: "allow",
      }),
    ).toBe(false);
    expect(await signals.list(bob)).toEqual([]);
  });

  test("a gesture with no run is not recorded, because it points at no evidence", async () => {
    const thread = `thread-norun-${suite}`;
    // The resolver finds nothing for this conversation.
    const { decisions } = observer({});
    expect(
      await decisions.skillRevisionUndone({
        ownerUserId: alice,
        botId: bot,
        threadId: thread,
        runId: null,
        slug: "weekly-report",
        version: "d".repeat(64),
      }),
    ).toBe(false);
  });

  test("a gesture outside any conversation records nothing", async () => {
    const { decisions } = observer();
    expect(
      await decisions.routineChanged({
        ownerUserId: alice,
        botId: bot,
        threadId: null,
        runId: null,
        routineId: "routine_1",
        kind: "edit",
      }),
    ).toBe(false);
  });
});

describe("the run is resolved from the conversation when the gesture has none", () => {
  test("an undone skill revision points at the latest run of its thread", async () => {
    const thread = `thread-skill-${suite}`;
    const run = `run-skill-${suite}`;
    const { decisions } = observer({ [thread]: run });
    const wrote = await decisions.skillRevisionUndone({
      ownerUserId: alice,
      botId: bot,
      threadId: thread,
      runId: null,
      slug: "Ciclo de entrega",
      version: "e".repeat(64),
    });
    expect(wrote).toBe(true);
    const rows = (await signals.list(alice)).filter((row) => row.runId === run);
    expect(rows[0]?.kind).toBe("undo");
    expect(rows[0]?.subject).toBe(`skill:ciclo-de-entrega@${"e".repeat(64)}`);
  });

  test("an edited routine records the routine, not the person's words", async () => {
    const thread = `thread-routine-${suite}`;
    const run = `run-routine-${suite}`;
    const { decisions } = observer({ [thread]: run });
    expect(
      await decisions.routineChanged({
        ownerUserId: alice,
        botId: bot,
        threadId: thread,
        runId: null,
        routineId: "routine_abc",
        kind: "edit",
      }),
    ).toBe(true);
    const rows = (await signals.list(alice)).filter((row) => row.runId === run);
    expect(rows[0]?.subject).toBe("routine:routine_abc");
    expect(rows[0]?.kind).toBe("edit");
  });
});

describe("recording never fails the gesture that made it", () => {
  test("a store that throws is logged and answered false, not rethrown", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const broken = createDecisionObserver({
      signals: {
        record: async () => {
          throw new Error("the database blinked");
        },
      },
      latestRun: async () => "run-x",
      log: (line) => logged.push(line),
    });
    const wrote = await broken.approvalDecided({
      ownerUserId: alice,
      botId: bot,
      threadId: "thread-x",
      runId: "run-x",
      toolRef: "gmail/send_email",
      decision: "allow",
    });
    expect(wrote).toBe(false);
    expect(logged).toHaveLength(1);
    expect(logged[0]?.gesture).toBe("approval");
  });
});

describe("the retention sweep", () => {
  test("it removes what is older than the window and keeps the rest", async () => {
    const thread = `thread-ret-${suite}`;
    const oldRun = `run-old-${suite}`;
    const newRun = `run-new-${suite}`;
    for (const runId of [oldRun, newRun])
      await signals.record({
        ownerUserId: alice,
        botId: bot,
        threadId: thread,
        runId,
        kind: "deny",
        subject: "tool:send_email",
      });
    await database
      .update(learningSignals)
      .set({ createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) })
      .where(inArray(learningSignals.runId, [oldRun]));

    const logged: Array<Record<string, unknown>> = [];
    const retention = createSignalRetention({
      signals,
      log: (line) => logged.push(line),
    });
    expect(await retention.sweep()).toBeGreaterThanOrEqual(1);
    const left = await signals.list(alice);
    expect(left.some((row) => row.runId === oldRun)).toBe(false);
    expect(left.some((row) => row.runId === newRun)).toBe(true);
    // A pass that removed something says so, so an operator can see retention working.
    expect(logged.some((line) => Number(line.removed) > 0)).toBe(true);
  });

  test("a failed pass is answered, logged, and does not stop the loop", async () => {
    /*
     * The caller is `repeatAfterEach`, whose contract is that a throw stops the loop for ever. A
     * database that blinked once would switch retention off until a restart, silently.
     */
    const logged: Array<Record<string, unknown>> = [];
    const retention = createSignalRetention({
      signals: {
        sweepRetention: async () => {
          throw new Error("connection lost");
        },
      },
      log: (line) => logged.push(line),
    });
    expect(await retention.sweep()).toBe(0);
    expect(logged[0]?.failed).toBe("Error");
    // And the next pass is still possible.
    expect(await retention.sweep()).toBe(0);
  });
});
