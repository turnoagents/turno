import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createAgentHermesRunRoutes } from "../src/agents/hermes-run-routes";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { testDatabaseUrlFrom } from "./support/database";

/**
 * The bridge's run journal: one row per OpenBot run, proof that a retry is the same run, and the
 * boot mark that turns anything left active into `lost`.
 *
 * The table creates itself (`ready()`), so this file does not depend on the drizzle journal being
 * applied to the scratch database.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

const TOKEN = "openbot-hermes-runs-test-token";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const BOT = "revenda-followup";
const ACTOR = "person-runs";

db("agent hermes runs", () => {
  let store: ReturnType<typeof createAgentHermesRunStore>;
  let app: Hono;
  const created: string[] = [];

  beforeAll(async () => {
    store = createAgentHermesRunStore(databaseUrl as string);
    const routes = createAgentHermesRunRoutes(store, {
      token: TOKEN,
      encryptionKey: KEY,
    });
    app = new Hono();
    app.route("/api/hermes-runs", routes);
    await store.ready();
  });

  afterAll(async () => {
    for (const id of created) {
      await store.markLost(id, "test cleanup");
    }
    await store.close();
  });

  function assertion(threadId: string, runId: string): string {
    return mintRunAssertion(
      { actorId: ACTOR, botId: BOT, threadId, runId, depth: 0 },
      KEY,
    );
  }

  async function call(
    path: string,
    init: RequestInit = {},
    token = TOKEN,
  ): Promise<Response> {
    return app.fetch(
      new Request(`http://runs.test/api/hermes-runs${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...init.headers,
        },
      }),
    );
  }

  test("a signed run is recorded once and a retry updates the same row", async () => {
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    created.push(runId);
    const signed = assertion(threadId, runId);
    const first = await call("", {
      method: "POST",
      body: JSON.stringify({
        run: signed,
        hermesRunId: "hermes-1",
        sessionId: threadId,
        status: "running",
        lastSeq: 2,
      }),
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      run: { openbotRunId: string; status: string; hermesRunId: string };
    };
    expect(firstBody.run).toMatchObject({
      openbotRunId: runId,
      status: "running",
      hermesRunId: "hermes-1",
      lastSeq: 2,
      botId: BOT,
      actorId: ACTOR,
      threadId,
    });

    const retry = await call("", {
      method: "POST",
      body: JSON.stringify({
        run: signed,
        hermesRunId: "hermes-1",
        status: "waiting",
        lastSeq: 5,
      }),
    });
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as {
      run: { openbotRunId: string; status: string; lastSeq: number };
    };
    expect(retryBody.run).toMatchObject({
      openbotRunId: runId,
      status: "waiting",
      lastSeq: 5,
    });

    const listed = await call(`?botId=${encodeURIComponent(BOT)}`);
    const listBody = (await listed.json()) as {
      runs: { openbotRunId: string }[];
    };
    expect(
      listBody.runs.filter((row) => row.openbotRunId === runId),
    ).toHaveLength(1);
  });

  test("a completed run does not come back to life on a late registration", async () => {
    const runId = `r-${randomUUID()}`;
    created.push(runId);
    const signed = assertion(`t-${randomUUID()}`, runId);
    await call("", {
      method: "POST",
      body: JSON.stringify({
        run: signed,
        hermesRunId: "hermes-2",
        status: "completed",
      }),
    });
    await call("", {
      method: "POST",
      body: JSON.stringify({
        run: signed,
        hermesRunId: "hermes-2",
        status: "running",
      }),
    });
    const row = await store.get(runId);
    expect(row?.status).toBe("completed");
  });

  test("the boot mark turns every active row lost", async () => {
    const runId = `r-${randomUUID()}`;
    created.push(runId);
    await call("", {
      method: "POST",
      body: JSON.stringify({
        run: assertion(`t-${randomUUID()}`, runId),
        hermesRunId: "hermes-3",
        status: "waiting",
      }),
    });
    expect((await store.get(runId))?.status).toBe("waiting");
    // The count is global to the database, and the full suite shares one. Assert the row this test
    // owns, so a concurrent file's boot mark cannot turn a correct product into a red test.
    await store.markRunningLost();
    expect((await store.get(runId))?.status).toBe("lost");
  });

  test("the journal refuses a missing bridge token and an unsigned run", async () => {
    const missing = await call(
      "",
      {
        method: "POST",
        body: JSON.stringify({ run: "x", status: "running" }),
      },
      "wrong",
    );
    expect(missing.status).toBe(401);

    const unsigned = await call("", {
      method: "POST",
      body: JSON.stringify({ run: "not-signed", status: "running" }),
    });
    expect(unsigned.status).toBe(400);
  });
});
