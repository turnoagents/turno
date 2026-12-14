import { SQL } from "bun";
import { addressOf } from "../db/client";

/**
 * The server's record of what a Bot's Hermes profile learned: the stable ids of its memory entries,
 * the feed of events a run produced, and the memory fingerprint a run took when it acquired the
 * profile lease. Every writer runs under that lease (or the short write lock the memory routes take),
 * so these rows never change under a run.
 */
export type MemoryIdentityRow = { id: string; position: number; hash: string };

export type LearningEventInput = {
  eventId: string;
  threadId: string;
  runId: string;
  botId: string;
  afterMessageId: string | null;
  type: "memory.saved" | "memory.updated" | "skill.proposed" | "skill.created";
  version: number;
  dedupeKey: string;
  payload: Record<string, unknown>;
};

export type LearningEventRow = {
  seq: number;
  eventId: string;
  threadId: string;
  runId: string;
  afterMessageId: string | null;
  type: string;
  version: number;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type SnapshotMemory = {
  id: string;
  file: string;
  hash: string;
  position: number;
  /** The text at acquire time, for the diff a later `memory.updated` carries. */
  text?: string;
};

export type LearningStore = {
  identityRows(botId: string, file: string): Promise<MemoryIdentityRow[]>;
  replaceIdentityRows(
    botId: string,
    file: string,
    rows: MemoryIdentityRow[],
  ): Promise<void>;
  /** Records the events that are new; an event already recorded for this Bot is skipped. */
  recordEvents(events: LearningEventInput[]): Promise<number>;
  /** One recorded event by its identity, for an approval that must inherit its turn. */
  findEvent(input: {
    botId: string;
    type: LearningEventInput["type"];
    dedupeKey: string;
  }): Promise<LearningEventRow | null>;
  listEvents(input: {
    threadId: string;
    after: number;
    limit: number;
  }): Promise<LearningEventRow[]>;
  saveSnapshotMemories(
    runId: string,
    memories: SnapshotMemory[],
  ): Promise<void>;
  snapshotOf(runId: string): Promise<{
    botId: string;
    threadId: string;
    messageId: string | null;
    memories: SnapshotMemory[] | null;
  } | null>;
  /** Whether a person may see this conversation: they own a mapping to it. */
  conversationIsOwnedBy(threadId: string, userId: string): Promise<boolean>;
  close(): Promise<void>;
};

/**
 * A jsonb parameter. Bun's SQL binds a stringified value as a JSON string, which Postgres stores as a
 * scalar; `json()` binds the value itself. The runtime has it; the type declarations do not.
 */
function jsonValue(sql: SQL, value: unknown): unknown {
  return (sql as unknown as { json(value: unknown): unknown }).json(value);
}

/** One feed row, whether it came from the page query or from the approval's lookup. */
function rowOf(row: Record<string, unknown>): LearningEventRow {
  return {
    seq: Number(row.seq),
    eventId: row.event_id as string,
    threadId: row.thread_id as string,
    runId: row.run_id as string,
    afterMessageId: (row.after_message_id as string | null) ?? null,
    type: row.type as string,
    version: row.version as number,
    payload: row.payload as Record<string, unknown>,
    createdAt: new Date(row.created_at as Date).toISOString(),
  };
}

const shared = new Map<string, LearningStore>();

export function createLearningStore(databaseUrl: string): LearningStore {
  const existing = shared.get(databaseUrl);
  if (existing) return existing;
  const sql = new SQL({ ...addressOf(databaseUrl), max: 3 });

  const store: LearningStore = {
    async identityRows(botId, file) {
      const rows = await sql`
        SELECT id, position, hash FROM agent_hermes_memory_entry
        WHERE bot_id = ${botId} AND file = ${file}
        ORDER BY position`;
      return rows.map((row: Record<string, unknown>) => ({
        id: row.id as string,
        position: row.position as number,
        hash: row.hash as string,
      }));
    },

    async replaceIdentityRows(botId, file, rows) {
      await sql.begin(async (tx) => {
        await tx`DELETE FROM agent_hermes_memory_entry WHERE bot_id = ${botId} AND file = ${file}`;
        for (const row of rows)
          await tx`INSERT INTO agent_hermes_memory_entry (id, bot_id, file, position, hash)
            VALUES (${row.id}, ${botId}, ${file}, ${row.position}, ${row.hash})`;
      });
    },

    async recordEvents(events) {
      if (events.length === 0) return 0;
      let inserted = 0;
      await sql.begin(async (tx) => {
        for (const event of events) {
          const rows = await tx`
            INSERT INTO learning_events
              (event_id, thread_id, run_id, bot_id, after_message_id, type, version, dedupe_key, payload)
            VALUES (${event.eventId}, ${event.threadId}, ${event.runId}, ${event.botId},
              ${event.afterMessageId}, ${event.type}, ${event.version}, ${event.dedupeKey},
              ${jsonValue(sql, event.payload)})
            ON CONFLICT (bot_id, type, dedupe_key) DO NOTHING
            RETURNING event_id`;
          inserted += rows.length;
        }
      });
      return inserted;
    },

    async findEvent({ botId, type, dedupeKey }) {
      const [row] = await sql`
        SELECT seq, event_id, thread_id, run_id, after_message_id, type, version, payload, created_at
        FROM learning_events
        WHERE bot_id = ${botId} AND type = ${type} AND dedupe_key = ${dedupeKey}
        LIMIT 1`;
      return row ? rowOf(row) : null;
    },

    async listEvents({ threadId, after, limit }) {
      const rows = await sql`
        SELECT seq, event_id, thread_id, run_id, after_message_id, type, version, payload, created_at
        FROM learning_events
        WHERE thread_id = ${threadId} AND seq > ${after}
        ORDER BY seq
        LIMIT ${limit}`;
      return rows.map(rowOf);
    },

    async saveSnapshotMemories(runId, memories) {
      await sql`UPDATE agent_hermes_run_snapshot SET memories = ${jsonValue(sql, memories)}
        WHERE run_id = ${runId}`;
    },

    async snapshotOf(runId) {
      const [row] = await sql`
        SELECT bot_id, thread_id, message_id, memories FROM agent_hermes_run_snapshot
        WHERE run_id = ${runId}`;
      if (!row) return null;
      return {
        botId: row.bot_id as string,
        threadId: row.thread_id as string,
        messageId: (row.message_id as string | null) ?? null,
        memories: (row.memories as SnapshotMemory[] | null) ?? null,
      };
    },

    async conversationIsOwnedBy(threadId, userId) {
      const rows = await sql`
        SELECT 1 FROM intelligence_channel_mappings
        WHERE thread_id = ${threadId} AND user_id = ${userId}
        LIMIT 1`;
      return rows.length === 1;
    },

    async close() {
      shared.delete(databaseUrl);
      await sql.close();
    },
  };
  shared.set(databaseUrl, store);
  return store;
}
