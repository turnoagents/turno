import { afterAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { addressOf } from "../src/db/client";

/*
 * Its own disposable database, made from TEST_DATABASE_URL.
 *
 * The test creates `approval_requests` without `IF NOT EXISTS` and expects it empty, so sharing the
 * suite's database would either fail on the second run or read another test's rows. The previous
 * version required somebody to have made `m5b_cancel_test` by hand, which is exactly the fixture
 * that failed on this Mac. The database is created here and dropped in `afterAll`, with a unique
 * name so two runs cannot collide.
 */
const baseUrl = process.env.TEST_DATABASE_URL;
const disposableName = `m5b_cancel_${crypto.randomUUID().replaceAll("-", "")}`;
let url = baseUrl;
if (baseUrl) {
  const admin = new SQL(addressOf(baseUrl));
  await admin.unsafe(`CREATE DATABASE "${disposableName}"`);
  await admin.close();
  const created = new URL(baseUrl);
  created.pathname = `/${disposableName}`;
  url = created.toString();
}
const integration = url ? test : test.skip;

afterAll(async () => {
  if (!baseUrl) return;
  const admin = new SQL(addressOf(baseUrl));
  await admin.unsafe(
    `DROP DATABASE IF EXISTS "${disposableName}" WITH (FORCE)`,
  );
  await admin.close();
});

integration(
  "logout cancels pending MCP approvals only for its bots and preserves terminal runs",
  async () => {
    const sql = new SQL(addressOf(url as string));
    const runs = createAgentHermesRunStore(url as string);
    try {
      // This file runs against a fresh disposable database only.
      await sql.unsafe(
        `CREATE TABLE approval_requests (run_id text, action jsonb, status text, result jsonb, completed_at timestamptz)`,
      );
      const base = {
        threadId: "thread",
        actorId: "person",
        status: "waiting" as const,
      };
      await runs.upsert({ ...base, openbotRunId: "r1", botId: "own" });
      await runs.upsert({ ...base, openbotRunId: "r2", botId: "other" });
      await sql`INSERT INTO approval_requests (run_id, action, status) VALUES
      ('r1', '{"origin":"mcp"}'::jsonb, 'pending'),
      ('r2', '{"origin":"mcp"}'::jsonb, 'pending')`;
      expect(await runs.cancelForDisconnect(["own"])).toBe(1);
      expect((await runs.get("r1"))?.status).toBe("cancelled");
      expect((await runs.get("r2"))?.status).toBe("waiting");
      const rows =
        await sql`SELECT run_id, status, result FROM approval_requests ORDER BY run_id`;
      expect(rows[0]?.status).toBe("completed");
      expect(rows[0]?.result.error).toContain("cancelled");
      expect(rows[1]?.status).toBe("pending");
      await runs.upsert({ ...base, openbotRunId: "r1", botId: "own" });
      expect((await runs.get("r1"))?.status).toBe("cancelled");
    } finally {
      await runs.close();
      await sql.close();
    }
  },
);

integration(
  "a company disconnect never cancels another company's runs",
  async () => {
    const sql = new SQL(addressOf(url as string));
    const runs = createAgentHermesRunStore(url as string);
    try {
      const base = {
        threadId: "thread-company",
        actorId: "person",
        status: "waiting" as const,
      };
      for (const [runId, botId] of [
        ["a1", "company-a-bot-1"],
        ["a2", "company-a-bot-2"],
        ["b1", "company-b-bot-1"],
        ["b2", "company-b-bot-2"],
      ] as const)
        await runs.upsert({ ...base, openbotRunId: runId, botId });
      await sql`INSERT INTO approval_requests (run_id, action, status) VALUES
        ('a1', '{"origin":"mcp"}'::jsonb, 'pending'),
        ('a2', '{"origin":"mcp"}'::jsonb, 'approved'),
        ('b1', '{"origin":"mcp"}'::jsonb, 'pending'),
        ('b2', '{"origin":"mcp"}'::jsonb, 'approved')`;
      expect(
        await runs.cancelForDisconnect(["company-a-bot-1", "company-a-bot-2"]),
      ).toBe(2);
      expect((await runs.get("a1"))?.status).toBe("cancelled");
      expect((await runs.get("a2"))?.status).toBe("cancelled");
      expect((await runs.get("b1"))?.status).toBe("waiting");
      expect((await runs.get("b2"))?.status).toBe("waiting");
      const rows =
        await sql`SELECT run_id, status FROM approval_requests WHERE run_id IN ('a1','a2','b1','b2') ORDER BY run_id`;
      expect(rows).toEqual([
        { run_id: "a1", status: "completed" },
        { run_id: "a2", status: "completed" },
        { run_id: "b1", status: "pending" },
        { run_id: "b2", status: "approved" },
      ]);
    } finally {
      await runs.close();
      await sql.close();
    }
  },
);

integration(
  "an already consumed action refuses cancellation without changing the run",
  async () => {
    const sql = new SQL(addressOf(url as string));
    const runs = createAgentHermesRunStore(url as string);
    try {
      await runs.upsert({
        openbotRunId: "r3",
        threadId: "t",
        actorId: "p",
        botId: "own",
        status: "waiting",
      });
      await sql`INSERT INTO approval_requests (run_id, action, status) VALUES ('r3', '{"origin":"mcp"}'::jsonb, 'consumed')`;
      await expect(runs.cancelForDisconnect(["own"])).rejects.toThrow(
        "already being executed",
      );
      expect((await runs.get("r3"))?.status).toBe("waiting");
    } finally {
      await runs.close();
      await sql.close();
    }
  },
);

integration(
  "a concurrent approval consumer cannot be mistaken for a cancelled action",
  async () => {
    const sql = new SQL(addressOf(url as string));
    const runs = createAgentHermesRunStore(url as string);
    let release = () => {};
    let locked = () => {};
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hasLock = new Promise<void>((resolve) => {
      locked = resolve;
    });
    try {
      await runs.upsert({
        openbotRunId: "r4",
        threadId: "t",
        actorId: "p",
        botId: "another",
        status: "waiting",
      });
      await sql`INSERT INTO approval_requests (run_id, action, status) VALUES ('r4', '{"origin":"mcp"}'::jsonb, 'approved')`;
      const consume = sql.begin(async (tx) => {
        await tx`SELECT status FROM approval_requests WHERE run_id = 'r4' FOR UPDATE`;
        locked();
        await wait;
        await tx`UPDATE approval_requests SET status = 'consumed' WHERE run_id = 'r4'`;
      });
      await hasLock;
      const cancel = runs.cancelForDisconnect(["another"]);
      release();
      await consume;
      await expect(cancel).rejects.toThrow("already being executed");
      expect((await runs.get("r4"))?.status).toBe("waiting");
    } finally {
      release();
      await runs.close();
      await sql.close();
    }
  },
);
