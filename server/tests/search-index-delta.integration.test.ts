import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SQL } from "bun";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { testDatabaseUrl } from "./support/database";

/**
 * #249, first slice: `thread_message_search` is updated by difference, not rebuilt.
 *
 * The old `saveRun` upserted every searchable message on every save. On a 4.071-message
 * conversation that was 8.142 index updates and ~80 MB of WAL per run, almost all for rows that
 * had not changed. These tests prove the three outcomes the request names: a run with no new
 * message writes nothing, two new messages write two rows, and an edited or deleted message
 * touches only its row.
 *
 * The probe trigger counts the actual INSERT/UPDATE/DELETE statements the store makes. Checking
 * the final rows alone would pass even if the old code rewrote everything.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!configured)("thread_message_search delta", () => {
  const url = testDatabaseUrl();
  const sql = new SQL(url);
  const local = new LocalIntelligence(url);
  const prefix = `search-delta-${randomUUID()}`;
  const userId = `${prefix}-user`;
  const agentId = `${prefix}-agent`;
  const threadId = `${prefix}-thread`;
  const id = randomUUID().replaceAll("-", "").slice(0, 12);
  const probeTable = `sdp_${id}`;
  const probeFunction = `sdp_fn_${id}`;

  const ops = async (): Promise<Record<string, number>> => {
    const rows = (await sql.unsafe(
      `SELECT op, count(*)::int AS count FROM "${probeTable}" GROUP BY op ORDER BY op`,
    )) as Array<{ op: string; count: number }>;
    return Object.fromEntries(rows.map((row) => [row.op, row.count]));
  };
  const clearOps = async () => {
    await sql.unsafe(`DELETE FROM "${probeTable}"`);
  };
  const rows = async () => {
    return (await sql`
      SELECT message_id, text, ordinal
      FROM thread_message_search
      WHERE thread_id = ${threadId}
      ORDER BY ordinal, message_id`) as Array<{
      message_id: string;
      text: string;
      ordinal: number;
    }>;
  };
  const save = async (messages: unknown[], runId: string) => {
    await local.saveRun({
      runId,
      threadId,
      agentId,
      parentRunId: null,
      events: [],
      messages,
      createdAt: Date.parse("2026-11-18T10:00:00.000Z"),
      status: "done",
      userId,
    });
  };

  const first = {
    id: `${prefix}-m1`,
    role: "user",
    content: "O projeto atlas foi aprovado.",
    createdAt: "2026-11-18T10:00:00.000Z",
  };
  const second = {
    id: `${prefix}-m2`,
    role: "assistant",
    content: "A reunião confirmou o atlas.",
    createdAt: "2026-11-18T10:00:01.000Z",
  };

  beforeAll(async () => {
    await local.createThread({ threadId, userId, agentId });
    await sql.unsafe(`CREATE TABLE "${probeTable}" (op text NOT NULL)`);
    await sql.unsafe(`
      CREATE OR REPLACE FUNCTION "${probeFunction}"() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'DELETE' AND OLD.thread_id = '${threadId}')
           OR (TG_OP <> 'DELETE' AND NEW.thread_id = '${threadId}') THEN
          INSERT INTO "${probeTable}" (op) VALUES (TG_OP);
        END IF;
        IF TG_OP = 'DELETE' THEN
          RETURN OLD;
        END IF;
        RETURN NEW;
      END;
      $$`);
    await sql.unsafe(
      `CREATE TRIGGER "${probeFunction}_trigger"
       AFTER INSERT OR UPDATE OR DELETE ON thread_message_search
       FOR EACH ROW EXECUTE FUNCTION "${probeFunction}"()`,
    );
  }, 120_000);

  afterAll(async () => {
    await sql.unsafe(
      `DROP TRIGGER IF EXISTS "${probeFunction}_trigger" ON thread_message_search`,
    );
    await sql.unsafe(`DROP FUNCTION IF EXISTS "${probeFunction}"()`);
    await sql.unsafe(`DROP TABLE IF EXISTS "${probeTable}"`);
    await local.deleteThread({ threadId, userId, agentId });
    await local.close();
    await sql.close();
  });

  test("a first save builds the index, and an unchanged save writes nothing", async () => {
    await save([first, second], `${prefix}-run-1`);
    expect(await rows()).toEqual([
      { message_id: first.id, text: first.content, ordinal: 0 },
      { message_id: second.id, text: second.content, ordinal: 1 },
    ]);
    expect(await ops()).toEqual({ INSERT: 2 });

    await clearOps();
    await save([first, second], `${prefix}-run-2`);
    expect(await ops()).toEqual({});
    expect(await rows()).toHaveLength(2);
  });

  test("two new messages write exactly two rows, after the existing ones", async () => {
    const third = {
      id: `${prefix}-m3`,
      role: "user",
      content: "E o orçamento do atlas?",
      createdAt: "2026-11-18T10:00:02.000Z",
    };
    const fourth = {
      id: `${prefix}-m4`,
      role: "assistant",
      content: "O orçamento foi aprovado também.",
      createdAt: "2026-11-18T10:00:03.000Z",
    };
    await clearOps();
    await save([first, second, third, fourth], `${prefix}-run-3`);
    expect(await ops()).toEqual({ INSERT: 2 });
    const indexed = await rows();
    expect(indexed.map((row) => row.message_id)).toEqual([
      first.id,
      second.id,
      third.id,
      fourth.id,
    ]);
    expect(indexed.map((row) => row.ordinal)).toEqual([0, 1, 2, 3]);
  });

  test("an edited message updates only its row", async () => {
    const edited = {
      ...second,
      content: "A reunião confirmou o orçamento do atlas.",
    };
    await clearOps();
    await save(
      [
        first,
        edited,
        {
          id: `${prefix}-m3`,
          role: "user",
          content: "E o orçamento do atlas?",
          createdAt: "2026-11-18T10:00:02.000Z",
        },
        {
          id: `${prefix}-m4`,
          role: "assistant",
          content: "O orçamento foi aprovado também.",
          createdAt: "2026-11-18T10:00:03.000Z",
        },
      ],
      `${prefix}-run-4`,
    );
    expect(await ops()).toEqual({ UPDATE: 1 });
    const indexed = await rows();
    expect(indexed.find((row) => row.message_id === second.id)?.text).toBe(
      edited.content,
    );
    expect(indexed.find((row) => row.message_id === second.id)?.ordinal).toBe(
      1,
    );
    expect(indexed.find((row) => row.message_id === first.id)?.text).toBe(
      first.content,
    );
    /* The pt-BR vector is regenerated on the update, not on every other row. */
    const found = (await sql`
      SELECT count(*)::int AS count
      FROM thread_message_search
      WHERE thread_id = ${threadId}
        AND tsv @@ websearch_to_tsquery(
          'portuguese'::regconfig,
          openbot_unaccent('reuniao')
        )`) as Array<{ count: number }>;
    expect(found[0]?.count).toBe(1);
  });

  test("a deleted message deletes only its row", async () => {
    const messages = [
      {
        id: `${prefix}-m2`,
        role: "assistant",
        content: "A reunião confirmou o orçamento do atlas.",
        createdAt: "2026-11-18T10:00:01.000Z",
      },
      {
        id: `${prefix}-m3`,
        role: "user",
        content: "E o orçamento do atlas?",
        createdAt: "2026-11-18T10:00:02.000Z",
      },
      {
        id: `${prefix}-m4`,
        role: "assistant",
        content: "O orçamento foi aprovado também.",
        createdAt: "2026-11-18T10:00:03.000Z",
      },
    ];
    await clearOps();
    await save(messages, `${prefix}-run-5`);
    expect(await ops()).toEqual({ DELETE: 1 });
    const indexed = await rows();
    expect(indexed.map((row) => row.message_id)).toEqual([
      `${prefix}-m2`,
      `${prefix}-m3`,
      `${prefix}-m4`,
    ]);
    /* Deleting one row must not renumber the rest. */
    expect(indexed.map((row) => row.ordinal)).toEqual([1, 2, 3]);
  });

  test("a snapshot with no searchable message removes the whole index for the thread", async () => {
    await clearOps();
    await save(
      [{ id: `${prefix}-tool`, role: "tool", content: "ignored" }],
      `${prefix}-run-6`,
    );
    expect(await ops()).toEqual({ DELETE: 3 });
    expect(await rows()).toHaveLength(0);
  });
});
