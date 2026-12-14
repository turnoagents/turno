import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SQL } from "bun";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { addressOf } from "../src/db/client";

/**
 * The disconnect cancellation against the REAL `approval_requests` table.
 *
 * The focused M5b suite uses a five-column stand-in because it runs on an empty database. That
 * proves the transaction, but not that the statement still fits the migrated table: `id`,
 * `owner_user_id`, `tool_call_id` and `action_digest` are NOT NULL, and `owner_user_id` has a
 * foreign key to `users`. This file runs only where the journal has been applied, and it is part of
 * the M6 acceptance runner.
 */
const url = process.env.TEST_DATABASE_URL?.trim();
const probe = url ? new SQL(addressOf(url)) : undefined;
const migrated = probe
  ? Boolean(
      (
        (await probe`SELECT to_regclass('public.approval_requests') AS table`) as {
          table: string | null;
        }[]
      )[0]?.table,
    )
  : false;
if (probe) await probe.close();
const integration = url && migrated ? test : test.skip;

integration(
  "cancelForDisconnect updates the migrated approval table and leaves a non-MCP approval alone",
  async () => {
    const database = new SQL(addressOf(url as string));
    const runs = createAgentHermesRunStore(url as string);
    const owner = `person-${randomUUID()}`;
    const bot = `bot-${randomUUID()}`;
    const runId = `run-${randomUUID()}`;
    const approvalId = randomUUID();
    const otherId = randomUUID();
    try {
      await database`INSERT INTO users (id, email) VALUES (${owner}, ${`${owner}@example.test`})`;
      await runs.upsert({
        openbotRunId: runId,
        threadId: "thread-schema",
        botId: bot,
        actorId: owner,
        status: "waiting",
      });
      const action = (origin: "mcp" | "ui") => ({
        origin,
        botId: bot,
        toolRef: "schema/tool",
        effect: "write",
        scope: "schema",
        threadId: "thread-schema",
        runId,
        toolCallId: `call-${randomUUID()}`,
        object: { value: 1 },
      });
      await database`INSERT INTO approval_requests (
        id, owner_user_id, run_id, tool_call_id, action_digest, action, status
      ) VALUES
        (${approvalId}, ${owner}, ${runId}, ${`call-${randomUUID()}`}, ${randomUUID()}, ${database.json(action("mcp"))}, 'pending'),
        (${otherId}, ${owner}, ${runId}, ${`call-${randomUUID()}`}, ${randomUUID()}, ${database.json(action("ui"))}, 'pending')`;

      expect(await runs.cancelForDisconnect([bot])).toBe(1);
      expect((await runs.get(runId))?.status).toBe("cancelled");

      const rows = (await database`
        SELECT id, status, result, completed_at
        FROM approval_requests
        WHERE id IN (${approvalId}, ${otherId})
        ORDER BY id`) as {
        id: string;
        status: string;
        result: { content?: string; error?: string } | null;
        completed_at: Date | null;
      }[];
      const cancelled = rows.find((row) => row.id === approvalId);
      const untouched = rows.find((row) => row.id === otherId);
      expect(cancelled?.status).toBe("completed");
      expect(cancelled?.completed_at).not.toBeNull();
      expect(cancelled?.result?.error).toContain("cancelled");
      expect(cancelled?.result?.content).toContain("cancelled");
      expect(untouched?.status).toBe("pending");
      expect(untouched?.result).toBeNull();
      expect(untouched?.completed_at).toBeNull();
    } finally {
      await database`DELETE FROM approval_requests WHERE id IN (${approvalId}, ${otherId})`;
      await database`DELETE FROM agent_hermes_runs WHERE openbot_run_id = ${runId}`;
      await database`DELETE FROM users WHERE id = ${owner}`;
      await runs.close();
      await database.close();
    }
  },
);
