#!/usr/bin/env bun
/**
 * Rebuild the conversation search index from the durable thread snapshots.
 *
 * It is deliberately NOT run at boot: a deployment can start serving before a large backfill
 * finishes, and a boot that waits on every thread is a boot that can time out. Run it once after
 * deploying the migration, or whenever the derived table is distrusted:
 *
 *   bun --env-file=../.env server/scripts/backfill-thread-search.ts
 *
 * Idempotent: every row is an upsert keyed by (thread_id, message_id). It reads the append-only
 * conversation store (#249) and falls back to `local_thread_run.messages` only for a thread that
 * has no rows there yet; it writes `thread_message_search` and changes or sends no message.
 */
import { SQL } from "bun";
import {
  type SearchableMessage,
  searchableMessages,
} from "../src/persistence/local-intelligence";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL must be configured.");
  process.exit(1);
}

const sql = new SQL(databaseUrl);

try {
  const exists = (await sql`
    SELECT to_regclass('thread_message_search') AS table,
           to_regclass('local_thread_message') AS messages`) as {
    table: string | null;
    messages: string | null;
  }[];
  if (!exists[0]?.table) {
    throw new Error(
      "thread_message_search is missing; run the migrations before the backfill.",
    );
  }

  let runs = 0;
  let messages = 0;
  const indexedThreads = new Set<string>();

  /*
   * THE APPEND-ONLY STORE IS THE SOURCE (#249). New turns no longer copy the whole conversation
   * into a run snapshot, so a rebuild that read only snapshots would index the beginning of a new
   * conversation and none of what followed. One row per message here, in ordinal order.
   */
  if (exists[0]?.messages) {
    const appendOnly = (await sql`
      SELECT msg.thread_id, msg.agent_id, msg.role, msg.ordinal, msg.payload, msg.created_at
      FROM local_thread_message msg
      INNER JOIN local_thread thread ON thread.id = msg.thread_id
      WHERE thread.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM intelligence_channel_mappings mapping
          INNER JOIN channels channel ON channel.id = mapping.channel_id
          WHERE mapping.thread_id = msg.thread_id
            AND channel.deleted_at IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1
          FROM group_bot_threads group_thread
          INNER JOIN channels channel ON channel.id = group_thread.channel_id
          WHERE group_thread.thread_id = msg.thread_id
            AND channel.deleted_at IS NOT NULL
        )
      ORDER BY msg.thread_id ASC, msg.ordinal ASC`) as {
      thread_id: string;
      agent_id: string;
      role: string;
      ordinal: number;
      payload: unknown;
      created_at: Date;
    }[];
    for (const row of appendOnly) {
      const payload =
        typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
      const searchable = searchableMessages(
        [payload],
        new Date(row.created_at),
      );
      if (searchable.length === 0) continue;
      await sql`
        INSERT INTO thread_message_search
          (thread_id, message_id, agent_id, role, text, created_at, ordinal)
        VALUES (${row.thread_id}, ${searchable[0]?.messageId ?? ""}, ${row.agent_id},
                ${row.role}, ${searchable[0]?.text ?? ""}, ${new Date(row.created_at)},
                ${row.ordinal})
        ON CONFLICT (thread_id, message_id) DO UPDATE SET
          agent_id = EXCLUDED.agent_id,
          role = EXCLUDED.role,
          text = EXCLUDED.text,
          created_at = EXCLUDED.created_at,
          ordinal = EXCLUDED.ordinal`;
      if (!indexedThreads.has(row.thread_id)) {
        indexedThreads.add(row.thread_id);
        runs += 1;
      }
      messages += 1;
    }
  }

  /*
   * A soft-deleted thread or a live thread in a soft-deleted channel is not a conversation any
   * more. The backfill must not put its text back, whatever the run journal still holds. Threads
   * already covered by the append-only store are skipped here.
   */
  const rows = (await sql`
    SELECT run.run_id, run.thread_id, run.agent_id, run.created_at, run.messages
    FROM local_thread_run run
    INNER JOIN local_thread thread ON thread.id = run.thread_id
    WHERE thread.deleted_at IS NULL
      AND jsonb_typeof(run.messages) = 'array'
      AND jsonb_array_length(run.messages) > 0
      AND NOT EXISTS (
        SELECT 1 FROM local_thread_message msg
        WHERE msg.thread_id = run.thread_id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM intelligence_channel_mappings mapping
        INNER JOIN channels channel ON channel.id = mapping.channel_id
        WHERE mapping.thread_id = run.thread_id
          AND channel.deleted_at IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1
        FROM group_bot_threads group_thread
        INNER JOIN channels channel ON channel.id = group_thread.channel_id
        WHERE group_thread.thread_id = run.thread_id
          AND channel.deleted_at IS NOT NULL
      )
    ORDER BY run.seq ASC`) as {
    run_id: string;
    thread_id: string;
    agent_id: string;
    created_at: Date;
    messages: unknown;
  }[];

  for (const row of rows) {
    const stored = Array.isArray(row.messages)
      ? row.messages
      : typeof row.messages === "string"
        ? JSON.parse(row.messages)
        : [];
    const searchable: SearchableMessage[] = searchableMessages(
      stored,
      new Date(row.created_at),
    );
    if (searchable.length === 0) continue;
    await sql`
      INSERT INTO thread_message_search
        (thread_id, message_id, agent_id, role, text, created_at, ordinal)
      SELECT ${row.thread_id}, item.message_id, ${row.agent_id}, item.role, item.text,
             item.created_at, item.ordinal
      FROM jsonb_to_recordset(${JSON.stringify(
        searchable.map((message) => ({
          message_id: message.messageId,
          role: message.role,
          text: message.text,
          created_at: message.createdAt,
          ordinal: message.ordinal,
        })),
      )}::text::jsonb)
        AS item(message_id text, role text, text text, created_at timestamptz, ordinal integer)
      ON CONFLICT (thread_id, message_id) DO UPDATE SET
        agent_id = EXCLUDED.agent_id,
        role = EXCLUDED.role,
        text = EXCLUDED.text,
        created_at = EXCLUDED.created_at,
        ordinal = EXCLUDED.ordinal`;
    runs += 1;
    messages += searchable.length;
  }

  /* Derived rows whose thread no longer exists are not part of any conversation. */
  const removed = await sql`
    DELETE FROM thread_message_search search
    WHERE NOT EXISTS (
      SELECT 1 FROM local_thread thread
      WHERE thread.id = search.thread_id AND thread.deleted_at IS NULL
    )
    OR EXISTS (
      SELECT 1
      FROM intelligence_channel_mappings mapping
      INNER JOIN channels channel ON channel.id = mapping.channel_id
      WHERE mapping.thread_id = search.thread_id
        AND channel.deleted_at IS NOT NULL
    )
    OR EXISTS (
      SELECT 1
      FROM group_bot_threads group_thread
      INNER JOIN channels channel ON channel.id = group_thread.channel_id
      WHERE group_thread.thread_id = search.thread_id
        AND channel.deleted_at IS NOT NULL
    )`;

  console.log(
    JSON.stringify({
      type: "thread-search-backfill",
      runs,
      messages,
      removed: removed.count,
    }),
  );
} finally {
  await sql.close();
}
