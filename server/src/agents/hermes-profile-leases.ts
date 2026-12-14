import { SQL } from "bun";
import { addressOf } from "../db/client";

/**
 * The one-run-at-a-time fence for a Bot's Hermes profile, kept in Postgres so every process that
 * writes the profile's memory or skills (the bridge's runs, and the server's edit and delete routes)
 * sees the same holder.
 *
 * A lease belongs to one run: `run_id`, the thread it serves, and an expiry. The run renews it while
 * it lives; an expired lease is a dead run, so the next acquire takes it over and drops that run's
 * snapshot without emitting anything. Acquire is serialized per Bot with a transaction advisory
 * lock, so two requests for the same Bot cannot both see the lease free.
 *
 * The snapshot row is written in the same transaction as the lease, before Hermes is asked to run.
 * It carries identity only (run, Bot, thread, message) for now; fingerprints come with the events.
 */
export const HERMES_LEASE_TTL_MS = 10 * 60_000;
export const HERMES_LEASE_RENEW_MS = 60_000;

export type HermesWriteLock = { ok: true; release(): Promise<boolean> };

export type HermesLeaseAcquired = { ok: true; expiresAt: string };
/**
 * The Bot's lease is held by another run. `waitingForApproval` means that run is parked on a
 * person's approval in `holderThreadId`: a new turn should say so at once rather than wait.
 */
export type HermesLeaseBusy = {
  ok: false;
  holderRunId: string;
  holderThreadId: string;
  waitingForApproval: boolean;
};

export type HermesProfileLeaseStore = {
  acquire(input: {
    botId: string;
    runId: string;
    threadId: string;
    messageId?: string;
    ttlMs?: number;
  }): Promise<HermesLeaseAcquired | HermesLeaseBusy>;
  /**
   * Extends the lease while the run lives. `waitingForApproval`, when given, records whether the run
   * is parked on an approval; omitted, the recorded state stays as it is.
   */
  renew(input: {
    botId: string;
    runId: string;
    ttlMs?: number;
    waitingForApproval?: boolean;
  }): Promise<boolean>;
  release(input: { botId: string; runId: string }): Promise<boolean>;
  /**
   * A short exclusive hold on a Bot's profile for a memory write (edit or delete). Refused while a run
   * holds the lease, exactly as a run is refused while a write holds it. No snapshot is taken.
   */
  lockForWrite(input: {
    botId: string;
    ttlMs?: number;
  }): Promise<HermesWriteLock | HermesLeaseBusy>;
  /** The run currently holding the Bot's lease, if it is still live. */
  holder(botId: string): Promise<{ runId: string; expiresAt: string } | null>;
  close(): Promise<void>;
};

const shared = new Map<string, HermesProfileLeaseStore>();

