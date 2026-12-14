/**
 * PostgreSQL stand-in for the parts of `CopilotKitIntelligence` this server calls when the hosted
 * service is not used.
 *
 * The open runtime keeps live runs in memory; `PostgresAgentRunner` writes every finished run here
 * and hydrates a thread back before it is read or continued. The methods below cover the thread,
 * message and lock surface used by the runtime's local endpoints and by headless turns. Memory is
 * deliberately not here: `getRuntimeEntitlements` reports "not entitled", so OpenBot keeps memory in
 * its own tables exactly as it does for an unentitled Intelligence deployment. Learning is a stub.
 *
 * Adapted from jvkassi/synelia-bot (MIT).
 */
import { createHash } from "node:crypto";
import { withoutInternalMessages } from "@openbot/shared/handoff-markers";
import { withoutQuote } from "@openbot/shared/quote";
import { SQL } from "bun";
import { addressOf } from "../db/client";
import { broadTsQueryText, strictTsQueryText } from "../memory/search";
import { LOCAL_PERSISTENCE_DDL } from "./schema";
import {
  computeThreadMessageDelta,
  hashMessagePayload,
  isInternalMessageId,
  normalizeThreadMessages,
  type StoredThreadMessageRow,
} from "./thread-messages";

export class LocalPersistenceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    // The runtime's client uses this name; `isLockConflict` in the toolkit reads status 409.
    this.name = "PlatformRequestError";
  }
}

type ThreadMessagesPage = {
  messages: unknown[];
  messageTimes: Record<string, string>;
  nextCursor: string | null;
  /** The `local_thread_run.seq` page 1 came from; page 2 sends it back. */
  snapshot: number | null;
};

export type LocalThreadSummary = {
  id: string;
  name: string | null;
  agentId: string;
  createdById: string;
  organizationId: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
};

/** How long a read waits for a write already running in its conversation (#699 r3). */
const READ_WRITE_WAIT_MS = 2_000;

export type StoredRun = {
  runId: string;
  threadId: string;
  agentId: string;
  parentRunId: string | null;
  events: unknown[];
  messages: unknown[];
  createdAt: number;
};

/** One message as the search index keeps it: the words, who said them, and when. */
export type SearchableMessage = {
  messageId: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  ordinal: number;
};

/**
 * The user and assistant text of a stored message snapshot, for `thread_message_search`.
 *
 * THE STORE IS JSON AND THE INDEX IS TEXT. A run's snapshot can hold text parts, tool calls, A2UI
 * payloads and provider artefacts; only a person's or a Bot's prose is searchable. Tool arguments
 * and results are deliberately left out: they are not what somebody remembers saying, and some of
 * them carry data the person never saw. A turn with no prose contributes nothing.
 *
 * `createdAt` comes from the message when the runtime wrote one, otherwise from the run's own time;
 * `ordinal` keeps messages written in the same second in their conversation order.
 */
export function searchableMessages(
  messages: readonly unknown[],
  fallbackAt: Date | number,
): SearchableMessage[] {
  const fallback = new Date(fallbackAt);
  return messages.flatMap((value, ordinal) => {
    if (!value || typeof value !== "object") return [];
    const message = value as {
      id?: unknown;
      role?: unknown;
      content?: unknown;
      createdAt?: unknown;
    };
    if (message.role !== "user" && message.role !== "assistant") return [];
    if (typeof message.id !== "string" || !message.id) return [];
    const text = searchableText(message.content);
    if (!text) return [];
    const parsed = message.createdAt
      ? new Date(message.createdAt as string | number)
      : fallback;
    const createdAt = Number.isNaN(parsed.getTime()) ? fallback : parsed;
    return [
      {
        messageId: message.id,
        role: message.role,
        text,
        createdAt: createdAt.toISOString(),
        ordinal,
      },
    ];
  });
}

/** One row already in `thread_message_search`, as the delta compares it. */
export type StoredSearchRow = {
  message_id: string;
  agent_id: string;
  role: string;
  /** `md5(text)`, so comparing does not move the whole conversation through the client. */
  text_hash: string;
  ordinal: number;
};

/** The same digest PostgreSQL's `md5(text)` produces. */
const searchTextHash = (text: string): string =>
  createHash("md5").update(text).digest("hex");

/** What one save has to write so the search index matches the snapshot. */
export type SearchIndexDelta = {
  insert: Array<{
    messageId: string;
    role: SearchableMessage["role"];
    text: string;
    createdAt: string;
    ordinal: number;
  }>;
  update: Array<{
    messageId: string;
    agentId: string;
    role: SearchableMessage["role"];
    text: string;
  }>;
  remove: string[];
};

/**
 * The ids as a JSON array for `jsonb_array_elements_text`. The production log showed the driver
 * handing a single id as text (`malformed array literal: "<uuid>"`), so accept a scalar too and
 * never rely on a `::text[]` cast of a bound value.
 */
export function searchIndexRemoveIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value.length > 0) return [value];
  return [];
}

/**
 * The difference between the search index and the snapshot's searchable messages.
 *
 * THE SNAPSHOT IS THE WHOLE CONVERSATION. `searchableMessages` already treats it that way; the
 * latest snapshot is what `/messages` returns and what the backfill reads. So a message that is no
 * longer in it was deleted, and its index row goes. A run that adds nothing returns three empty
 * lists and the caller writes nothing.
 *
 * AN EXISTING ROW KEEPS ITS `ordinal` AND `created_at`. The search orders by rank, then
 * `created_at`, then `ordinal`, then id; deleting one message must not renumber every later row (the
 * request is “only its line”). A new message gets the next ordinal — or, on a first build, the
 * snapshot's own position — so the first index has the conversation order without gaps for
 * non-searchable turns. `created_at` stays the first time the message was indexed; an edit changes
 * the words, not when the person said them.
 */
export function searchIndexDelta(
  stored: readonly StoredSearchRow[],
  incoming: readonly SearchableMessage[],
  agentId: string,
): SearchIndexDelta {
  const byId = new Map(stored.map((row) => [row.message_id, row]));
  /*
   * A repeated id in one snapshot is not two messages. The old upsert kept the last copy; keep that
   * behaviour but keep its first position, so the insert order still follows the conversation.
   */
  const unique = new Map<string, SearchableMessage>();
  for (const message of incoming) unique.set(message.messageId, message);

  const firstBuild = stored.length === 0;
  let nextOrdinal = stored.reduce(
    (highest, row) => Math.max(highest, row.ordinal),
    -1,
  );
  const insert: SearchIndexDelta["insert"] = [];
  const update: SearchIndexDelta["update"] = [];
  for (const message of unique.values()) {
    const row = byId.get(message.messageId);
    if (!row) {
      let ordinal = message.ordinal;
      if (!firstBuild) {
        nextOrdinal += 1;
        ordinal = nextOrdinal;
      }
      insert.push({
        messageId: message.messageId,
        role: message.role,
        text: message.text,
        createdAt: message.createdAt,
        ordinal,
      });
      continue;
    }
    if (
      row.agent_id !== agentId ||
      row.role !== message.role ||
      row.text_hash !== searchTextHash(message.text)
    )
      update.push({
        messageId: message.messageId,
        agentId,
        role: message.role,
        text: message.text,
      });
  }
  return {
    insert,
    update,
    remove: stored
      .filter((row) => !unique.has(row.message_id))
      .map((row) => row.message_id),
  };
}

/**
 * The prose of an AG-UI message's content, whether it is a string or a list of text parts.
 *
 * WITHOUT THE QUOTE (#474 review). A quoted reply carries the other message's first sentence under
 * `[In reply to: "…"]`, written for the model and not for a search result: indexed, it made a person's
 * search for the Bot's words find the message that answered them, and it put an English tag in the
 * snippet. What is searchable is what was said.
 */
function searchableText(content: unknown): string {
  if (typeof content === "string") return withoutQuote(content).trim();
  if (!Array.isArray(content)) return "";
  return withoutQuote(
    content
      .flatMap((part) => {
        if (typeof part === "string") return [part];
        if (!part || typeof part !== "object") return [];
        const text = (part as { text?: unknown }).text;
        return typeof text === "string" ? [text] : [];
      })
      .join(" "),
  ).trim();
}

type ThreadRow = {
  id: string;
  user_id: string;
  agent_id: string;
  name: string | null;
  archived: boolean;
  created_at: Date;
  updated_at: Date;
  last_run_at: Date | null;
};

const iso = (value: Date | string | null | undefined) =>
  value ? new Date(value).toISOString() : undefined;

const jsonArray = (value: unknown) =>
  (Array.isArray(value)
    ? value
    : typeof value === "string"
      ? JSON.parse(value)
      : []) as unknown[];

function toSummary(row: ThreadRow): LocalThreadSummary {
  return {
    id: row.id,
    name: row.name,
    agentId: row.agent_id,
    createdById: row.user_id,
    organizationId: "",
    archived: row.archived,
    createdAt: iso(row.created_at) as string,
    updatedAt: iso(row.updated_at) as string,
    ...(row.last_run_at ? { lastRunAt: iso(row.last_run_at) } : {}),
  };
}

const NOOP_UNSUBSCRIBE = () => () => {};
const SERVER_OWNER = "local-server";

/**
 * The DDL runs once per process and database. `CREATE TABLE IF NOT EXISTS` is cheap, but a new
 * instance per test would still queue on the same catalog locks; one promise per URL avoids that.
 */
const schemaReady = new Map<string, Promise<unknown>>();
function ensureSchema(key: string, run: () => Promise<unknown>) {
  let pending = schemaReady.get(key);
  if (!pending) {
    pending = run().catch((error: unknown) => {
      schemaReady.delete(key);
      throw error;
    });
    schemaReady.set(key, pending);
  }
  return pending;
}

export class LocalIntelligence {
  readonly local = true as const;
  readonly #sql: SQL;
  /**
   * A pool of its own for the reads behind a conversation screen (#699).
   *
   * THE RUN'S SAVE TAKES EVERY CONNECTION. Each streamed event upserts the run's whole snapshot and
   * diffs the search copy, and those writes share one five-connection pool with the reader. With
   * three turns writing, `GET /api/runtime/threads/:id/messages` waited for a connection and the
   * app gave up at 15 s; measured under five concurrent saves, the page took 3.3 s while the same
   * read on a separate pool took 44 ms. Two connections reserved for reads keep a screen opening
   * while runs write, and bound how much of the writer's backlog a read can sit behind.
   */
  readonly #read: SQL;
  /**
   * The write not finished yet in each conversation (#699 r3).
   *
   * THE READ POOL IS FAST BUT NOT ORDERED WITH THE WRITER. A save that is still committing when a
   * read starts is invisible to it, and the screen showed the message before the last one — the
   * same "the last message disappeared" class the single pool had hidden by making the read wait
   * behind the write. Reads for a conversation with a write in flight wait for that write, bounded
   * by {@link READ_WRITE_WAIT_MS}; other conversations read at once. The tail is settled-safe so a
   * failed write is the caller's rejection, not an unhandled one here.
   */
  readonly #pendingWrites = new Map<string, Set<Promise<void>>>();
  #ready: Promise<void> | undefined;
  readonly #expireLocksAtBoot: boolean;
  readonly #schemaKey: string;
  readonly #threadListeners = new Set<(change: ThreadChange) => void>();

