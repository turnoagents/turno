import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SQL } from "bun";
import { Hono } from "hono";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createAgentHermesRunRoutes } from "../src/agents/hermes-run-routes";
import { createHermesProfileLeaseStore } from "../src/agents/hermes-profile-leases";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { addressOf } from "../src/db/client";
import { testDatabaseUrlFrom } from "./support/database";

/**
 * A run parked on an approval holds its Bot's lease, and says so: a new turn for that Bot is told
 * `waiting_for_approval` with the conversation, not made to wait.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

const TOKEN = "openbot-approval-leases-test-token";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function assertion(botId: string, threadId: string, runId: string): string {
  return mintRunAssertion(
    { actorId: "person-approval", botId, threadId, runId, depth: 0 },
    KEY,
  );
}

db("agent hermes profile leases while an approval is pending", () => {
  const bot = `bot-${randomUUID()}`;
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
    await createAgentHermesRunStore(databaseUrl as string).ready();
    app.route(
      "/api/hermes-runs",
      createAgentHermesRunRoutes(
        createAgentHermesRunStore(databaseUrl as string),
        { token: TOKEN, encryptionKey: KEY, leases: store },
      ),
    );
  });

  afterAll(async () => {
    await sql`DELETE FROM agent_hermes_run_snapshot WHERE bot_id = ${bot}`;
    await sql`DELETE FROM agent_hermes_profile_lease WHERE bot_id = ${bot}`;
    await store.close();
    await sql.close();
  });

  test("a parked holder is reported as waiting for approval, with its conversation", async () => {
    expect(
      (await store.acquire({ botId: bot, runId: "r-park", threadId: "t-park" }))
        .ok,
    ).toBe(true);
    await store.renew({
      botId: bot,
      runId: "r-park",
      waitingForApproval: true,
    });
    const busy = await store.acquire({
      botId: bot,
      runId: "r-next",
      threadId: "t-next",
    });
    expect(busy).toEqual({
      ok: false,
      holderRunId: "r-park",
      holderThreadId: "t-park",
      waitingForApproval: true,
    });
    // A renewal that does not mention approval keeps the recorded state.
    await store.renew({ botId: bot, runId: "r-park" });
    const still = await store.acquire({
      botId: bot,
      runId: "r-next",
      threadId: "t-next",
    });
    expect(still.ok).toBe(false);
    expect(still.ok === false ? still.waitingForApproval : undefined).toBe(
      true,
    );
    // The approval is answered: the run goes on, so the state clears.
    await store.renew({
      botId: bot,
      runId: "r-park",
      waitingForApproval: false,
    });
    const running = await store.acquire({
      botId: bot,
      runId: "r-next",
      threadId: "t-next",
    });
    expect(running.ok === false ? running.waitingForApproval : true).toBe(
      false,
    );
    await store.release({ botId: bot, runId: "r-park" });
  });

  test("the route answers 409 waiting_for_approval and names the conversation", async () => {
    const holder = `bot-${randomUUID()}`;
    const parked = assertion(holder, "t-route-parked", "r-route-parked");
    const next = assertion(holder, "t-route-next", "r-route-next");
    const post = (path: string, body: unknown) =>
      app.fetch(
        new Request(`http://localhost/api/hermes-runs${path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );
    expect((await post("/leases/acquire", { run: parked })).status).toBe(200);
    expect(
      (
        await post("/leases/renew", {
          run: parked,
          waitingForApproval: true,
        })
      ).status,
    ).toBe(200);
    const refused = await post("/leases/acquire", { run: next });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: "waiting_for_approval",
      threadId: "t-route-parked",
    });
    await post("/leases/release", { run: parked });
    await sql`DELETE FROM agent_hermes_run_snapshot WHERE bot_id = ${holder}`;
    await sql`DELETE FROM agent_hermes_profile_lease WHERE bot_id = ${holder}`;
  });
});