export function createHermesProfileLeaseStore(
  databaseUrl: string,
): HermesProfileLeaseStore {
  const existing = shared.get(databaseUrl);
  if (existing) return existing;
  const sql = new SQL({ ...addressOf(databaseUrl), max: 3 });

  const store: HermesProfileLeaseStore = {
    async acquire(input) {
      const ttlMs = input.ttlMs ?? HERMES_LEASE_TTL_MS;
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`hermes-lease:${input.botId}`}, 0))`;
        const [current] = await tx`
          SELECT run_id, thread_id, waiting_for_approval, expires_at > now() AS live
          FROM agent_hermes_profile_lease WHERE bot_id = ${input.botId}`;
        if (current && current.run_id !== input.runId) {
          if (current.live === true)
            return {
              ok: false,
              holderRunId: current.run_id as string,
              holderThreadId: current.thread_id as string,
              waitingForApproval: current.waiting_for_approval === true,
            };
          // The holder is dead: its snapshot goes with it, and nothing is emitted for it.
          await tx`DELETE FROM agent_hermes_run_snapshot
            WHERE bot_id = ${input.botId} AND run_id = ${current.run_id}`;
        }
        const [row] = await tx`
          INSERT INTO agent_hermes_profile_lease
            (bot_id, run_id, thread_id, expires_at, acquired_at, renewed_at)
          VALUES (${input.botId}, ${input.runId}, ${input.threadId},
            now() + (${ttlMs}::int * interval '1 millisecond'), now(), now())
          ON CONFLICT (bot_id) DO UPDATE SET
            run_id = EXCLUDED.run_id,
            thread_id = EXCLUDED.thread_id,
            expires_at = EXCLUDED.expires_at,
            waiting_for_approval = false,
            acquired_at = CASE
              WHEN agent_hermes_profile_lease.run_id = EXCLUDED.run_id
                THEN agent_hermes_profile_lease.acquired_at
              ELSE now() END,
            renewed_at = now()
          RETURNING expires_at`;
        await tx`
          INSERT INTO agent_hermes_run_snapshot (run_id, bot_id, thread_id, message_id)
          VALUES (${input.runId}, ${input.botId}, ${input.threadId}, ${input.messageId ?? null})
          ON CONFLICT (run_id) DO NOTHING`;
        return {
          ok: true,
          expiresAt: new Date(row.expires_at as Date).toISOString(),
        };
      }) as Promise<HermesLeaseAcquired | HermesLeaseBusy>;
    },

    async renew(input) {
      const ttlMs = input.ttlMs ?? HERMES_LEASE_TTL_MS;
      const rows = await sql`
        UPDATE agent_hermes_profile_lease SET
          expires_at = now() + (${ttlMs}::int * interval '1 millisecond'),
          renewed_at = now(),
          waiting_for_approval = COALESCE(${input.waitingForApproval ?? null}::boolean, waiting_for_approval)
        WHERE bot_id = ${input.botId} AND run_id = ${input.runId} AND expires_at > now()
        RETURNING 1 AS renewed`;
      return rows.length === 1;
    },

    async release(input) {
      const rows = await sql`
        DELETE FROM agent_hermes_profile_lease
        WHERE bot_id = ${input.botId} AND run_id = ${input.runId}
        RETURNING 1 AS released`;
      return rows.length === 1;
    },

    async lockForWrite(input) {
      const ttlMs = input.ttlMs ?? 60_000;
      const runId = `write-${crypto.randomUUID()}`;
      const taken = await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`hermes-lease:${input.botId}`}, 0))`;
        const [current] = await tx`
          SELECT run_id, thread_id, waiting_for_approval, expires_at > now() AS live
          FROM agent_hermes_profile_lease WHERE bot_id = ${input.botId}`;
        if (current && current.live === true)
          return {
            ok: false as const,
            holderRunId: current.run_id as string,
            holderThreadId: current.thread_id as string,
            waitingForApproval: current.waiting_for_approval === true,
          };
        if (current)
          await tx`DELETE FROM agent_hermes_run_snapshot
            WHERE bot_id = ${input.botId} AND run_id = ${current.run_id}`;
        await tx`
          INSERT INTO agent_hermes_profile_lease
            (bot_id, run_id, thread_id, expires_at, acquired_at, renewed_at)
          VALUES (${input.botId}, ${runId}, 'memory-write',
            now() + (${ttlMs}::int * interval '1 millisecond'), now(), now())
          ON CONFLICT (bot_id) DO UPDATE SET
            run_id = EXCLUDED.run_id,
            thread_id = EXCLUDED.thread_id,
            expires_at = EXCLUDED.expires_at,
            waiting_for_approval = false,
            acquired_at = now(),
            renewed_at = now()`;
        return { ok: true as const };
      });
      if (!taken.ok) return taken;
      return {
        ok: true,
        release: () => store.release({ botId: input.botId, runId }),
      };
    },

    async holder(botId) {
      const [row] = await sql`
        SELECT run_id, expires_at FROM agent_hermes_profile_lease
        WHERE bot_id = ${botId} AND expires_at > now()`;
      return row
        ? {
            runId: row.run_id as string,
            expiresAt: new Date(row.expires_at as Date).toISOString(),
          }
        : null;
    },

    async close() {
      shared.delete(databaseUrl);
      await sql.close();
    },
  };
  shared.set(databaseUrl, store);
  return store;
}
