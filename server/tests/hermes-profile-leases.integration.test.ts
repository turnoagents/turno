import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SQL } from "bun";
import { Hono } from "hono";
import { addressOf } from "../src/db/client";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createAgentHermesRunRoutes } from "../src/agents/hermes-run-routes";
import { createHermesProfileLeaseStore } from "../src/agents/hermes-profile-leases";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { testDatabaseUrlFrom } from "./support/database";

/**
 * The per-Bot profile lease: one run at a time per Bot, renewed while it lives, taken over when its
 * holder is dead, and the snapshot that goes with a dead holder. The migration is applied here, so
 * the scratch database does not need the drizzle journal to have run.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

const TOKEN = "openbot-leases-test-token";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const ACTOR = "person-leases";

function assertion(botId: string, threadId: string, runId: string): string {
  return mintRunAssertion(
    { actorId: ACTOR, botId, threadId, runId, depth: 0 },
    KEY,
  );
}

db("agent hermes profile leases", () => {
  const bot = `bot-${randomUUID()}`;
  const otherBot = `bot-${randomUUID()}`;
  const store = createHermesProfileLeaseStore(databaseUrl as string);
  const sql = new SQL({ ...addressOf(databaseUrl as string), max: 2 });
  const app = new Hono();

  beforeAll(async () => {
    const [present] =
      await sql`SELECT to_regclass('agent_hermes_profile_lease') IS NOT NULL AS present`;
    if (present?.present !== true) {
      const migration = readFileSync(
        join(
          import.meta.dir,
          "..",
          "drizzle",
          "0106_hermes_profile_leases.sql",
        ),
        "utf8",
      ).split("--> statement-breakpoint");
      for (const statement of migration) {
        const text = statement.trim();
        if (text) await sql.unsafe(text);
      }
    }
    await clearRows();
    // The run journal is needed only so the route file's dependencies exist.
    await createAgentHermesRunStore(databaseUrl as string).ready();
    app.route(
      "/api/hermes-runs",
      createAgentHermesRunRoutes(
        createAgentHermesRunStore(databaseUrl as string),
        {
          token: TOKEN,
          encryptionKey: KEY,
          leases: store,
        },
      ),
    );
  });

  // The run id is the snapshot's primary key, so a row a previous run left behind would win over
  // this run's insert. Runs in this file use the `r-` prefix and bots the `bot-` prefix; both are
  // cleared here, in the dedicated test database, before and after.
  async function clearRows() {
    await sql`DELETE FROM agent_hermes_run_snapshot WHERE run_id LIKE 'r-%' OR bot_id LIKE 'bot-%'`;
    await sql`DELETE FROM agent_hermes_profile_lease WHERE run_id LIKE 'r-%' OR bot_id LIKE 'bot-%'`;
  }

  afterAll(async () => {
    await clearRows();
    await store.close();
    await sql.close();
  });

  test("one run holds a Bot's lease; a second run of that Bot is busy until release", async () => {
    const first = await store.acquire({
      botId: bot,
      runId: "r-a1",
      threadId: "t-1",
    });
    expect(first.ok).toBe(true);
    const second = await store.acquire({
      botId: bot,
      runId: "r-a2",
      threadId: "t-2",
    });
    expect(second).toEqual({
      ok: false,
      holderRunId: "r-a1",
      holderThreadId: "t-1",
      waitingForApproval: false,
    });
    expect(await store.release({ botId: bot, runId: "r-a1" })).toBe(true);
    const third = await store.acquire({
      botId: bot,
      runId: "r-a2",
      threadId: "t-2",
    });
    expect(third.ok).toBe(true);
    await store.release({ botId: bot, runId: "r-a2" });
  });

  test("acquire by the same run again is idempotent and writes one snapshot", async () => {
    await store.acquire({
      botId: bot,
      runId: "r-idem",
      threadId: "t-i",
      messageId: "m-1",
    });
    const again = await store.acquire({
      botId: bot,
      runId: "r-idem",
      threadId: "t-i",
      messageId: "m-1",
    });
    expect(again.ok).toBe(true);
    const rows =
      await sql`SELECT count(*)::int AS n FROM agent_hermes_run_snapshot WHERE run_id = ${"r-idem"}`;
    expect(rows[0]?.n).toBe(1);
    await store.release({ botId: bot, runId: "r-idem" });
  });

  test("concurrent acquires for one Bot admit exactly one run", async () => {
    const attempts = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        store.acquire({
          botId: `${bot}-race`,
          runId: `r-race-${index}`,
          threadId: `t-race-${index}`,
        }),
      ),
    );
    expect(attempts.filter((attempt) => attempt.ok).length).toBe(1);
    const winner = attempts.findIndex((attempt) => attempt.ok);
    await store.release({ botId: `${bot}-race`, runId: `r-race-${winner}` });
  });

  test("a Bot's lease does not block another Bot", async () => {
    expect(
      (await store.acquire({ botId: bot, runId: "r-b1", threadId: "t-b" })).ok,
    ).toBe(true);
    expect(
      (await store.acquire({ botId: otherBot, runId: "r-o1", threadId: "t-o" }))
        .ok,
    ).toBe(true);
    await store.release({ botId: bot, runId: "r-b1" });
    await store.release({ botId: otherBot, runId: "r-o1" });
  });

  test("renew keeps a live lease for its holder only", async () => {
    await store.acquire({ botId: bot, runId: "r-ren", threadId: "t-r" });
    expect(await store.renew({ botId: bot, runId: "r-ren" })).toBe(true);
    expect(await store.renew({ botId: bot, runId: "r-someone-else" })).toBe(
      false,
    );
    await store.release({ botId: bot, runId: "r-ren" });
  });

  test("an expired lease is a dead run: the next acquire takes it and drops its snapshot", async () => {
    const dead = `bot-${randomUUID()}`;
    await store.acquire({
      botId: dead,
      runId: "r-dead",
      threadId: "t-d",
      messageId: "m-d",
    });
    await sql`UPDATE agent_hermes_profile_lease SET expires_at = now() - interval '1 minute' WHERE bot_id = ${dead}`;
    expect(await store.renew({ botId: dead, runId: "r-dead" })).toBe(false);
    const taken = await store.acquire({
      botId: dead,
      runId: "r-new",
      threadId: "t-n",
    });
    expect(taken.ok).toBe(true);
    const snapshots =
      await sql`SELECT run_id FROM agent_hermes_run_snapshot WHERE bot_id = ${dead} ORDER BY run_id`;
    expect(snapshots.map((row) => row.run_id)).toEqual(["r-new"]);
    await store.release({ botId: dead, runId: "r-new" });
  });

  test("the routes name the Bot from the signed run, answer 409 when busy, and need the bearer", async () => {
    const holder = `bot-${randomUUID()}`;
    const held = assertion(holder, "t-route-1", "r-route-1");
    const waiting = assertion(holder, "t-route-2", "r-route-2");
    const post = (path: string, body: unknown, token = TOKEN) =>
      app.fetch(
        new Request(`http://localhost/api/hermes-runs${path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    expect((await post("/leases/acquire", { run: held }, "wrong")).status).toBe(
      401,
    );
    expect((await post("/leases/acquire", { run: held })).status).toBe(200);
    const busy = await post("/leases/acquire", { run: waiting });
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { code: string }).code).toBe("profile_busy");
    // A body's botId is ignored: the lease is for the Bot in the signed run.
    const spoof = await post("/leases/acquire", {
      run: waiting,
      botId: "someone-else",
    });
    expect(spoof.status).toBe(409);
    expect((await post("/leases/renew", { run: held })).status).toBe(200);
    expect((await post("/leases/release", { run: held })).status).toBe(200);
    expect((await post("/leases/acquire", { run: waiting })).status).toBe(200);
    await post("/leases/release", { run: waiting });
  });
});
