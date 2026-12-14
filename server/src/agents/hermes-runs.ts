import { SQL } from "bun";
import { addressOf } from "../db/client";

/**
 * The bridge's durable view of a run: which OpenBot run became which Hermes run, for which person
 * and conversation, and what became of it.
 *
 * THE TABLE IS NOT A SECOND CONVERSATION STORE. `local_thread`/`local_thread_run` remain what the UI
 * reads and what is replayed. This row exists so a bridge that dies, or a server that restarts, can
 * answer three questions it cannot answer from memory: was this run already admitted (so it is not
 * admitted twice), which Hermes run was it (so an orphan can be stopped), and was it interrupted (so
 * a retry is a new run rather than a silent re-execution).
 *
 * `markRunningLost()` marks every non-terminal row `lost`, because a process that has just started
 * cannot be holding one. The server awaits it before it listens, so no bridge can register a new
 * run while the mark is running. The bridge owns the other half: on boot it lists its Bot's active
 * rows, stops any Hermes run still going, and marks them lost. Neither side retries a run.
 */
export type AgentHermesRunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "completed"
  | "cancelled"
  | "lost";

export type AgentHermesRun = {
  openbotRunId: string;
  threadId: string;
  botId: string;
  actorId: string;
  hermesRunId: string | null;
  sessionId: string | null;
  sessionGeneration: number;
  lastSeq: number;
  status: AgentHermesRunStatus;
  approvalId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AgentHermesRunInput = {
  openbotRunId: string;
  threadId: string;
  botId: string;
  actorId: string;
  hermesRunId?: string;
  sessionId?: string;
  sessionGeneration?: number;
  lastSeq?: number;
  status: AgentHermesRunStatus;
  approvalId?: string;
  error?: string;
};

export type AgentHermesRunStore = {
  ready(): Promise<void>;
  /**
   * Called once at server boot, before the HTTP server listens: a row left active by the previous
   * process is not active now. No clock cutoff: the previous implementation compared `updated_at`
   * with a `now()` read in another transaction, and a clock step in the database VM could leave a
   * genuinely stale row looking newer than the cut. Awaiting this before `serve` removes the race
   * the cutoff was defending against.
   */
  markRunningLost(): Promise<number>;
  upsert(input: AgentHermesRunInput): Promise<AgentHermesRun>;
  get(openbotRunId: string): Promise<AgentHermesRun | null>;
  listActive(botId: string): Promise<AgentHermesRun[]>;
  markLost(
    openbotRunId: string,
    reason: string,
  ): Promise<AgentHermesRun | null>;
  setApproval(
    openbotRunId: string,
    approvalId: string,
  ): Promise<AgentHermesRun | null>;
  /** Atomically cancel only this installation's active runs and their pending MCP approvals. */
  cancelForDisconnect(botIds: readonly string[]): Promise<number>;
  close(): Promise<void>;
};

const DDL = `
CREATE TABLE IF NOT EXISTS agent_hermes_runs (
  openbot_run_id    text PRIMARY KEY,
  thread_id         text NOT NULL,
  bot_id            text NOT NULL,
  actor_id          text NOT NULL,
  hermes_run_id     text,
  session_id        text,
  session_generation integer NOT NULL DEFAULT 1,
  last_seq          integer NOT NULL DEFAULT -1,
  status            text NOT NULL DEFAULT 'queued',
  approval_id       text,
  error             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_hermes_runs_bot_status_idx
  ON agent_hermes_runs (bot_id, status, updated_at DESC);
`;

type Row = {
  openbot_run_id: string;
  thread_id: string;
  bot_id: string;
  actor_id: string;
  hermes_run_id: string | null;
  session_id: string | null;
  session_generation: number;
  last_seq: number;
  status: AgentHermesRunStatus;
  approval_id: string | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
};

function run(row: Row): AgentHermesRun {
  return {
    openbotRunId: row.openbot_run_id,
    threadId: row.thread_id,
    botId: row.bot_id,
    actorId: row.actor_id,
    hermesRunId: row.hermes_run_id,
    sessionId: row.session_id,
    sessionGeneration: row.session_generation,
    lastSeq: row.last_seq,
    status: row.status,
    approvalId: row.approval_id,
    error: row.error,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

const shared = new Map<string, AgentHermesRunStore>();

export function createAgentHermesRunStore(
  databaseUrl: string,
): AgentHermesRunStore {
  const existing = shared.get(databaseUrl);
  if (existing) return existing;
  const sql = new SQL({ ...addressOf(databaseUrl), max: 3 });
  let ready: Promise<void> | undefined;

  const store: AgentHermesRunStore = {
    ready() {
      ready ??= sql.unsafe(DDL).catch((error: unknown) => {
        ready = undefined;
        throw error;
      });
      return ready;
    },

    async markRunningLost() {
      await store.ready();
      const lost = (await sql`
        UPDATE agent_hermes_runs
        SET status = 'lost',
            error = COALESCE(error, 'The Turno server restarted while this run was active.'),
            updated_at = now()
        WHERE status IN ('queued', 'running', 'waiting')
        RETURNING openbot_run_id`) as { openbot_run_id: string }[];
      if (lost.length > 0)
        console.info(
          JSON.stringify({
            type: "agent-hermes-runs-marked-lost",
            count: lost.length,
          }),
        );
      return lost.length;
    },

    async upsert(input) {
      await store.ready();
      const rows = (await sql`
        INSERT INTO agent_hermes_runs (
          openbot_run_id, thread_id, bot_id, actor_id, hermes_run_id, session_id,
          session_generation, last_seq, status, approval_id, error
        ) VALUES (
          ${input.openbotRunId}, ${input.threadId}, ${input.botId}, ${input.actorId},
          ${input.hermesRunId ?? null}, ${input.sessionId ?? null},
          ${input.sessionGeneration ?? 1}, ${input.lastSeq ?? -1}, ${input.status},
          ${input.approvalId ?? null}, ${input.error ?? null}
        )
        ON CONFLICT (openbot_run_id) DO UPDATE SET
          hermes_run_id = COALESCE(EXCLUDED.hermes_run_id, agent_hermes_runs.hermes_run_id),
          session_id = COALESCE(EXCLUDED.session_id, agent_hermes_runs.session_id),
          session_generation = GREATEST(
            EXCLUDED.session_generation, agent_hermes_runs.session_generation
          ),
          last_seq = GREATEST(EXCLUDED.last_seq, agent_hermes_runs.last_seq),
          status = CASE
            WHEN agent_hermes_runs.status IN ('completed', 'cancelled', 'lost')
              THEN agent_hermes_runs.status
            ELSE EXCLUDED.status
          END,
          approval_id = COALESCE(EXCLUDED.approval_id, agent_hermes_runs.approval_id),
          error = CASE
            WHEN agent_hermes_runs.status IN ('completed', 'cancelled', 'lost')
              THEN agent_hermes_runs.error
            ELSE COALESCE(EXCLUDED.error, agent_hermes_runs.error)
          END,
          updated_at = now()
        RETURNING *`) as Row[];
      return run(rows[0] as Row);
    },

    async get(openbotRunId) {
      await store.ready();
      const rows = (await sql`
        SELECT * FROM agent_hermes_runs
        WHERE openbot_run_id = ${openbotRunId}
        LIMIT 1`) as Row[];
      return rows[0] ? run(rows[0]) : null;
    },

    async listActive(botId) {
      await store.ready();
      const rows = (await sql`
        SELECT * FROM agent_hermes_runs
        WHERE bot_id = ${botId}
          AND status IN ('queued', 'running', 'waiting')
        ORDER BY updated_at ASC
        LIMIT 500`) as Row[];
      return rows.map(run);
    },

    async markLost(openbotRunId, reason) {
      await store.ready();
      const rows = (await sql`
        UPDATE agent_hermes_runs
        SET status = 'lost', error = COALESCE(error, ${reason}), updated_at = now()
        WHERE openbot_run_id = ${openbotRunId}
          AND status NOT IN ('completed', 'cancelled', 'lost')
        RETURNING *`) as Row[];
      return rows[0] ? run(rows[0]) : null;
    },

    async setApproval(openbotRunId, approvalId) {
      await store.ready();
      const rows = (await sql`
        UPDATE agent_hermes_runs
        SET approval_id = ${approvalId}, updated_at = now()
        WHERE openbot_run_id = ${openbotRunId}
          AND status NOT IN ('completed', 'cancelled', 'lost')
        RETURNING *`) as Row[];
      return rows[0] ? run(rows[0]) : null;
    },

    async cancelForDisconnect(botIds) {
      await store.ready();
      const reason =
        "The model account was disconnected; the action was cancelled.";
      return sql.begin(async (tx) => {
        let count = 0;
        for (const botId of [...new Set(botIds)].sort()) {
          const active = await tx`SELECT openbot_run_id FROM agent_hermes_runs
            WHERE bot_id = ${botId} AND status IN ('queued', 'running', 'waiting') FOR UPDATE`;
          for (const item of active) {
            const id = String(item.openbot_run_id);
            const approvals = await tx`SELECT status FROM approval_requests
              WHERE run_id = ${id} AND action->>'origin' = 'mcp'
                AND status IN ('pending', 'approved', 'consumed') FOR UPDATE`;
            if (
              approvals.some(
                (approval: { status: string }) =>
                  approval.status === "consumed",
              )
            )
              throw new Error("An approved action is already being executed.");
            await tx`UPDATE approval_requests
              SET status = 'completed', result = jsonb_build_object('content', ${reason}::text, 'error', ${reason}::text), completed_at = now()
              WHERE run_id = ${id} AND action->>'origin' = 'mcp'
                AND status IN ('pending', 'approved')`;
            await tx`UPDATE agent_hermes_runs SET status = 'cancelled', error = ${reason}, updated_at = now()
              WHERE openbot_run_id = ${id}`;
            count++;
          }
        }
        return count;
      }) as Promise<number>;
    },

    async close() {
      shared.delete(databaseUrl);
      await sql.close();
    },
  };

  shared.set(databaseUrl, store);
  return store;
}