  constructor(
    databaseUrl: string,
    options: { expireLocksAtBoot?: boolean; sql?: SQL; read?: SQL } = {},
  ) {
    this.#sql = options.sql ?? new SQL({ ...addressOf(databaseUrl), max: 5 });
    this.#read =
      options.read ??
      options.sql ??
      new SQL({ ...addressOf(databaseUrl), max: 2 });
    this.#schemaKey = databaseUrl;
    this.#expireLocksAtBoot = options.expireLocksAtBoot ?? true;
  }

  ready(): Promise<void> {
    this.#ready ??= ensureSchema(this.#schemaKey, () =>
      this.#sql.unsafe(LOCAL_PERSISTENCE_DDL),
    )
      .then(async () => {
        // A run left `running` by a process that died is not running now. Its input messages are
        // already stored, so the person still sees the question after the restart.
        const lost = await this.#sql`
          UPDATE local_thread_run SET status = 'lost' WHERE status = 'running'`;
        if (lost.count > 0)
          console.info(
            JSON.stringify({
              type: "local-persistence-runs-marked-lost",
              count: lost.count,
            }),
          );
        if (!this.#expireLocksAtBoot) return;
        // At boot no turn in this process can hold a lock. The row stays so the page can show
        // that the previous turn was interrupted; acquire accepts an expired row.
        const cleared = await this.#sql`
          UPDATE local_thread_lock SET expires_at = now() WHERE expires_at > now()`;
        if (cleared.count > 0)
          console.info(
            JSON.stringify({
              type: "local-persistence-stale-locks-expired",
              count: cleared.count,
            }),
          );
      })
      .catch((error: unknown) => {
        this.#ready = undefined;
        throw error;
      });
    return this.#ready;
  }

  async close(): Promise<void> {
    if (shared === this) shared = undefined;
    await Promise.allSettled(
      [...this.#pendingWrites.values()].flatMap((pending) =>
        [...pending].map((write) => Promise.race([write, this.#writeWait()])),
      ),
    );
    await Promise.all([this.#sql.close(), this.#read.close()]);
  }

  /** Remember a write already running in its conversation for readers that arrive meanwhile. */
  #trackWrite<T>(threadId: string, write: () => Promise<T>): Promise<T> {
    const started = write();
    const settled = started.then(
      () => undefined,
      () => undefined,
    );
    const pending = this.#pendingWrites.get(threadId) ?? new Set();
    pending.add(settled);
    this.#pendingWrites.set(threadId, pending);
    void settled.then(() => {
      pending.delete(settled);
      if (pending.size === 0 && this.#pendingWrites.get(threadId) === pending)
        this.#pendingWrites.delete(threadId);
    });
    return started;
  }

  /** Bounded so a read can never go back to waiting fifteen seconds for a write. */
  #writeWait(): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, READ_WRITE_WAIT_MS);
      (timer as { unref?: () => void }).unref?.();
    });
  }

  /** Wait for the write already running in this conversation, at most {@link READ_WRITE_WAIT_MS}. */
  async #awaitWrite(threadId: string): Promise<void> {
    const pending = this.#pendingWrites.get(threadId);
    if (!pending || pending.size === 0) return;
    await Promise.race([Promise.allSettled([...pending]), this.#writeWait()]);
  }

  onThreadChange(listener: (change: ThreadChange) => void): () => void {
    this.#threadListeners.add(listener);
    return () => this.#threadListeners.delete(listener);
  }

  #emit(change: ThreadChange) {
    for (const listener of this.#threadListeners) listener(change);
  }

  // ---- runtime client surface that never reaches a hosted service -------------------------------
  onThreadCreated = NOOP_UNSUBSCRIBE;
  onThreadUpdated = NOOP_UNSUBSCRIBE;
  onThreadDeleted = NOOP_UNSUBSCRIBE;

  ɵgetApiUrl() {
    return "local://postgres";
  }
  ɵgetRunnerWsUrl() {
    return "";
  }
  ɵgetClientWsUrl() {
    return "";
  }
  ɵgetChannelsWsUrl() {
    return "";
  }
  ɵgetRunnerAuthToken() {
    return "";
  }
  ɵgetApiKey() {
    return "";
  }
  ɵgetLearningContainerId() {
    return undefined;
  }
  ɵisEnterpriseLearningEnabled() {
    return false;
  }

  async getRuntimeEntitlements(): Promise<never> {
    throw new LocalPersistenceError(
      "This deployment stores conversations locally and does not use CopilotKit Intelligence.",
      501,
    );
  }
  async getLearnedSkillsSnapshot(): Promise<never> {
    throw new LocalPersistenceError("Learning is unavailable locally.", 501);
  }
  async getLearnedSkillsSnapshots(): Promise<never[]> {
    return [];
  }
  async getInspectorMetadata() {
    return undefined;
  }
  async getInspectorLearning(): Promise<never> {
    throw new LocalPersistenceError("Learning is unavailable locally.", 501);
  }
  async ɵconnectTrajectory(): Promise<never> {
    throw new LocalPersistenceError(
      "Trajectories are unavailable locally.",
      501,
    );
  }

  /**
   * The Learning management surface. It exists so callers that probe it can start and report
   * "unavailable" instead of crashing on a missing property; every operation refuses locally.
   */
  readonly experimental = {
    learning: {
      getLearningContainer: async (): Promise<never> => {
        throw new LocalPersistenceError(
          "Learning is unavailable locally.",
          501,
        );
      },
      listLearningRuns: async (): Promise<never> => {
        throw new LocalPersistenceError(
          "Learning is unavailable locally.",
          501,
        );
      },
      startLearningRun: async (): Promise<never> => {
        throw new LocalPersistenceError(
          "Learning is unavailable locally.",
          501,
        );
      },
      listLearningCandidates: async (): Promise<never> => {
        throw new LocalPersistenceError(
          "Learning is unavailable locally.",
          501,
        );
      },
      getLearningCandidate: async (): Promise<never> => {
        throw new LocalPersistenceError(
          "Learning is unavailable locally.",
          501,
        );
      },
      getLearningInsightEvidence: async (): Promise<never> => {
        throw new LocalPersistenceError(
          "Learning is unavailable locally.",
          501,
        );
      },
      reviewLearningCandidate: async (): Promise<never> => {
        throw new LocalPersistenceError(
          "Learning is unavailable locally.",
          501,
        );
      },
    },
  };

  async listMemories() {
    return { memories: [] };
  }
  /**
   * Local PostgreSQL relevance recall for Turno on macOS (#747).
   * Mirrors `store.ts` bilingual `websearch_to_tsquery` + `ts_rank_cd` with `updated_at DESC`
   * tie-breaker and falls back to case/accent-insensitive substring match when full-text misses.
   */
  async recallMemories(input?: {
    userId?: string;
    query?: string;
    limit?: number;
  }) {
    const userId = input?.userId?.trim();
    const rawQuery = (input?.query ?? "").replaceAll("\u0000", " ").trim();
    if (!userId || !rawQuery) return { memories: [] };
    const maxRows = Math.max(1, Math.min(100, Math.floor(input?.limit ?? 20)));
    const strictTerm = strictTsQueryText(rawQuery);
    const broadTerm = broadTsQueryText(rawQuery);
    if (!strictTerm && !broadTerm) return { memories: [] };
    try {
      const rows = (await this.#read`
        SELECT
          id,
          content,
          (
            coalesce(ts_rank_cd(tsv, websearch_to_tsquery('portuguese'::regconfig, openbot_unaccent(${strictTerm})) || websearch_to_tsquery('english'::regconfig, openbot_unaccent(${strictTerm}))), 0) * 2 +
            coalesce(ts_rank_cd(tsv, websearch_to_tsquery('portuguese'::regconfig, openbot_unaccent(${broadTerm})) || websearch_to_tsquery('english'::regconfig, openbot_unaccent(${broadTerm}))), 0)
          )::float8 AS score
        FROM personal_memories
        WHERE owner_user_id = ${userId}
          AND enabled = true
          AND deleted_at IS NULL
          AND tsv @@ (
            websearch_to_tsquery('portuguese'::regconfig, openbot_unaccent(${strictTerm})) ||
            websearch_to_tsquery('english'::regconfig, openbot_unaccent(${strictTerm})) ||
            websearch_to_tsquery('portuguese'::regconfig, openbot_unaccent(${broadTerm})) ||
            websearch_to_tsquery('english'::regconfig, openbot_unaccent(${broadTerm}))
          )
        ORDER BY score DESC, updated_at DESC
        LIMIT ${maxRows}
      `) as Array<{ id: string; content: string; score: number }>;
      if (rows.length > 0) {
        return { memories: rows };
      }
      // Substring fallback when full-text lexemes find nothing.
      const fallbackRows = (await this.#read`
        SELECT id, content, 0.0::float8 AS score
        FROM personal_memories
        WHERE owner_user_id = ${userId}
          AND enabled = true
          AND deleted_at IS NULL
          AND strpos(lower(openbot_unaccent(content)), lower(openbot_unaccent(${rawQuery}))) > 0
        ORDER BY updated_at DESC
        LIMIT ${maxRows}
      `) as Array<{ id: string; content: string; score: number }>;
      return { memories: fallbackRows };
    } catch {
      return { memories: [] };
    }
  }
  async createMemory(): Promise<never> {
    throw new LocalPersistenceError(
      "Memory is stored in Turno tables locally.",
      501,
    );
  }
  async updateMemory(): Promise<never> {
    throw new LocalPersistenceError(
      "Memory is stored in Turno tables locally.",
      501,
    );
  }
  async removeMemory(): Promise<void> {}
  async ɵsubscribeToThreads() {
    return { joinToken: "" };
  }
  async ɵsubscribeToMemories() {
    return {};
  }
  async annotate() {
    return { id: crypto.randomUUID(), duplicate: false };
  }
  async ɵgetManagedChannelAsset(): Promise<never> {
    throw new LocalPersistenceError("No managed channel assets locally.", 404);
  }

  // ---- threads ----------------------------------------------------------------------------------
  async listThreads(params: {
    userId: string;
    agentId?: string;
    includeArchived?: boolean;
    limit?: number;
  }) {
    await this.ready();
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const rows = (await this.#sql`
      SELECT * FROM local_thread
      WHERE user_id = ${params.userId}
        AND deleted_at IS NULL
        AND (${params.agentId ?? null}::text IS NULL OR agent_id = ${params.agentId ?? null})
        AND (${params.includeArchived === true} OR archived = false)
      ORDER BY updated_at DESC
      LIMIT ${limit}`) as ThreadRow[];
    return { threads: rows.map(toSummary), joinCode: "", nextCursor: null };
  }

  async listAllThreads(): Promise<LocalThreadSummary[]> {
    await this.ready();
    const rows = (await this.#sql`
      SELECT * FROM local_thread WHERE deleted_at IS NULL
      ORDER BY updated_at DESC LIMIT 5000`) as ThreadRow[];
    return rows.map(toSummary);
  }

  async createThread(params: {
    threadId: string;
    userId: string;
    agentId: string;
    name?: string;
  }) {
    return (await this.getOrCreateThread(params)).thread;
  }

  async getOrCreateThread(params: {
    threadId: string;
    userId: string;
    agentId: string;
    name?: string;
  }): Promise<{ thread: LocalThreadSummary; created: boolean }> {
    await this.ready();
    const inserted = (await this.#sql`
      INSERT INTO local_thread (id, user_id, agent_id, name)
      VALUES (${params.threadId}, ${params.userId}, ${params.agentId}, ${params.name ?? null})
      ON CONFLICT (id) DO NOTHING
      RETURNING *`) as ThreadRow[];
    if (inserted[0]) {
      const thread = toSummary(inserted[0]);
      this.#emit({ kind: "updated", thread });
      return { thread, created: true };
    }
    const existing = await this.#row(params.threadId);
    if (!existing) throw new LocalPersistenceError("Thread not found.", 404);
    if (existing.user_id !== params.userId)
      throw new LocalPersistenceError("Thread not found.", 404);
    return { thread: toSummary(existing), created: false };
  }

  async #row(threadId: string): Promise<ThreadRow | undefined> {
    const rows = (await this.#read`
      SELECT * FROM local_thread
      WHERE id = ${threadId} AND deleted_at IS NULL`) as ThreadRow[];
    return rows[0];
  }

  async ownerOf(threadId: string): Promise<string | undefined> {
    await this.ready();
    // A write asks this before it saves (#699 r3): it must not depend on a read connection, or the
    // read pool's busy screens would stall the writer that those screens are waiting for.
    const rows = (await this.#sql`
      SELECT user_id FROM local_thread
      WHERE id = ${threadId} AND deleted_at IS NULL`) as {
      user_id: string;
    }[];
    return rows[0]?.user_id;
  }

  /**
   * The Bot a thread belongs to.
   *
   * The redactor needs it to know which Bot-scoped secrets may appear in this thread's text (#725).
   * A thread has one agent for its whole life, so this is the same answer every run has.
   */
  async agentOf(threadId: string): Promise<string | undefined> {
    await this.ready();
    const rows = (await this.#sql`
      SELECT agent_id FROM local_thread
      WHERE id = ${threadId} AND deleted_at IS NULL`) as {
      agent_id: string;
    }[];
    return rows[0]?.agent_id;
  }

  async getThread(params: { threadId: string; userId: string }) {
    await this.ready();
    await this.#awaitWrite(params.threadId);
    const row = await this.#row(params.threadId);
    if (!row || row.user_id !== params.userId)
      throw new LocalPersistenceError("Thread not found.", 404);
    return toSummary(row);
  }

  async updateThread(params: {
    threadId: string;
    userId: string;
    agentId: string;
    updates: { name?: string; archived?: boolean };
  }) {
    await this.getThread(params);
    const rows = (await this.#sql`
      UPDATE local_thread SET
        name = COALESCE(${params.updates.name ?? null}, name),
        archived = COALESCE(${params.updates.archived ?? null}::boolean, archived),
        updated_at = now()
      WHERE id = ${params.threadId}
      RETURNING *`) as ThreadRow[];
    const summary = toSummary(rows[0] as ThreadRow);
    this.#emit({ kind: "updated", thread: summary });
    return summary;
  }

  async archiveThread(params: {
    threadId: string;
    userId: string;
    agentId: string;
  }) {
    await this.updateThread({ ...params, updates: { archived: true } });
  }

  async deleteThread(params: { threadId: string; userId: string }) {
    await this.getThread(params);
    /*
     * The thread is kept (soft delete), so the foreign key's cascade does not fire: the run journal
     * of a conversation the person deleted is deleted here, explicitly, in the same transaction as
     * the soft delete. Keeping it would leave the whole AG-UI stream readable after the conversation
     * was gone, which is exactly the privacy defect this closes.
     */
    await this.#sql.begin(async (tx) => {
      await tx`DELETE FROM local_thread_run WHERE thread_id = ${params.threadId}`;
      await tx`DELETE FROM local_thread_message WHERE thread_id = ${params.threadId}`;
      /*
       * The search index is a second copy of the same words. It has no foreign key to the thread
       * (the persistence DDL may run before the migrations), so the cascade that never fires for a
       * soft delete would not reach it either: removing it here is the only thing that makes the
       * text gone rather than merely hidden from the search query.
       */
      await tx`DELETE FROM thread_message_search WHERE thread_id = ${params.threadId}`;
      await tx`DELETE FROM thread_message_time WHERE thread_id = ${params.threadId}`;
      await tx`UPDATE local_thread SET deleted_at = now() WHERE id = ${params.threadId}`;
    });
    this.#emit({ kind: "deleted", threadId: params.threadId });
  }

  /**
   * Delete run journals older than the retention window.
   *
   * The table holds one row per turn with the whole AG-UI stream; it is evidence for learning and
   * replay, not the conversation. Keeping it for ever is both disk and privacy debt. The window is
   * a parameter so a deployment can choose it; an invalid value falls back to 30 days rather than
   * deleting everything or nothing.
   */
  async sweepRunRetention(
    retentionDays: number,
  ): Promise<{ removed: number; freedBytes: number }> {
    await this.ready();
    const days =
      Number.isInteger(retentionDays) && retentionDays >= 1
        ? retentionDays
        : 30;
    const removed = (await this.#sql`
      DELETE FROM local_thread_run r
      WHERE r.created_at < now() - make_interval(days => ${days})
        /* The newest message snapshot is what /messages draws; it is never removed. */
        AND COALESCE(
          r.seq <> (
            SELECT max(newest.seq)
            FROM local_thread_run newest
            WHERE newest.thread_id = r.thread_id
              AND jsonb_array_length(
                CASE
                  WHEN jsonb_typeof(newest.messages) = 'array' THEN newest.messages
                  ELSE '[]'::jsonb
                END
              ) > 0
          ),
          true
        )
        /* A journal-only notice is not in the serializer's snapshot; keep the run that has it. */
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(r.messages) = 'array' THEN r.messages
              ELSE '[]'::jsonb
            END
          ) AS part
          WHERE jsonb_typeof(part->'delegatedRoutines') = 'array'
            AND jsonb_array_length(part->'delegatedRoutines') > 0
        )
        /*
         * A live conversation's events are replayed by hydrate and consumed by the screen's
         * connectAgent when the thread is reopened. They are only removed for a deleted thread,
         * or for a row that carries no events at all; trimming events is a separate decision.
         */
        AND (
          EXISTS (
            SELECT 1 FROM local_thread t
            WHERE t.id = r.thread_id AND t.deleted_at IS NOT NULL
          )
          OR jsonb_array_length(
            CASE
              WHEN jsonb_typeof(r.events) = 'array' THEN r.events
              ELSE '[]'::jsonb
            END
          ) = 0
        )
      RETURNING r.run_id,
        (coalesce(pg_column_size(r.events), 0) +
         coalesce(pg_column_size(r.messages), 0))::bigint AS bytes`) as Array<{
      run_id: string;
      bytes: string | number;
    }>;
    /*
     * The search copy outlives no conversation. The delete paths remove it in their own transaction;
     * this sweep is the backstop for a thread deleted by a path that predates the index, or by a
     * restore/cleanup that never went through them. It removes only rows whose thread is gone or
     * soft-deleted, never a live conversation's messages.
     */
    await this.#sql`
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
    /*
     * The clock sidecar follows the same lifetime as the conversation (#490). It has no foreign key
     * for the same reason the search copy has none, so a thread deleted by any path, a channel
     * removed or a revoked person is the backstop that removes the times too.
     */
    await this.#sql`
      DELETE FROM thread_message_time clock
      WHERE NOT EXISTS (
        SELECT 1 FROM local_thread thread
        WHERE thread.id = clock.thread_id AND thread.deleted_at IS NULL
      )
      OR EXISTS (
        SELECT 1
        FROM intelligence_channel_mappings mapping
        INNER JOIN channels channel ON channel.id = mapping.channel_id
        WHERE mapping.thread_id = clock.thread_id
          AND channel.deleted_at IS NOT NULL
      )
      OR EXISTS (
        SELECT 1
        FROM group_bot_threads group_thread
        INNER JOIN channels channel ON channel.id = group_thread.channel_id
        WHERE group_thread.thread_id = clock.thread_id
          AND channel.deleted_at IS NOT NULL
      )`;
    await this.#sql`
      DELETE FROM local_thread_message msg
      WHERE NOT EXISTS (
        SELECT 1 FROM local_thread t
        WHERE t.id = msg.thread_id AND t.deleted_at IS NULL
      )
      OR EXISTS (
        SELECT 1
        FROM intelligence_channel_mappings mapping
        INNER JOIN channels channel ON channel.id = mapping.channel_id
        WHERE mapping.thread_id = msg.thread_id
          AND channel.deleted_at IS NOT NULL
      )
      OR EXISTS (
        SELECT 1
        FROM group_bot_threads group_thread
        INNER JOIN channels channel ON channel.id = group_thread.channel_id
        WHERE group_thread.thread_id = msg.thread_id
          AND channel.deleted_at IS NOT NULL
      )`;
    return {
      removed: removed.length,
      // Logical bytes of the columns removed, not the filesystem blocks VACUUM may later reclaim.
      // It is what the sweep freed from the journal, and the number the log reports.
      freedBytes: removed.reduce((total, row) => total + Number(row.bytes), 0),
    };
  }

  async threadRunState(params: { threadId: string; userId: string }) {
    await this.getThread(params);
    const rows = (await this.#sql`
      SELECT
        (SELECT run_id FROM local_thread_lock
          WHERE thread_id = ${params.threadId} AND expires_at > now()) AS locked_run,
        (SELECT l.run_id FROM local_thread_lock l
          WHERE l.thread_id = ${params.threadId} AND l.expires_at <= now()
            AND NOT EXISTS (SELECT 1 FROM local_thread_run r
              WHERE r.thread_id = l.thread_id AND r.run_id = l.run_id)) AS lost_run`) as {
      locked_run: string | null;
      lost_run: string | null;
    }[];
    return {
      lockedRunId: rows[0]?.locked_run ?? null,
      lostRunId: rows[0]?.lost_run ?? null,
    };
  }

  async lastRunError(params: { threadId: string; userId: string }) {
    await this.getThread(params);
    const rows = (await this.#sql`
      SELECT run_id, status, events FROM local_thread_run
      WHERE thread_id = ${params.threadId} ORDER BY seq DESC LIMIT 1`) as {
      run_id: string;
      status: string;
      events: unknown;
    }[];
    const last = rows[0];
    if (last?.status !== "error") return null;
    const event = jsonArray(last.events).find(
      (candidate) => (candidate as { type?: string }).type === "RUN_ERROR",
    ) as { message?: unknown } | undefined;
    return {
      runId: last.run_id,
      message: typeof event?.message === "string" ? event.message : null,
    };
  }

  async getThreadMessages(params: { threadId: string; userId: string }) {
    await this.ready();
    await this.#awaitWrite(params.threadId);
    const row = await this.#row(params.threadId);
    if (!row) return { messages: [], messageTimes: {} };
    if (row.user_id !== params.userId)
      throw new LocalPersistenceError("Thread not found.", 404);
    const appendOnly = (await this.#read`
      SELECT payload FROM local_thread_message
      WHERE thread_id = ${params.threadId}
      ORDER BY ordinal ASC`) as { payload: unknown }[];
    let rawMessages: unknown[];
    if (appendOnly.length > 0) {
      rawMessages = appendOnly.map((entry) => entry.payload);
    } else {
      const runs = (await this.#read`
        SELECT messages FROM local_thread_run
        WHERE thread_id = ${params.threadId} AND jsonb_array_length(messages) > 0
        ORDER BY seq DESC LIMIT 1`) as { messages: unknown }[];
      rawMessages = jsonArray(runs[0]?.messages);
    }
    /*
     * The time map is a sidecar, never a field in the messages (#490). The snapshot is what the
     * runtime hands the model; adding clocks to it would change the protocol.
     *
     * THE INSTRUCTIONS WRITTEN FOR A MODEL ARE NOT PART OF THE CONVERSATION (#622). The snapshot
     * is the runner's own copy of what the agent was given, so it holds the sentence that made a
     * handoff speak ("You asked the Researcher… it never answered… Say this in your own words").
     * Read back as history, that is a turn the person appears to have typed — in English, naming a
     * Bot by its `agent-…` id — and the next run is given it as something they said. Dropped here,
     * where every reader of this store gets it dropped at once: the browser's restore, the
     * channel summary and the delivery of the next hop.
     */
    return {
      messages: withoutInternalMessages(rawMessages as never[]),
      messageTimes: await this.messageTimes(params.threadId),
    };
  }

  /**
   * One page of a thread's history, newest page first (#610).
   *
   * THE PAGE IS SLICED IN POSTGRES. `jsonb_path_query_array` returns only the requested window, so
   * the server does not build the whole message array in JavaScript and the response does not carry
   * it. The cursor is the id of the oldest message already on screen; a new message at the end does
   * not move it, so the next page starts exactly where the previous one stopped.
   *
   * A RUN THAT IS STILL RUNNING HAS NO TRANSCRIPT (#670). The runner writes two rows per turn: at
   * the start, `running`, with exactly the messages the run was given; at the end, `done`, with the
   * thread's snapshot. A run started by a routine or a handoff is given a context window, not the
   * conversation — in the Pixel thread the running run held 50 messages against 430 in the finished
   * one before it. Reading the newest row, running or not, made the cursor (the id of the oldest
   * message on screen) absent from the window, and the route answered 400 "Earlier messages are no
   * longer available." while the agent was working.
   *
   * So the read view is, for an unfinished newest run, the newest finished run that starts at the
   * beginning plus what the later runs added, ids not duplicated. `lost` is the same run after a
   * restart: `ready()` marks every `running` row `lost` at boot, and it is just as partial.
   *
   * A FINISHED RUN CAN BE A CONTEXT WINDOW TOO (#695). A turn that stops at a question can end
   * `done` with the window it was given — 56 messages in a 7,000-message thread — because the runner
   * had no live snapshot to journal. The base is the newest finished run whose first visible message
   * is the thread's first: a full snapshot starts there, a context window starts in the middle. An
   * edit that removes the newest messages still starts at the beginning, so the base is the edited
   * row and an older, larger run cannot bring back what was removed. Base order is kept, and each id
   * takes the content of the newest run that carried it, so a tool result or A2UI message that
   * changed does not stay at the old copy. Nothing a model receives changes here: this is the reader
   * behind "load earlier", and the turn input keeps reading the snapshots it always read
   * (`getThreadMessages`, unchanged, also feeds a hop's history).
   *
   * ONE KNOWN LIMIT: if the person deletes the first message itself, no row starts at `thread_first`
   * any more and the older base is used. That is rare and accepted for now; the alternative is a
   * marker column on the run row.
   */
  async getThreadMessagesPage(params: {
    threadId: string;
    userId: string;
    limit: number;
    cursor?: string;
    snapshot?: number;
  }): Promise<ThreadMessagesPage> {
    await this.ready();
    await this.#awaitWrite(params.threadId);
    const row = await this.#row(params.threadId);
    if (!row)
      return {
        messages: [],
        messageTimes: {},
        nextCursor: null,
        snapshot: null,
      };
    if (row.user_id !== params.userId)
      throw new LocalPersistenceError("Thread not found.", 404);

    const limit = Math.max(1, Math.min(Math.trunc(params.limit), 100));
    let cursor = params.cursor ?? null;
    let page = await this.#historyPage(
      params.threadId,
      limit,
      cursor,
      params.snapshot ?? null,
    );
    /*
     * THE WALK-BACK STAYS ON THE SNAPSHOT PAGE 1 READ (#670). Page 1 may be only tool/reasoning; the
     * pages behind it must come from the same run that produced it. Reading them from "whatever is
     * newest now" made a run ending between two internal reads move the transcript under the walk.
     * When the caller sent a snapshot, that is the pin; when it did not, page 1's answer is.
     */
    const snapshot = params.snapshot ?? page.snapshot;
    /*
     * A PAGE THAT IS ONLY TOOL / REASONING IS NOT AN OPENING. The first page can be the tail of a
     * long turn with no visible message; walking back here gives the screen a page it can draw,
     * instead of an empty conversation with no warning. Bounded so a pathological thread cannot
     * turn one request into an unbounded scan.
     */
    let guard = 0;
    while (
      page.messages.length > 0 &&
      !page.messages.some(visibleHistoryMessage) &&
      page.nextCursor !== null &&
      guard < 20
    ) {
      cursor = page.nextCursor;
      page = await this.#historyPage(params.threadId, limit, cursor, snapshot);
      guard += 1;
    }
    return page;
  }

  /**
   * One page of the transcript at a fixed snapshot. `snapshot` is the run `seq` page 1 used; when it
   * is absent the newest run is used, as before. The cursor is looked up in that snapshot, never in
   * whatever the newest run happens to be now — a run ending or starting between pages is why the
   * cursor used to disappear and the route answered 400.
   */
  /**
   * The page for a thread whose newest (or pinned) run is a finished, whole snapshot, or null when
   * the merge below has to decide. The heavy query is avoided entirely in the common case (#699).
   */
  async #wholeHistoryPage(
    threadId: string,
    limit: number,
    cursor: string | null,
    snapshot: number | null,
  ): Promise<{
    total: number;
    head_seq: number | string;
    end_at: number;
    cursor_ord: number | null;
    messages: unknown;
  } | null> {
    const heads = (await this.#read`
      WITH head AS (
        SELECT seq, status, messages
        FROM local_thread_run
        WHERE thread_id = ${threadId}
          AND jsonb_array_length(messages) > 0
          AND (${snapshot}::bigint IS NULL OR seq = ${snapshot}::bigint)
        ORDER BY seq DESC
        LIMIT 1
      ),
      oldest AS (
        SELECT messages
        FROM local_thread_run
        WHERE thread_id = ${threadId}
          AND jsonb_array_length(messages) > 0
        ORDER BY seq ASC
        LIMIT 1
      )
      SELECT
        head.seq,
        head.status,
        jsonb_array_length(head.messages) AS total,
        COALESCE(
          CASE WHEN head.messages->0->>'id' NOT LIKE 'internal:%'
            THEN head.messages->0->>'id' END,
          (
            SELECT elem->>'id'
            FROM jsonb_array_elements(head.messages) AS elem
            WHERE COALESCE(elem->>'id', '') NOT LIKE 'internal:%'
            LIMIT 1
          )
        ) AS head_first,
        COALESCE(
          CASE WHEN oldest.messages->0->>'id' NOT LIKE 'internal:%'
            THEN oldest.messages->0->>'id' END,
          (
            SELECT elem->>'id'
            FROM jsonb_array_elements(oldest.messages) AS elem
            WHERE COALESCE(elem->>'id', '') NOT LIKE 'internal:%'
            LIMIT 1
          )
        ) AS thread_first,
        EXISTS (
          SELECT 1 FROM jsonb_array_elements(head.messages) AS elem
          WHERE COALESCE(elem->>'id', '') LIKE 'internal:%'
        ) AS has_internal
      FROM head, oldest`) as {
      seq: number | string;
      status: string;
      total: number;
      head_first: string | null;
      thread_first: string | null;
      has_internal: boolean;
    }[];
    const head = heads[0];
    if (!head) return null;
    /*
     * A context window that ended `done`, a running run, or a transcript with an internal marker
     * still needs the merge: either the head is not the whole conversation, or the ordinal the
     * cursor names is counted after those markers are removed.
     */
    if (head.status === "running" || head.status === "lost") return null;
    if (head.head_first === null || head.head_first !== head.thread_first)
      return null;
    if (head.has_internal) return null;
    const total = Number(head.total);
    let cursorOrd: number | null = null;
    if (cursor !== null) {
      const found = (await this.#read`
        SELECT turn.ord::int AS ord
        FROM local_thread_run run,
          jsonb_array_elements(run.messages) WITH ORDINALITY AS turn(elem, ord)
        WHERE run.thread_id = ${threadId}
          AND run.seq = ${head.seq}::bigint
          AND turn.elem->>'id' = ${cursor}
        LIMIT 1`) as { ord: number }[];
      cursorOrd = found[0]?.ord ?? null;
    }
    const end = cursor === null ? total : (cursorOrd ?? 0) - 1;
    const rows =
      end < 1
        ? [{ messages: [] as unknown }]
        : ((await this.#read`
            SELECT jsonb_path_query_array(
              messages,
              format('$[%s to %s]', GREATEST(0, ${end}::int - ${limit}::int),
                     ${end}::int - 1)::jsonpath
            ) AS messages
            FROM local_thread_run
            WHERE thread_id = ${threadId} AND seq = ${head.seq}::bigint`) as {
            messages: unknown;
          }[]);
    return {
      total,
      head_seq: head.seq,
      end_at: end,
      cursor_ord: cursorOrd,
      messages: rows[0]?.messages ?? [],
    };
  }

  /**
   * Indexed cursor pagination over the append-only `local_thread_message` table (#249). Returns
   * `null` when the thread has no rows there yet, or when a pinned page must come from a legacy
   * snapshot that still exists, so the caller falls back to `local_thread_run.messages`.
   */
  async #appendOnlyHistoryPage(
    threadId: string,
    limit: number,
    cursor: string | null,
    snapshot: number | null,
  ): Promise<ThreadMessagesPage | null> {
    const present = (await this.#read`
      SELECT 1 FROM local_thread_message
      WHERE thread_id = ${threadId}
      LIMIT 1`) as unknown[];
    if (present.length === 0) return null;

    let headSeq: number | null = null;
    if (snapshot !== null) {
      const pinned = (await this.#read`
        SELECT seq FROM local_thread_run
        WHERE thread_id = ${threadId} AND seq = ${snapshot}::bigint
        LIMIT 1`) as { seq: number | string }[];
      if (pinned[0]) {
        headSeq = Number(pinned[0].seq);
      } else {
        const anyRun = (await this.#read`
          SELECT 1 FROM local_thread_run
          WHERE thread_id = ${threadId}
          LIMIT 1`) as unknown[];
        if (anyRun.length > 0) {
          throw new LocalPersistenceError(
            "Earlier messages are no longer available.",
            409,
            "history_snapshot_gone",
          );
        }
      }
    } else {
      const latest = (await this.#read`
        SELECT max(seq) AS seq FROM local_thread_run
        WHERE thread_id = ${threadId}`) as { seq: number | string | null }[];
      headSeq = latest[0]?.seq != null ? Number(latest[0].seq) : null;
    }

    let cursorOrdinal: number | null = null;
    if (cursor !== null) {
      const found = (await this.#read`
        SELECT ordinal FROM local_thread_message
        WHERE thread_id = ${threadId}
          AND message_id = ${cursor}
          AND message_id NOT LIKE 'internal:%'
        LIMIT 1`) as { ordinal: number }[];
      if (!found[0]) {
        /*
         * AN EDIT WHILE THE PERSON SCROLLS (#695). The old snapshots are kept by this release, so a
         * pinned page can still be served from the run page 1 named, exactly as before the store
         * existed. A thread created after the upgrade has no snapshot to fall back to; the cursor is
         * honestly gone and the caller starts again from page 1.
         */
        if (snapshot !== null) {
          const pinnedSnapshot = (await this.#read`
            SELECT 1 FROM local_thread_run
            WHERE thread_id = ${threadId}
              AND seq = ${snapshot}::bigint
              AND jsonb_typeof(messages) = 'array'
              AND jsonb_array_length(messages) > 0
            LIMIT 1`) as unknown[];
          if (pinnedSnapshot.length > 0) return null;
        }
        throw new LocalPersistenceError(
          "This page's cursor is gone. Start again from page 1.",
          409,
          "history_cursor_gone",
        );
      }
      cursorOrdinal = Number(found[0].ordinal);
    }

    const rows = (await this.#read`
      SELECT message_id, payload
      FROM local_thread_message
      WHERE thread_id = ${threadId}
        AND message_id NOT LIKE 'internal:%'
        AND (${cursorOrdinal}::integer IS NULL OR ordinal < ${cursorOrdinal}::integer)
      ORDER BY ordinal DESC
      LIMIT ${limit + 1}`) as { message_id: string; payload: unknown }[];

    const hasEarlier = rows.length > limit;
    const pageRows = (hasEarlier ? rows.slice(0, limit) : rows).reverse();
    const messages = pageRows.map((entry) => entry.payload);
    const nextCursor = hasEarlier ? (pageRows[0]?.message_id ?? null) : null;
    const ids = pageRows.map((entry) => entry.message_id);
    const timeRows =
      ids.length === 0
        ? []
        : ((await this.#read`
            SELECT message_id, at FROM thread_message_time
            WHERE thread_id = ${threadId}
              AND message_id IN (
                SELECT value FROM jsonb_array_elements_text(${JSON.stringify(ids)}::text::jsonb)
              )`) as { message_id: string; at: Date }[]);

    return {
      messages,
      messageTimes: Object.fromEntries(
        timeRows.map((row) => [row.message_id, new Date(row.at).toISOString()]),
      ),
      nextCursor,
      snapshot: headSeq,
    };
  }

  async #historyPage(
    threadId: string,
    limit: number,
    cursor: string | null,
    snapshot: number | null,
  ): Promise<ThreadMessagesPage> {
    const appendOnlyPage = await this.#appendOnlyHistoryPage(
      threadId,
      limit,
      cursor,
      snapshot,
    );
    if (appendOnlyPage) return appendOnlyPage;
    /*
     * A WHOLE, FINISHED SNAPSHOT IS ALREADY THE TRANSCRIPT (#699). The merge below exists for a run
     * that is still going and for a context window that lost the beginning: it rebuilds the whole
     * conversation in the database. On a 7,000-message thread that meant aggregating ~28 MB of JSON
     * on every page read, 2.1 s even with no run writing, and the app gave up at its 15 s ceiling
     * under load. When the newest run is finished and starts the thread, the answer is that run's
     * messages, sliced in place — no full array built.
     */
    const whole = await this.#wholeHistoryPage(
      threadId,
      limit,
      cursor,
      snapshot,
    );
    const pages = whole
      ? [whole]
      : ((await this.#read`
      WITH head AS (
        SELECT seq, status, messages
        FROM local_thread_run
        WHERE thread_id = ${threadId}
          AND jsonb_array_length(messages) > 0
          AND (${snapshot}::bigint IS NULL OR seq = ${snapshot}::bigint)
        ORDER BY seq DESC
        LIMIT 1
      ),
      oldest AS (
        SELECT messages
        FROM local_thread_run
        WHERE thread_id = ${threadId}
          AND jsonb_array_length(messages) > 0
        ORDER BY seq ASC
        LIMIT 1
      ),
      thread_first AS (
        /*
         * THE THREAD'S FIRST VISIBLE MESSAGE. A full snapshot starts with it; a context window
         * starts somewhere in the middle. That is how the base below tells the two apart without
         * scanning and measuring every run.
         */
        SELECT COALESCE(
          CASE
            WHEN oldest.messages->0->>'id' NOT LIKE 'internal:%'
              THEN oldest.messages->0->>'id'
          END,
          (
            SELECT turn.elem->>'id'
            FROM jsonb_array_elements(oldest.messages)
              WITH ORDINALITY AS turn(elem, ord)
            WHERE COALESCE(turn.elem->>'id', '') NOT LIKE 'internal:%'
            ORDER BY turn.ord
            LIMIT 1
          )
        ) AS id
        FROM oldest
      ),
      base AS (
        /*
         * THE NEWEST FINISHED RUN THAT STILL HOLDS THE BEGINNING, not the largest. A full snapshot
         * starts with the thread's first message; a context window starts in the middle. The newest
         * run that starts at the beginning is the most recent whole conversation — an edit can
         * remove the newest messages, so the largest run may be an older truth.
         */
        SELECT run.seq, run.messages
        FROM local_thread_run run, head, thread_first
        WHERE run.thread_id = ${threadId}
          AND jsonb_array_length(run.messages) > 0
          AND run.status NOT IN ('running', 'lost')
          AND run.seq <= head.seq
          AND COALESCE(
            CASE
              WHEN run.messages->0->>'id' NOT LIKE 'internal:%'
                THEN run.messages->0->>'id'
            END,
            (
              SELECT turn.elem->>'id'
              FROM jsonb_array_elements(run.messages)
                WITH ORDINALITY AS turn(elem, ord)
              WHERE COALESCE(turn.elem->>'id', '') NOT LIKE 'internal:%'
              ORDER BY turn.ord
              LIMIT 1
            )
          ) = thread_first.id
        ORDER BY run.seq DESC
        LIMIT 1
      ),
      base_ids AS (
        SELECT elem->>'id' AS id
        FROM base, jsonb_array_elements(base.messages) AS elem
        WHERE elem->>'id' IS NOT NULL
      ),
      base_first AS (
        SELECT turn.elem->>'id' AS id
        FROM base, jsonb_array_elements(base.messages)
          WITH ORDINALITY AS turn(elem, ord)
        WHERE COALESCE(turn.elem->>'id', '') NOT LIKE 'internal:%'
        ORDER BY turn.ord
        LIMIT 1
      ),
      head_has_first AS (
        SELECT EXISTS (
          SELECT 1
          FROM head, jsonb_array_elements(head.messages) AS elem
          WHERE (SELECT id FROM base_first) IS NOT NULL
            AND elem->>'id' = (SELECT id FROM base_first)
        ) AS present
      ),
      use_base AS (
        /*
         * A CONTEXT WINDOW LOSES THE OLDEST MESSAGES; AN EDIT LOSES THE NEWEST ONES. Only the first
         * is a reason to rebuild from an older, larger run. When the new row still holds the first
         * message of the base, it is the newer truth (an edit, a regeneration, a deletion) and the
         * old row must not bring back what was removed.
         */
        SELECT
          EXISTS (SELECT 1 FROM base)
          AND (SELECT seq FROM base) < (SELECT seq FROM head)
          AND (
            (SELECT status FROM head) IN ('running', 'lost')
            OR NOT (SELECT present FROM head_has_first)
          ) AS yes
      ),
      newer AS (
        SELECT run.seq AS run_seq, turn.ord, turn.elem
        FROM base, local_thread_run run
        CROSS JOIN LATERAL jsonb_array_elements(run.messages)
          WITH ORDINALITY AS turn(elem, ord)
        WHERE (SELECT yes FROM use_base)
          AND run.thread_id = ${threadId}
          AND jsonb_array_length(run.messages) > 0
          AND run.seq > base.seq
          AND run.seq <= (SELECT seq FROM head)
      ),
      keyed AS (
        SELECT
          COALESCE(elem->>'id', 'row:' || run_seq || ':' || ord) AS key,
          elem->>'id' AS id,
          run_seq,
          ord,
          elem
        FROM newer
      ),
      latest AS (
        SELECT DISTINCT ON (elem->>'id') elem
        FROM newer
        WHERE elem->>'id' IS NOT NULL
        ORDER BY elem->>'id', run_seq DESC, ord DESC
      ),
      base_messages AS (
        SELECT turn.elem, turn.ord
        FROM base, jsonb_array_elements(base.messages)
          WITH ORDINALITY AS turn(elem, ord)
      ),
      base_updated AS (
        SELECT COALESCE(latest.elem, base_messages.elem) AS elem, base_messages.ord
        FROM base_messages
        LEFT JOIN latest ON latest.elem->>'id' = base_messages.elem->>'id'
        WHERE (SELECT yes FROM use_base)
        ORDER BY base_messages.ord
      ),
      new_first AS (
        SELECT DISTINCT ON (key) key, run_seq, ord
        FROM keyed
        WHERE id IS NULL OR id NOT IN (SELECT id FROM base_ids)
        ORDER BY key, run_seq, ord
      ),
      new_latest AS (
        SELECT DISTINCT ON (key) key, elem
        FROM keyed
        WHERE id IS NULL OR id NOT IN (SELECT id FROM base_ids)
        ORDER BY key, run_seq DESC, ord DESC
      ),
      new_ordered AS (
        SELECT new_latest.elem, new_first.run_seq, new_first.ord
        FROM new_first
        JOIN new_latest USING (key)
        ORDER BY new_first.run_seq, new_first.ord
      ),
      merged AS (
        SELECT
          COALESCE(
            (SELECT jsonb_agg(elem ORDER BY ord) FROM base_updated),
            '[]'::jsonb
          ) || COALESCE(
            (SELECT jsonb_agg(elem ORDER BY run_seq, ord) FROM new_ordered),
            '[]'::jsonb
          ) AS messages
      ),
      transcript AS (
        SELECT
          (
            SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
            FROM jsonb_array_elements(
              CASE
                WHEN (SELECT yes FROM use_base)
                  THEN (SELECT messages FROM merged)
                ELSE head.messages
              END
            ) WITH ORDINALITY AS turn(elem, ord)
            WHERE COALESCE(elem->>'id', '') NOT LIKE 'internal:%'
          ) AS messages,
          head.seq AS head_seq
        FROM head
      ),
      sized AS (
        SELECT messages, jsonb_array_length(messages) AS total, head_seq FROM transcript
      ),
      cursor_at AS (
        SELECT turn.ord::int AS ord
        FROM sized, jsonb_array_elements(sized.messages)
          WITH ORDINALITY AS turn(elem, ord)
        WHERE elem->>'id' = ${cursor}::text
        LIMIT 1
      ),
      bounds AS (
        SELECT
          sized.messages,
          sized.total,
          sized.head_seq,
          (SELECT ord FROM cursor_at) AS cursor_ord,
          CASE
            WHEN ${cursor}::text IS NULL THEN sized.total
            ELSE COALESCE((SELECT ord FROM cursor_at), 0) - 1
          END AS end_at
        FROM sized
      )
      SELECT
        bounds.total,
        bounds.head_seq,
        bounds.end_at,
        bounds.cursor_ord,
        CASE
          WHEN bounds.end_at < 1 THEN '[]'::jsonb
          ELSE jsonb_path_query_array(
            bounds.messages,
            format('$[%s to %s]', GREATEST(0, bounds.end_at - ${limit}::int),
                   bounds.end_at - 1)::jsonpath
          )
        END AS messages
      FROM bounds`) as {
          total: number;
          head_seq: number | string;
          end_at: number;
          cursor_ord: number | null;
          messages: unknown;
        }[]);
    const page = pages[0];
    if (!page) {
      if (snapshot !== null)
        throw new LocalPersistenceError(
          "This page's snapshot is gone. Start again from page 1.",
          409,
          "history_snapshot_gone",
        );
      return {
        messages: [],
        messageTimes: {},
        nextCursor: null,
        snapshot: null,
      };
    }
    if (cursor !== null && page.cursor_ord === null)
      throw new LocalPersistenceError(
        "This page's cursor is gone. Start again from page 1.",
        409,
        "history_cursor_gone",
      );
    const snapshotSeq = Number(page.head_seq);
    const end = Number(page.end_at);
    if (end < 1)
      return {
        messages: [],
        messageTimes: {},
        nextCursor: null,
        snapshot: snapshotSeq,
      };
    const start = Math.max(1, end - limit + 1);
    const messages = withoutInternalMessages(
      jsonArray(page.messages) as never[],
    );
    const ids = new Set(
      messages.flatMap((message) => {
        if (!message || typeof message !== "object") return [];
        const id = (message as { id?: unknown }).id;
        return typeof id === "string" ? [id] : [];
      }),
    );
    const allTimes = await this.messageTimes(threadId);
    const messageTimes = Object.fromEntries(
      Object.entries(allTimes).filter(([id]) => ids.has(id)),
    );
    const first = messages[0] as { id?: unknown } | undefined;
    return {
      messages,
      messageTimes,
      nextCursor: start > 1 && typeof first?.id === "string" ? first.id : null,
      snapshot: snapshotSeq,
    };
  }

  /**
   * Write the server's first sighting of each message, and never overwrite one (#490).
   *
   * The caller chooses the clock: the person's message at the request/run start, the agent's first
   * SSE event for a reply, or an explicit import time. `ON CONFLICT DO NOTHING` is the once-only
   * rule; a retry, a replay or a re-run cannot move an existing time. The caller catches failures:
   * a missing clock must never fail or delay a turn.
   */
  async recordMessageTimes(params: {
    threadId: string;
    messages: readonly unknown[];
    at: number | Date;
    source: string;
  }): Promise<void> {
    await this.ready();
    const at = new Date(params.at);
    if (Number.isNaN(at.getTime())) return;
    const seen = new Set<string>();
    const rows = params.messages.flatMap((value) => {
      if (!value || typeof value !== "object") return [];
      const id = (value as { id?: unknown }).id;
      if (typeof id !== "string" || !id || seen.has(id)) return [];
      seen.add(id);
      return [{ message_id: id, at: at.toISOString(), source: params.source }];
    });
    if (rows.length === 0) return;
    await this.#sql`
      INSERT INTO thread_message_time (thread_id, message_id, at, source)
      SELECT ${params.threadId}, row.message_id, row.at::timestamptz, row.source
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
        AS row(message_id text, at text, source text)
      ON CONFLICT (thread_id, message_id) DO NOTHING`;
  }

  /**
   * Whether a message already belongs to a run before the one asking. The runner calls this before
   * stamping the request's last user message: a conversation reopened after the migration must not
   * receive a retroactive “now” for a message that was said days ago.
   *
   * `excludeRunId` is the run that started this request. The runner also saves that run's input at
   * its start, so without the exclusion the check could see the very message it is deciding about
   * and skip a genuinely new one — the write and the check race. Excluding this run leaves the
   * history that existed before it, which is the question being asked.
   */
  async hasStoredMessage(
    threadId: string,
    messageId: string,
    excludeRunId?: string,
  ): Promise<boolean> {
    await this.ready();
    if (!excludeRunId) {
      const timed = (await this.#read`
        SELECT 1 FROM thread_message_time
        WHERE thread_id = ${threadId} AND message_id = ${messageId}
        LIMIT 1`) as unknown[];
      if (timed.length > 0) return true;
    }
    /*
     * Each finished run snapshot carries the whole conversation up to that turn, so checking the
     * latest non-empty snapshot (preferring `status = 'done'`) before `excludeRunId` avoids
     * detoasting and scanning JSON arrays across every historical run row of the thread.
     */
    const appendOnly = (await this.#read`
      SELECT 1 FROM local_thread_message
      WHERE thread_id = ${threadId}
        AND message_id = ${messageId}
        AND (${excludeRunId ?? null}::text IS NULL OR run_id <> ${excludeRunId ?? null})
      LIMIT 1`) as unknown[];
    if (appendOnly.length > 0) return true;
    const rows = (await this.#sql`
      WITH latest AS (
        SELECT messages FROM local_thread_run run
        WHERE run.thread_id = ${threadId}
          AND (${excludeRunId ?? null}::text IS NULL OR run.run_id <> ${excludeRunId ?? null})
          AND jsonb_typeof(run.messages) = 'array'
          AND jsonb_array_length(run.messages) > 0
        ORDER BY (run.status = 'done') DESC, run.seq DESC
        LIMIT 1
      )
      SELECT 1 FROM latest
      WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements(latest.messages) message
        WHERE message->>'id' = ${messageId}
      )
      LIMIT 1`) as unknown[];
    return rows.length > 0;
  }

  /** The exact map the history read returns; an absent id means “no clock”, never a fallback. */
  async messageTimes(threadId: string): Promise<Record<string, string>> {
    await this.ready();
    const rows = (await this.#read`
      SELECT message_id, at FROM thread_message_time
      WHERE thread_id = ${threadId}`) as { message_id: string; at: Date }[];
    return Object.fromEntries(
      rows.map((row) => [row.message_id, new Date(row.at).toISOString()]),
    );
  }

  async getThreadEvents(params: { threadId: string; userId?: string }) {
    await this.ready();
    await this.#awaitWrite(params.threadId);
    if (params.userId)
      await this.getThread(params as { threadId: string; userId: string });
    const runs = await this.loadRuns(params.threadId, {
      latestMessagesOnly: true,
    });
    return {
      events: runs.flatMap((run) => run.events) as never[],
      decodeErrorRowIds: [],
      truncated: false,
    };
  }

  async getThreadState() {
    return null;
  }

  // ---- run journal ------------------------------------------------------------------------------
  /** The journal status of one run, for health checks and the restart test. */
  async runStatus(runId: string): Promise<string | undefined> {
    await this.ready();
    const rows = (await this.#sql`
      SELECT status FROM local_thread_run WHERE run_id = ${runId} LIMIT 1`) as {
      status: string;
    }[];
    return rows[0]?.status;
  }

  async loadRuns(
    threadId: string,
    options?: { latestMessagesOnly?: boolean },
  ): Promise<StoredRun[]> {
    await this.ready();
    const rows = (
      options?.latestMessagesOnly
        ? await this.#sql`
          SELECT run_id, thread_id, agent_id, parent_run_id, events,
            CASE
              WHEN seq = max(seq) OVER () THEN messages
              ELSE '[]'::jsonb
            END AS messages,
            created_at
          FROM local_thread_run WHERE thread_id = ${threadId} ORDER BY seq ASC`
        : await this.#sql`
          SELECT run_id, thread_id, agent_id, parent_run_id, events, messages, created_at
          FROM local_thread_run WHERE thread_id = ${threadId} ORDER BY seq ASC`
    ) as {
      run_id: string;
      thread_id: string;
      agent_id: string;
      parent_run_id: string | null;
      events: unknown;
      messages: unknown;
      created_at: Date;
    }[];
    const mapped = rows.map((row) => ({
      runId: row.run_id,
      threadId: row.thread_id,
      agentId: row.agent_id,
      parentRunId: row.parent_run_id,
      events: jsonArray(row.events),
      messages: jsonArray(row.messages),
      createdAt: new Date(row.created_at).getTime(),
    }));
    if (mapped.length > 0) {
      const appendOnly = (await this.#read`
        SELECT payload FROM local_thread_message
        WHERE thread_id = ${threadId}
        ORDER BY ordinal ASC`) as { payload: unknown }[];
      if (appendOnly.length > 0) {
        const last = mapped[mapped.length - 1];
        if (last) last.messages = appendOnly.map((entry) => entry.payload);
      }
    }
    return mapped;
  }

  async saveRun(
    run: StoredRun & {
      status: string;
      userId?: string;
    },
  ) {
    await this.ready();
    return this.#trackWrite(run.threadId, () => this.#saveRun(run));
  }

  async #saveRun(
    run: StoredRun & {
      status: string;
      userId?: string;
    },
  ) {
    const owner =
      run.userId ?? (await this.ownerOf(run.threadId)) ?? SERVER_OWNER;
    await this.#sql`
      INSERT INTO local_thread (id, user_id, agent_id)
      VALUES (${run.threadId}, ${owner}, ${run.agentId})
      ON CONFLICT (id) DO NOTHING`;
    await this.#sql`
      INSERT INTO local_thread_run
        (run_id, thread_id, agent_id, parent_run_id, status, events, messages)
      VALUES (${run.runId}, ${run.threadId}, ${run.agentId}, ${run.parentRunId}, ${run.status},
              ${JSON.stringify(run.events)}::text::jsonb,
              '[]'::jsonb)
      ON CONFLICT (run_id) DO UPDATE SET
        events = EXCLUDED.events,
        messages = '[]'::jsonb,
        status = EXCLUDED.status`;
    await this.#syncThreadMessages({
      threadId: run.threadId,
      runId: run.runId,
      userId: owner,
      agentId: run.agentId,
      status: run.status,
      messages: run.messages,
      createdAt: run.createdAt,
    });
    /*
     * The search copy is derived, so a failure here never fails the run: the conversation is already
     * saved, and the backfill script can rebuild every row from these snapshots. Logged without any
     * message text, which is the person's.
     *
     * SKIP WHILE RUNNING (#754). At run start (`status === "running"`), `PostgresAgentRunner.run`
     * awaits `saveRun` before streaming the first event, and the start input can be a shorter
     * context window than the full thread. Running the search diff on `running` delayed turn start
     * with an extra advisory-locked transaction and temporarily deleted older messages from the FTS
     * index until the run finished. Updating `thread_message_search` only when the run settles
     * (`done` or `error`) halves search-index transactions per turn and keeps the index whole during
     * the run.
     */
    if (run.status !== "running") {
      const searchable = searchableMessages(run.messages, run.createdAt);
      try {
        await this.#sql.begin(async (tx) => {
          /*
           * The save and the backfill can meet. Serialise the diff per thread so one cannot read the
           * index while the other is halfway through it; the lock is held only for this transaction.
           */
          await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`thread-search:${run.threadId}`}, 0))`;
          const stored = (await tx`
            SELECT message_id, agent_id, role, md5(text) AS text_hash, ordinal
            FROM thread_message_search
            WHERE thread_id = ${run.threadId}`) as StoredSearchRow[];
          const delta = searchIndexDelta(stored, searchable, run.agentId);
          if (delta.insert.length > 0) {
            await tx`
              INSERT INTO thread_message_search
                (thread_id, message_id, agent_id, role, text, created_at, ordinal)
              SELECT ${run.threadId}, row.message_id, row.agent_id, row.role, row.text,
                     row.created_at, row.ordinal
              FROM jsonb_to_recordset(${JSON.stringify(
                delta.insert.map((message) => ({
                  message_id: message.messageId,
                  agent_id: run.agentId,
                  role: message.role,
                  text: message.text,
                  created_at: message.createdAt,
                  ordinal: message.ordinal,
                })),
              )}::text::jsonb)
                AS row(message_id text, agent_id text, role text, text text,
                       created_at timestamptz, ordinal integer)
              ON CONFLICT (thread_id, message_id) DO NOTHING`;
          }
          if (delta.update.length > 0) {
            await tx`
              UPDATE thread_message_search AS search
              SET agent_id = row.agent_id, role = row.role, text = row.text
              FROM jsonb_to_recordset(${JSON.stringify(
                delta.update.map((message) => ({
                  message_id: message.messageId,
                  agent_id: message.agentId,
                  role: message.role,
                  text: message.text,
                })),
              )}::text::jsonb)
                AS row(message_id text, agent_id text, role text, text text)
              WHERE search.thread_id = ${run.threadId}
                AND search.message_id = row.message_id`;
          }
          if (delta.remove.length > 0) {
            await tx`
              DELETE FROM thread_message_search
              WHERE thread_id = ${run.threadId}
                AND message_id IN (
                  SELECT value FROM jsonb_array_elements_text(${JSON.stringify(searchIndexRemoveIds(delta.remove))}::text::jsonb)
                )`;
            await tx`
              DELETE FROM thread_message_time
              WHERE thread_id = ${run.threadId}
                AND message_id IN (
                  SELECT value FROM jsonb_array_elements_text(${JSON.stringify(searchIndexRemoveIds(delta.remove))}::text::jsonb)
                )`;
          }
        });
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "thread-search-index-failed",
            threadId: run.threadId,
            runId: run.runId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
    const title = run.status === "error" ? null : threadTitle(run.messages);
    const rows = (await this.#sql`
      UPDATE local_thread SET updated_at = now(), last_run_at = now(),
        name = COALESCE(name, ${title})
      WHERE id = ${run.threadId}
      RETURNING *`) as ThreadRow[];
    if (rows[0]) this.#emit({ kind: "updated", thread: toSummary(rows[0]) });
  }

  /**
   * Seeds `local_thread_message` from the newest legacy snapshot of a thread that has no rows yet
   * (#249). It runs inside the caller's transaction and advisory lock, so a live turn that starts
   * before the background backfill reaches this thread still sees the whole conversation. Existing
   * `local_thread_run.messages` snapshots are read and left exactly as they are: this release never
   * deletes old conversation data.
   */
  async #seedThreadMessagesFromLegacy(
    tx: SQL,
    threadId: string,
  ): Promise<number> {
    const existing = (await tx`
      SELECT 1 FROM local_thread_message
      WHERE thread_id = ${threadId}
      LIMIT 1`) as unknown[];
    if (existing.length > 0) return 0;

    /*
     * THE DISPLAY TRUTH IS NOT ALWAYS THE NEWEST SNAPSHOT. A finished turn can end `done` with a
     * context window that starts in the middle (#695), and the reader rebuilds the conversation
     * from the newest finished snapshot that starts at the thread's first message, adding what
     * later runs brought. Seeding has to reproduce that or a migrated conversation would lose its
     * beginning. The old snapshots are all still here: this release deletes none of them.
     */
    const firstVisibleId = (messages: unknown[]): string | null => {
      for (const raw of messages) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const id = (raw as { id?: unknown }).id;
        if (typeof id !== "string" || !isInternalMessageId(id)) {
          return typeof id === "string" ? id : null;
        }
      }
      return null;
    };

    const oldests = (await tx`
      SELECT messages FROM local_thread_run
      WHERE thread_id = ${threadId}
        AND jsonb_typeof(messages) = 'array'
        AND jsonb_array_length(messages) > 0
      ORDER BY seq ASC
      LIMIT 1`) as { messages: unknown }[];
    const oldest = oldests[0];
    if (!oldest) return 0;
    const threadFirst = firstVisibleId(jsonArray(oldest.messages));

    type LegacyRun = {
      seq: string | number;
      run_id: string;
      agent_id: string;
      messages: unknown;
      created_at: Date;
      user_id: string;
    };

    /*
     * The base is the newest finished run that still starts at the thread's first message, exactly
     * like `#historyPage` chooses it. If no run starts there (the beginning was swept before this
     * release), fall back to the newest snapshot, which is what the reader does with no base.
     */
    let base: LegacyRun | undefined;
    if (threadFirst !== null) {
      const bases = (await tx`
        SELECT r.seq, r.run_id, r.agent_id, r.messages, r.created_at,
               COALESCE(t.user_id, ${SERVER_OWNER}) AS user_id
        FROM local_thread_run r
        LEFT JOIN local_thread t ON t.id = r.thread_id
        WHERE r.thread_id = ${threadId}
          AND jsonb_typeof(r.messages) = 'array'
          AND jsonb_array_length(r.messages) > 0
          AND r.status NOT IN ('running', 'lost')
          AND COALESCE(
            CASE
              WHEN r.messages->0->>'id' NOT LIKE 'internal:%'
                THEN r.messages->0->>'id'
            END,
            (
              SELECT elem->>'id'
              FROM jsonb_array_elements(r.messages) AS elem
              WHERE COALESCE(elem->>'id', '') NOT LIKE 'internal:%'
              LIMIT 1
            )
          ) = ${threadFirst}
        ORDER BY r.seq DESC
        LIMIT 1`) as LegacyRun[];
      base = bases[0];
    }
    if (!base) {
      const latestRuns = (await tx`
        SELECT r.seq, r.run_id, r.agent_id, r.messages, r.created_at,
               COALESCE(t.user_id, ${SERVER_OWNER}) AS user_id
        FROM local_thread_run r
        LEFT JOIN local_thread t ON t.id = r.thread_id
        WHERE r.thread_id = ${threadId}
          AND jsonb_typeof(r.messages) = 'array'
          AND jsonb_array_length(r.messages) > 0
        ORDER BY (r.status = 'done') DESC, r.seq DESC
        LIMIT 1`) as LegacyRun[];
      base = latestRuns[0];
    }
    if (!base) return 0;

    const normalized = normalizeThreadMessages(
      jsonArray(base.messages),
      base.created_at,
    );
    if (normalized.length === 0) return 0;

    const rows = (await tx`
      INSERT INTO local_thread_message
        (thread_id, message_id, ordinal, run_id, user_id, agent_id, role, payload, created_at)
      SELECT ${threadId}, row.message_id, row.ordinal, ${base.run_id},
             ${base.user_id}, ${base.agent_id}, row.role, row.payload, row.created_at
      FROM jsonb_to_recordset(${JSON.stringify(
        normalized.map((item, ordinal) => ({
          message_id: item.messageId,
          ordinal,
          role: item.role,
          payload: item.payload,
          created_at: item.createdAt,
        })),
      )}::text::jsonb)
        AS row(message_id text, ordinal integer, role text, payload jsonb, created_at timestamptz)
      ON CONFLICT (thread_id, message_id) DO NOTHING
      RETURNING message_id`) as { message_id: string }[];
    let messagesInserted = rows.length;

    /*
     * LATER RUNS ARE WINDOWS OR ADDITIONS, NEVER A SHRINK. Applying them without removal keeps the
     * base whole while still taking the newest copy of every message and appending the new ones.
     */
    const laterRuns = (await tx`
      SELECT r.run_id, r.agent_id, r.status, r.messages, r.created_at,
             COALESCE(t.user_id, ${SERVER_OWNER}) AS user_id
      FROM local_thread_run r
      LEFT JOIN local_thread t ON t.id = r.thread_id
      WHERE r.thread_id = ${threadId}
        AND r.seq > ${base.seq}::bigint
        AND jsonb_typeof(r.messages) = 'array'
        AND jsonb_array_length(r.messages) > 0
      ORDER BY r.seq ASC`) as {
      run_id: string;
      agent_id: string;
      status: string;
      messages: unknown;
      created_at: Date;
      user_id: string;
    }[];
    for (const run of laterRuns) {
      messagesInserted += await this.#mergeThreadMessages(tx, {
        threadId,
        runId: run.run_id,
        userId: run.user_id,
        agentId: run.agent_id,
        status: run.status,
        messages: jsonArray(run.messages),
        createdAt: new Date(run.created_at).getTime(),
        allowRemoval: false,
      });
    }
    return messagesInserted;
  }

  /**
   * Applies one snapshot's delta to `local_thread_message`, inside the caller's transaction and
   * per-thread lock. Returns the number of rows inserted.
   */
  async #mergeThreadMessages(
    tx: SQL,
    params: {
      threadId: string;
      runId: string;
      userId: string;
      agentId: string;
      status: string;
      messages: unknown[];
      createdAt: number;
      /** `false` for a context window or a historical run that must not shrink the conversation. */
      allowRemoval?: boolean;
    },
  ): Promise<number> {
    const normalized = normalizeThreadMessages(
      params.messages,
      params.createdAt,
    );
    const rawStored = (await tx`
      SELECT message_id, ordinal, run_id, role, payload_hash
      FROM local_thread_message
      WHERE thread_id = ${params.threadId}
      ORDER BY ordinal ASC`) as {
      message_id: string;
      ordinal: number;
      run_id: string;
      role: string;
      payload_hash: string | null;
    }[];
    const missingHashIds = rawStored
      .filter((row) => !row.payload_hash)
      .map((row) => row.message_id);
    const healedHashes = new Map<string, string>();
    if (missingHashIds.length > 0) {
      const missingRows = (await tx`
        SELECT message_id, payload
        FROM local_thread_message
        WHERE thread_id = ${params.threadId}
          AND payload_hash IS NULL`) as {
        message_id: string;
        payload: Record<string, unknown>;
      }[];
      const healBatch: { message_id: string; payload_hash: string }[] = [];
      for (const row of missingRows) {
        const computed = hashMessagePayload(
          row.payload && typeof row.payload === "object" ? row.payload : {},
        );
        healedHashes.set(row.message_id, computed);
        healBatch.push({ message_id: row.message_id, payload_hash: computed });
      }
      if (healBatch.length > 0) {
        await tx`
          UPDATE local_thread_message AS target
          SET payload_hash = row.payload_hash
          FROM jsonb_to_recordset(${JSON.stringify(healBatch)}::text::jsonb)
            AS row(message_id text, payload_hash text)
          WHERE target.thread_id = ${params.threadId}
            AND target.message_id = row.message_id
            AND target.payload_hash IS NULL`;
      }
    }
    const stored: StoredThreadMessageRow[] = rawStored.map((row) => ({
      messageId: row.message_id,
      ordinal: Number(row.ordinal),
      runId: row.run_id,
      role: row.role,
      payloadHash: row.payload_hash ?? healedHashes.get(row.message_id) ?? "",
    }));
    const firstVisibleStored = stored.find(
      (row) => !isInternalMessageId(row.messageId),
    );
    /*
     * ONLY A TURN THAT CARRIES THE BEGINNING MAY REMOVE (#249). A turn can finish with a context
     * window, with nothing at all, or with only what a screen that never loaded the history sent.
     * The old reader kept the conversation in every one of those; with no snapshot left behind it,
     * removing here would delete the conversation for good.
     */
    const carriesTheBeginning =
      firstVisibleStored === undefined ||
      normalized.some((m) => m.messageId === firstVisibleStored.messageId);
    const allowRemoval =
      params.allowRemoval ??
      (params.status !== "running" &&
        params.status !== "lost" &&
        normalized.length > 0 &&
        carriesTheBeginning);

    const delta = computeThreadMessageDelta(stored, normalized, {
      allowRemoval,
    });
    if (delta.remove.length > 0) {
      await tx`
        DELETE FROM local_thread_message
        WHERE thread_id = ${params.threadId}
          AND message_id IN (
            SELECT value FROM jsonb_array_elements_text(${JSON.stringify(delta.remove)}::text::jsonb)
          )`;
    }
    if (delta.update.length > 0) {
      await tx`
        UPDATE local_thread_message AS target
        SET ordinal = row.ordinal,
            role = row.role,
            payload = row.payload,
            payload_hash = row.payload_hash
        FROM jsonb_to_recordset(${JSON.stringify(
          delta.update.map((item) => ({
            message_id: item.messageId,
            ordinal: item.ordinal,
            role: item.role,
            payload: item.payload,
            payload_hash: item.payloadHash,
          })),
        )}::text::jsonb)
          AS row(message_id text, ordinal integer, role text, payload jsonb, payload_hash text)
        WHERE target.thread_id = ${params.threadId}
          AND target.message_id = row.message_id`;
    }
    if (delta.insert.length > 0) {
      await tx`
        INSERT INTO local_thread_message
          (thread_id, message_id, ordinal, run_id, user_id, agent_id, role, payload, payload_hash, created_at)
        SELECT ${params.threadId}, row.message_id, row.ordinal, ${params.runId},
               ${params.userId}, ${params.agentId}, row.role, row.payload, row.payload_hash, row.created_at
        FROM jsonb_to_recordset(${JSON.stringify(
          delta.insert.map((item) => ({
            message_id: item.messageId,
            ordinal: item.ordinal,
            role: item.role,
            payload: item.payload,
            payload_hash: item.payloadHash,
            created_at: item.createdAt,
          })),
        )}::text::jsonb)
          AS row(message_id text, ordinal integer, role text, payload jsonb, payload_hash text, created_at timestamptz)
        ON CONFLICT (thread_id, message_id) DO NOTHING`;
    }
    return delta.insert.length;
  }

  /**
   * Persists only the new, changed, or removed messages for `threadId` into `local_thread_message`
   * (#249). A thread still holding only legacy snapshots is seeded first, so the delta never leaves
   * the beginning of the conversation behind. Legacy snapshots are never cleared here.
   */
  async #syncThreadMessages(params: {
    threadId: string;
    runId: string;
    userId: string;
    agentId: string;
    status: string;
    messages: unknown[];
    createdAt: number;
  }): Promise<void> {
    await this.#sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`thread-messages:${params.threadId}`}, 0))`;
      await this.#seedThreadMessagesFromLegacy(tx, params.threadId);
      await this.#mergeThreadMessages(tx, params);
    });
  }

  /**
   * Idempotent, resumable, batched backfill from legacy `local_thread_run.messages` snapshots into
   * `local_thread_message` (#249). Safe to run concurrently with live turns and safe to re-run.
   * Legacy snapshots are kept: this release adds the new source of truth and never deletes old
   * conversation data (a later release will clean up after review).
   */
  async backfillThreadMessages(options?: { batchSize?: number }): Promise<{
    threadsScanned: number;
    threadsBackfilled: number;
    messagesInserted: number;
  }> {
    await this.ready();
    const batchSize = Math.max(1, Math.min(options?.batchSize ?? 50, 500));
    let lastThreadId = "";
    let threadsScanned = 0;
    let threadsBackfilled = 0;
    let messagesInserted = 0;

    while (true) {
      const candidates = (await this.#read`
        SELECT DISTINCT r.thread_id
        FROM local_thread_run r
        WHERE r.thread_id > ${lastThreadId}
          AND jsonb_typeof(r.messages) = 'array'
          AND jsonb_array_length(r.messages) > 0
          AND NOT EXISTS (
            SELECT 1 FROM local_thread_message seeded
            WHERE seeded.thread_id = r.thread_id
          )
        ORDER BY r.thread_id ASC
        LIMIT ${batchSize}`) as { thread_id: string }[];
      if (candidates.length === 0) break;

      for (const candidate of candidates) {
        const threadId = candidate.thread_id;
        lastThreadId = threadId;
        threadsScanned += 1;

        const inserted = await this.#sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`thread-messages:${threadId}`}, 0))`;
          return this.#seedThreadMessagesFromLegacy(tx, threadId);
        });

        if (inserted > 0) {
          threadsBackfilled += 1;
          messagesInserted += inserted;
        }
      }
    }

    /*
     * Backfill missing `payload_hash` values in batches for rows written before #249 stored the
     * hash column. Uses per-thread advisory locks so live turns never block or race.
     */
    let lastHashThreadId = "";
    while (true) {
      const threadsWithNullHash = (await this.#read`
        SELECT DISTINCT thread_id
        FROM local_thread_message
        WHERE thread_id > ${lastHashThreadId}
          AND payload_hash IS NULL
        ORDER BY thread_id ASC
        LIMIT ${batchSize}`) as { thread_id: string }[];
      if (threadsWithNullHash.length === 0) break;

      for (const entry of threadsWithNullHash) {
        const threadId = entry.thread_id;
        lastHashThreadId = threadId;
        await this.#sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`thread-messages:${threadId}`}, 0))`;
          while (true) {
            const rows = (await tx`
              SELECT message_id, payload
              FROM local_thread_message
              WHERE thread_id = ${threadId}
                AND payload_hash IS NULL
              ORDER BY ordinal ASC
              LIMIT ${batchSize}`) as {
              message_id: string;
              payload: Record<string, unknown>;
            }[];
            if (rows.length === 0) break;
            const updates = rows.map((row) => ({
              message_id: row.message_id,
              payload_hash: hashMessagePayload(
                row.payload && typeof row.payload === "object"
                  ? row.payload
                  : {},
              ),
            }));
            await tx`
              UPDATE local_thread_message AS target
              SET payload_hash = row.payload_hash
              FROM jsonb_to_recordset(${JSON.stringify(updates)}::text::jsonb)
                AS row(message_id text, payload_hash text)
              WHERE target.thread_id = ${threadId}
                AND target.message_id = row.message_id
                AND target.payload_hash IS NULL`;
          }
        });
      }
    }

    return { threadsScanned, threadsBackfilled, messagesInserted };
  }

  // ---- thread locks -----------------------------------------------------------------------------
  async ɵacquireThreadLock(params: {
    threadId: string;
    runId: string;
    userId: string;
    agentId: string;
    ttlSeconds?: number;
  }) {
    await this.ready();
    const ttl = params.ttlSeconds ?? 120;
    /*
     * A LOCK THAT EXPIRED SAYS ITS PROCESS IS NOT ALIVE. The boot-wide sweep in `ready()` covers a
     * server that restarted; a server that stayed up while a runner or its stream froze has no boot.
     * Before a different run takes the thread, the run the expired lock names is marked lost, so the
     * conversation does not keep reading as running after the new turn starts. A re-acquire by the
     * same run is the old process coming back inside the grace window, so it is left alone.
     */
    const expired = (await this.#sql`
      SELECT run_id FROM local_thread_lock
      WHERE thread_id = ${params.threadId} AND expires_at <= now()
      LIMIT 1`) as { run_id: string }[];
    if (expired[0] && expired[0].run_id !== params.runId) {
      await this.#sql`
        UPDATE local_thread_run
        SET status = 'lost'
        WHERE run_id = ${expired[0].run_id} AND status = 'running'`;
    }
    const rows = (await this.#sql`
      INSERT INTO local_thread_lock (thread_id, run_id, expires_at)
      VALUES (${params.threadId}, ${params.runId}, now() + make_interval(secs => ${ttl}))
      ON CONFLICT (thread_id) DO UPDATE
        SET run_id = EXCLUDED.run_id, expires_at = EXCLUDED.expires_at
        WHERE local_thread_lock.expires_at <= now()
           OR local_thread_lock.run_id = EXCLUDED.run_id
      RETURNING run_id`) as { run_id: string }[];
    if (!rows[0])
      throw new LocalPersistenceError("Thread is busy.", 409, "thread_busy");
    return {
      threadId: params.threadId,
      runId: params.runId,
      joinToken: "",
      lock: { key: params.threadId, ttlSeconds: ttl },
    };
  }

  async ɵrenewThreadLock(params: {
    threadId: string;
    runId: string;
    ttlSeconds: number;
  }) {
    await this.ready();
    const rows = (await this.#sql`
      UPDATE local_thread_lock
      SET expires_at = now() + make_interval(secs => ${params.ttlSeconds})
      WHERE thread_id = ${params.threadId} AND run_id = ${params.runId}
      RETURNING run_id`) as { run_id: string }[];
    if (!rows[0])
      throw new LocalPersistenceError("Thread lock lost.", 409, "thread_busy");
    return { ttlSeconds: params.ttlSeconds };
  }

  async ɵcleanupThreadLock(params: { threadId: string; runId: string }) {
    await this.ready();
    await this.#sql`
      DELETE FROM local_thread_lock
      WHERE thread_id = ${params.threadId} AND run_id = ${params.runId}`;
  }

  async ɵgetActiveJoinCode(params: { threadId: string }) {
    return { threadId: params.threadId, joinToken: "" };
  }

  async ɵconnectThread() {
    return null;
  }
}

/**
 * Whether a message is something the screen can draw (#670).
 *
 * An assistant turn that only called tools has no words to show: its `content` is empty and its
 * `toolCalls` are the turn's plumbing. Counting it as an opening left a page of empty assistant
 * rows, and the screen drew nothing. A user message counts as before; an assistant needs text.
 */
function visibleHistoryMessage(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const { role, content } = message as { role?: unknown; content?: unknown };
  if (role === "user") return true;
  if (role !== "assistant") return false;
  if (typeof content === "string") return content.trim().length > 0;
  if (Array.isArray(content)) {
    return content.some((part) => {
      if (!part || typeof part !== "object") return false;
      const { type, text } = part as { type?: unknown; text?: unknown };
      return (
        type === "text" && typeof text === "string" && text.trim().length > 0
      );
    });
  }
  return false;
}

let shared: LocalIntelligence | undefined;

/** One pool per process, whatever number of call sites ask for a local client. */
export function localIntelligence(databaseUrl: string): LocalIntelligence {
  shared ??= new LocalIntelligence(databaseUrl);
  return shared;
}

export type ThreadChange =
  | { kind: "updated"; thread: LocalThreadSummary }
  | { kind: "deleted"; threadId: string };

/** First user message, markdown stripped, cut near 60 characters. */
export function threadTitle(messages: unknown[]): string | null {
  const first = messages.find(
    (message) => (message as { role?: string }).role === "user",
  ) as { content?: unknown } | undefined;
  const raw =
    typeof first?.content === "string"
      ? first.content
      : Array.isArray(first?.content)
        ? first.content
            .map((part) =>
              typeof (part as { text?: unknown }).text === "string"
                ? (part as { text: string }).text
                : "",
            )
            .join(" ")
        : "";
  const plain = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  if (plain.length <= 60) return plain;
  const cut = plain.slice(0, 60);
  const space = cut.lastIndexOf(" ");
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
