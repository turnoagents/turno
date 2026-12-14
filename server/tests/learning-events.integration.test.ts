import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { Hono } from "hono";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createHermesProfileLeaseStore } from "../src/agents/hermes-profile-leases";
import { createAgentHermesRunRoutes } from "../src/agents/hermes-run-routes";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { addressOf } from "../src/db/client";
import { createHermesLearningRoutes } from "../src/learning/hermes-routes";
import {
  initSkillRecord,
  quarantineNewSkills,
} from "../src/learning/hermes-skills";
import { createLearningEventRoutes } from "../src/learning/learning-events-routes";
import {
  createLearningStore,
  type LearningStore,
} from "../src/learning/learning-store";
import { hashEntry } from "../src/learning/memory-identity";
import { createRunLearning } from "../src/learning/run-learning";
import { testDatabaseUrlFrom } from "./support/database";

/**
 * What a Bot's runs teach, end to end through the real routes: memory ids stay put across an insert
 * and a delete, a run's new memory is recorded once and attributed to that run, a changed memory
 * carries its previous text with secrets removed, a write during a run is refused, a stale hash is
 * refused, an approved skill records the line at the proposal's turn, a conversation's feed is its
 * owner's alone, and a failed event write does not stop the run from ending.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

const TOKEN = "openbot-learning-events-test-token";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const OWNER = "ana-learning";
const OTHER = "bruno-learning";
const DELIMITER = "\n§\n";
const CHANNEL = `channel-learning-${randomUUID()}`;

type AppLike = { fetch(request: Request): Response | Promise<Response> };

const passthrough = (async (_context: unknown, next: () => Promise<void>) =>
  next()) as never;

type FeedRow = {
  seq: number;
  type: string;
  runId: string;
  afterMessageId: string | null;
  payload: Record<string, unknown>;
};
type FeedBody = { events: FeedRow[]; nextAfter: number | null; error?: string };

function assertion(botId: string, threadId: string, runId: string): string {
  return mintRunAssertion(
    { actorId: OWNER, botId, threadId, runId, depth: 0 },
    KEY,
  );
}

db("what a Bot's runs teach its person", () => {
  const bot = `bot-${randomUUID()}`;
  const profileDir = mkdtempSync(join(tmpdir(), "vertice-learning-"));
  const sql = new SQL({ ...addressOf(databaseUrl as string), max: 2 });
  const leases = createHermesProfileLeaseStore(databaseUrl as string);
  const runs = createAgentHermesRunStore(databaseUrl as string);
  const learningStore: LearningStore = createLearningStore(
    databaseUrl as string,
  );
  const learning = createRunLearning({
    store: learningStore,
    leases,
    profileDirFor: () => profileDir,
    log: () => undefined,
  });
  const runApp = new Hono();
  const learnApp = new Hono<{ Variables: { actor: { id: string } } }>();
  const eventsApp = new Hono<{ Variables: { actor: { id: string } } }>();
  for (const app of [learnApp, eventsApp])
    app.use("*", async (context, next) => {
      context.set("actor", { id: context.req.header("x-user") ?? "" });
      await next();
    });

  const memoryPath = join(profileDir, "MEMORY.md");
  const writeMemory = (entries: string[]) =>
    writeFileSync(memoryPath, `${entries.join(DELIMITER)}\n`);
  const readMemory = () => readFileSync(memoryPath, "utf8");

  async function post(app: AppLike, path: string, body: unknown, user = OWNER) {
    return app.fetch(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          "x-user": user,
        },
        body: JSON.stringify(body),
      }),
    );
  }
  async function get(app: AppLike, path: string, user = OWNER) {
    return app.fetch(
      new Request(`http://localhost${path}`, { headers: { "x-user": user } }),
    );
  }
  const acquire = (threadId: string, runId: string, messageId?: string) =>
    post(runApp, "/api/hermes-runs/leases/acquire", {
      run: assertion(bot, threadId, runId),
      ...(messageId ? { messageId } : {}),
    });
  const release = (threadId: string, runId: string) =>
    post(runApp, "/api/hermes-runs/leases/release", {
      run: assertion(bot, threadId, runId),
    });
  const memories = async (user = OWNER) => {
    const response = await get(
      learnApp,
      `/api/learning/hermes/${bot}/memories`,
      user,
    );
    return (await response.json()) as {
      memories: Array<{ id: string; file: string; text: string; hash: string }>;
    };
  };
  const feed = async (threadId: string, query = "", user = OWNER) => {
    const response = await get(
      eventsApp,
      `/api/conversations/${threadId}/learning-events${query}`,
      user,
    );
    return {
      status: response.status,
      body: (await response.json()) as FeedBody,
    };
  };

  beforeAll(async () => {
    /*
     * THE WHOLE SCHEMA, then the two migrations this suite is about.
     *
     * A scratch database has no tables at all, and the routes below read `intelligence_channel_mappings`
     * (created by 0000_schema.sql) as well as the lease and learning tables. Applying only the last two
     * worked in a database somebody had already used and failed in a new one. Each step is skipped when
     * its own table is already there, so a database shared by other suites is left as it was.
     */
    const migrations = [
      { file: "0000_schema.sql", table: "intelligence_channel_mappings" },
      {
        file: "0106_hermes_profile_leases.sql",
        table: "agent_hermes_profile_lease",
      },
      { file: "0107_learning_events.sql", table: "learning_events" },
    ];
    for (const { file, table } of migrations) {
      const [present] =
        await sql`SELECT to_regclass(${table}) IS NOT NULL AS present`;
      if (present?.present === true) continue;
      const text = readFileSync(
        join(import.meta.dir, "..", "drizzle", file),
        "utf8",
      );
      for (const statement of text.split("--> statement-breakpoint")) {
        const trimmed = statement.trim();
        if (trimmed) await sql.unsafe(trimmed);
      }
    }
    // Conversation mappings: the owner check reads them, so the test writes real rows for a channel.
    await runs.ready();
    runApp.route(
      "/api/hermes-runs",
      createAgentHermesRunRoutes(runs, {
        token: TOKEN,
        encryptionKey: KEY,
        leases,
        learning,
      }),
    );
    learnApp.route(
      "/api/learning/hermes",
      createHermesLearningRoutes({
        profiles: {
          get: async (_actor, agentId) =>
            agentId === bot ? ({ id: agentId } as never) : null,
        },
        profileDirFor: () => profileDir,
        requireUser: passthrough,
        memories: learning.memories,
        skills: learning,
      }),
    );
    eventsApp.route(
      "/api/conversations",
      createLearningEventRoutes({
        store: learningStore,
        requireUser: passthrough,
      }),
    );
    // Threads from an earlier, interrupted run would keep their old owner through ON CONFLICT.
    await sql`DELETE FROM intelligence_channel_mappings WHERE thread_id LIKE 't-%'`;
    for (const user of [OWNER, OTHER])
      await sql`INSERT INTO users (id, email) VALUES (${user}, ${`${user}@example.test`}) ON CONFLICT DO NOTHING`;
    // One channel per conversation: the table holds one mapping per (person, channel).
    for (const thread of [
      "t-one",
      "t-two",
      "t-three",
      "t-skill",
      "t-update",
      "t-update2",
    ]) {
      const channel = `${CHANNEL}-${thread}`;
      await sql`INSERT INTO channels (id, name, description, created_at, updated_at)
        VALUES (${channel}, 'learning test', '', now(), now()) ON CONFLICT DO NOTHING`;
      await sql`INSERT INTO intelligence_channel_mappings (user_id, channel_id, thread_id)
        VALUES (${OWNER}, ${channel}, ${thread}) ON CONFLICT DO NOTHING`;
    }
    writeMemory(["alpha", "beta"]);
  });

  afterAll(async () => {
    await sql`DELETE FROM learning_events WHERE bot_id = ${bot}`;
    await sql`DELETE FROM agent_hermes_memory_entry WHERE bot_id = ${bot}`;
    await sql`DELETE FROM agent_hermes_run_snapshot WHERE bot_id = ${bot}`;
    await sql`DELETE FROM agent_hermes_profile_lease WHERE bot_id = ${bot}`;
    await sql`DELETE FROM intelligence_channel_mappings WHERE channel_id LIKE ${`${CHANNEL}%`}`;
    await sql`DELETE FROM channels WHERE id LIKE ${`${CHANNEL}%`}`;
    await sql`DELETE FROM users WHERE id IN (${OWNER}, ${OTHER})`;
    await learningStore.close();
    await leases.close();
    await sql.close();
  });

  test("a run that adds a memory records it once, attributed to that run and conversation", async () => {
    const before = await memories();
    const alpha = before.memories.find((m) => m.text === "alpha")!;
    const acquired = await acquire("t-one", "run-one");
    expect(acquired.status).toBe(200);

    // During the run, a person's write is refused.
    const busyEdit = await post(
      learnApp,
      `/api/learning/hermes/${bot}/memories/edit`,
      {
        id: alpha.id,
        text: "changed",
        expectedHash: alpha.hash,
      },
    );
    expect(busyEdit.status).toBe(409);
    expect(((await busyEdit.json()) as { code: string }).code).toBe(
      "agent_busy",
    );

    // The Hermes writes a new memory during the run, as it would.
    writeMemory(["alpha", "beta", "gamma"]);
    expect((await release("t-one", "run-one")).status).toBe(200);

    const events = await feed("t-one");
    expect(events.status).toBe(200);
    expect(events.body.events).toHaveLength(1);
    const [saved] = events.body.events;
    expect(saved.type).toBe("memory.saved");
    expect(saved.runId).toBe("run-one");
    expect(saved.payload.text).toBe("gamma");
    expect(saved.payload.change).toBe("saved");
    // The old entries did not change, so they are not reported again.
    expect(events.body.nextAfter).toBeNull();
  });

  test("a run that changes nothing records nothing, and the ids of the others stay put", async () => {
    const before = await memories();
    const beta = before.memories.find((m) => m.text === "beta")!;
    await acquire("t-two", "run-two");
    expect((await release("t-two", "run-two")).status).toBe(200);
    expect((await feed("t-two")).body.events).toEqual([]);
    const after = await memories();
    expect(after.memories.find((m) => m.text === "beta")?.id).toBe(beta.id);
  });

  test("deleting an earlier entry shifts the rest but drops only that entry's id", async () => {
    const before = await memories();
    const alpha = before.memories.find((m) => m.text === "alpha")!;
    const beta = before.memories.find((m) => m.text === "beta")!;
    const gamma = before.memories.find((m) => m.text === "gamma")!;
    const deleted = await post(
      learnApp,
      `/api/learning/hermes/${bot}/memories/delete`,
      {
        id: alpha.id,
        expectedHash: alpha.hash,
      },
    );
    expect(deleted.status).toBe(200);
    expect(readMemory()).toBe(`beta${DELIMITER}gamma\n`);
    const after = await memories();
    expect(after.memories.map((m) => m.id)).toEqual([beta.id, gamma.id]);
  });

  test("an edit with a hash the person no longer sees is refused and changes nothing", async () => {
    const before = await memories();
    const beta = before.memories.find((m) => m.text === "beta")!;
    const stale = await post(
      learnApp,
      `/api/learning/hermes/${bot}/memories/edit`,
      {
        id: beta.id,
        text: "beta, rewritten",
        expectedHash: hashEntry("something else"),
      },
    );
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { code: string }).code).toBe(
      "memory_changed",
    );
    expect(readMemory()).toBe(`beta${DELIMITER}gamma\n`);
  });

  test("an edit with the current hash keeps the entry's id", async () => {
    const before = await memories();
    const beta = before.memories.find((m) => m.text === "beta")!;
    const edited = await post(
      learnApp,
      `/api/learning/hermes/${bot}/memories/edit`,
      {
        id: beta.id,
        text: "beta, rewritten",
        expectedHash: beta.hash,
      },
    );
    expect(edited.status).toBe(200);
    expect(
      ((await edited.json()) as { memory: { id: string } }).memory.id,
    ).toBe(beta.id);
    const after = await memories();
    expect(after.memories[0]).toMatchObject({
      id: beta.id,
      text: "beta, rewritten",
    });
  });

  test("a memory id that is gone answers 404", async () => {
    const response = await post(
      learnApp,
      `/api/learning/hermes/${bot}/memories/edit`,
      {
        id: randomUUID(),
        text: "nothing",
      },
    );
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe(
      "memory_missing",
    );
  });

  test("the feed is the owner's: another person gets the same 404 as a missing conversation", async () => {
    const other = await feed("t-one", "", OTHER);
    expect(other.status).toBe(404);
    const missing = await feed("t-never-existed");
    expect(missing.status).toBe(404);
    expect(other.body).toEqual(missing.body);
  });

  test("the feed pages by sequence and says where the next page starts", async () => {
    await acquire("t-three", "run-three", "message-three");
    writeMemory(["beta, rewritten", "gamma", "delta", "epsilon"]);
    expect((await release("t-three", "run-three")).status).toBe(200);
    const first = await feed("t-three", "?limit=1");
    expect(first.body.events).toHaveLength(1);
    expect(typeof first.body.nextAfter).toBe("number");
    const second = await feed(
      "t-three",
      `?limit=1&after=${first.body.nextAfter}`,
    );
    expect(second.body.events).toHaveLength(1);
    expect(second.body.events[0].seq).toBeGreaterThan(first.body.events[0].seq);
    expect(second.body.events[0].afterMessageId).toBe("message-three");
    const badLimit = await feed("t-three", "?limit=0");
    expect(badLimit.status).toBe(400);
  });

  test("a run that rewrites a memory records the old text and redacts a planted key", async () => {
    const before = await memories();
    expect(
      before.memories.some((entry) => entry.text === "beta, rewritten"),
    ).toBe(true);
    await acquire("t-update", "run-update");
    writeMemory([
      "beta, rewritten v2 sk-live-abcdefghijklmnopqrstuvwxyz123456",
      "gamma",
      "delta",
      "epsilon",
      "omega ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    ]);
    expect((await release("t-update", "run-update")).status).toBe(200);

    const after = await memories();
    const updated = after.memories.find((entry) =>
      entry.text.startsWith("beta, rewritten v2"),
    )!;
    const events = (await feed("t-update")).body.events;
    expect(events.map((event) => event.type)).toEqual([
      "memory.updated",
      "memory.saved",
    ]);
    expect(events[0]?.payload).toEqual({
      memoryId: updated.id,
      previous: "beta, rewritten",
      text: "beta, rewritten v2 [removido]",
    });
    expect(events[1]?.payload).toMatchObject({
      file: "MEMORY.md",
      text: "omega [removido]",
      change: "saved",
    });
    expect(events[0]?.seq).toBeLessThan(events[1]?.seq ?? 0);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("sk-live-");
    expect(serialized).not.toContain("ghp_");
  });

  test("the previous text of an update is redacted too", async () => {
    await acquire("t-update2", "run-update2");
    writeMemory([
      "beta, rewritten v3",
      "gamma",
      "delta",
      "epsilon",
      "omega ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    ]);
    expect((await release("t-update2", "run-update2")).status).toBe(200);
    const after = await memories();
    const updated = after.memories.find(
      (entry) => entry.text === "beta, rewritten v3",
    )!;
    const events = (await feed("t-update2")).body.events;
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("memory.updated");
    expect(events[0]?.payload).toEqual({
      memoryId: updated.id,
      previous: "beta, rewritten v2 [removido]",
      text: "beta, rewritten v3",
    });
    expect(JSON.stringify(events)).not.toContain("sk-live-");
  });

  test("a skill the run newly held is proposed once; approving it records skill.created in the same turn", async () => {
    await initSkillRecord(profileDir);
    const skillDir = join(profileDir, "skills", "pesquisa", "resumo");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "# Resumo\n\nResume as fontes em três linhas.\n",
    );
    const held = await quarantineNewSkills(profileDir);
    const fresh = held.filter((skill) => skill.key === "pesquisa/resumo");
    expect(fresh).toHaveLength(1);
    const [suggestion] = fresh;

    await acquire("t-skill", "run-skill", "message-skill");
    for (let round = 0; round < 2; round += 1)
      await learning.recordSkillProposals({
        botId: bot,
        runId: "run-skill",
        threadId: "t-skill",
        fresh: [{ key: suggestion!.key, hash: suggestion!.hash }],
      });
    expect((await release("t-skill", "run-skill")).status).toBe(200);

    const before = (await feed("t-skill")).body.events;
    expect(
      before.filter((event) => event.type === "skill.proposed"),
    ).toHaveLength(1);
    expect(before.some((event) => event.type === "skill.created")).toBe(false);

    const approved = await post(
      learnApp,
      `/api/learning/hermes/${bot}/skills/approve`,
      { key: suggestion!.key, hash: suggestion!.hash },
    );
    expect(approved.status).toBe(200);

    const after = (await feed("t-skill")).body.events;
    const created = after.filter((event) => event.type === "skill.created");
    expect(created).toHaveLength(1);
    expect(created[0]?.payload).toEqual({
      skillId: "pesquisa/resumo",
      name: "resumo",
    });
    const proposed = after.find((event) => event.type === "skill.proposed");
    expect(created[0]?.seq).toBeGreaterThan(proposed?.seq ?? 0);
    expect(created[0]?.runId).toBe("run-skill");
    expect(created[0]?.afterMessageId).toBe("message-skill");
  });

  test("a failed event write is logged and the run still ends and frees the lease", async () => {
    const failing = createRunLearning({
      store: {
        ...learningStore,
        recordEvents: async () => {
          throw new Error("feed unavailable");
        },
      },
      leases,
      profileDirFor: () => profileDir,
      log: () => undefined,
    });
    const failingApp = new Hono();
    failingApp.route(
      "/api/hermes-runs",
      createAgentHermesRunRoutes(runs, {
        token: TOKEN,
        encryptionKey: KEY,
        leases,
        learning: failing,
      }),
    );
    const started = await post(failingApp, "/api/hermes-runs/leases/acquire", {
      run: assertion(bot, "t-three", "run-fail"),
    });
    expect(started.status).toBe(200);
    writeMemory(["beta, rewritten", "gamma", "delta", "epsilon", "zeta"]);
    const ended = await post(failingApp, "/api/hermes-runs/leases/release", {
      run: assertion(bot, "t-three", "run-fail"),
    });
    expect(ended.status).toBe(200);
    expect(await leases.holder(bot)).toBeNull();
  });

  test("a write lock is refused while another write holds the profile", async () => {
    const held = await leases.lockForWrite({ botId: bot });
    expect(held.ok).toBe(true);
    const refused = await post(
      learnApp,
      `/api/learning/hermes/${bot}/memories/delete`,
      {
        id: randomUUID(),
      },
    );
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "agent_busy",
    );
    if (held.ok) await held.release();
  });
});
