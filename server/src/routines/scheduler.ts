/**
 * The routines schedule inside the API server, for deployments that run no worker beside it.
 *
 * THE LOCK IS A SESSION, SO IT NEEDS A SESSION. `pg_try_advisory_lock` lives on one PostgreSQL
 * connection. A connection borrowed from a pool is returned after the query and the lock is lost; a
 * dedicated reserved connection is held for as long as this process leads. A health read on that same
 * connection every cycle is what notices a connection that died without a FIN: the lock is then gone
 * and the next cycle tries to take it again. Behind a transaction-mode pooler the session is not
 * stable and this election is not supported; run the server on a direct connection or a
 * session-mode pooler.
 *
 * THE TURN IS NOT THE LEASE. `dispatchClaimedRoutines` finishes the queue item as soon as the run row
 * has been opened. The runner then owns the turn; awaiting it here would hold the queue lease for
 * minutes and let another replica claim the same occurrence. So the dispatch starts the runner and
 * returns at once; the runner finishes the run row, and the reaper covers a process that dies before
 * it can.
 *
 * THE WORKER IS NOT REPLACED. This loop runs beside `worker/`, the Kubernetes CronJob and the VPS
 * cron. They all offer and claim through the same queue, whose key names the minute a firing was due,
 * so two of them cannot produce two runs.
 */
import { workOwner } from "@openbot/shared/work-owner";
import type { Database } from "../db/client";
import type { WorkQueue } from "../work/queue";
import type { RoutineRunner } from "./runner";
import type { RoutineStore } from "./store";
import { dispatchClaimedRoutines, offerDueRoutines } from "./sweep";

const LOCK_NAME = "openbot:routines:sweep";
const LOCK_SQL = `select pg_try_advisory_lock(hashtext('${LOCK_NAME}')) as locked`;
const UNLOCK_SQL = `select pg_advisory_unlock(hashtext('${LOCK_NAME}')) as unlocked`;

/** How often a process checks that it still leads, and tries to lead when it does not. */
export const LEADER_CHECK_MS = 5_000;
/** How often the leader offers due routines. */
export const SWEEP_EVERY_MS = 30_000;

type ReservedConnection = {
  unsafe: (query: string) => Promise<unknown>;
  release: () => Promise<void> | void;
};

export type RoutineSchedulerOptions = {
  database: Database;
  routineStore: RoutineStore;
  queue: WorkQueue;
  runner: RoutineRunner;
  /** A name for the queue leases, so a stuck claim traces back to a process. */
  owner?: string;
  /** Tests shorten the leader's checks and the queue lease; production uses the defaults. */
  checkMs?: number;
  sweepMs?: number;
  leaseMs?: number;
  now?: () => Date;
  log?: (line: string) => void;
};

export type RoutineScheduler = { stop: () => Promise<void> };

/**
 * Start the in-server schedule. Returns a `stop` that clears the timer, releases the leader
 * connection and unlocks it; a restart of the process therefore leaves no phantom leader.
 */
export function startRoutineScheduler(
  options: RoutineSchedulerOptions,
): RoutineScheduler {
  const checkMs = options.checkMs ?? LEADER_CHECK_MS;
  const sweepMs = options.sweepMs ?? SWEEP_EVERY_MS;
  const owner = options.owner ?? workOwner("routines");
  const log =
    options.log ??
    ((line: string) => {
      console.info(line);
    });
  const now = options.now ?? (() => new Date());

  let reserved: ReservedConnection | null = null;
  let leader = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSweep = Number.NEGATIVE_INFINITY;

  async function releaseLeader(): Promise<void> {
    const connection = reserved;
    reserved = null;
    leader = false;
    if (!connection) return;
    try {
      await connection.unsafe(UNLOCK_SQL);
    } catch {
      // The connection may already be gone; releasing it is still the right next step.
    }
    try {
      await connection.release();
    } catch {
      // A reserved connection that cannot be released is closed by the driver with the process.
    }
  }

  /** Try to lead; a leader first proves its own connection is still alive. */
  async function ensureLeader(): Promise<boolean> {
    if (leader && reserved) {
      try {
        await reserved.unsafe("select 1");
        return true;
      } catch {
        await releaseLeader();
      }
    }
    if (!reserved) {
      try {
        reserved = (await (
          options.database.$client as unknown as {
            reserve: () => Promise<ReservedConnection>;
          }
        ).reserve()) as ReservedConnection;
      } catch (error) {
        log(
          JSON.stringify({
            type: "routine-scheduler-reserve-failed",
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
        return false;
      }
    }
    try {
      const rows = (await reserved.unsafe(LOCK_SQL)) as Array<{
        locked?: boolean;
      }>;
      if (rows[0]?.locked === true) {
        leader = true;
        return true;
      }
      await releaseLeader();
      return false;
    } catch (error) {
      log(
        JSON.stringify({
          type: "routine-scheduler-lock-failed",
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      await releaseLeader();
      return false;
    }
  }

  /**
   * Start the turn and return without waiting for it. The sweep has already written the run row and
   * finishes the queue item as soon as this returns; the runner's outcome goes to the row and the
   * conversation, never back to the queue.
   */
  function dispatch(routineRunId: string): Promise<void> {
    void options.runner.run(routineRunId).catch((error: unknown) => {
      log(
        JSON.stringify({
          type: "routine-scheduler-run-failed",
          routineRunId,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    });
    return Promise.resolve();
  }

  async function oneSweep(): Promise<void> {
    const { offered } = await offerDueRoutines({
      routineStore: options.routineStore,
      queue: options.queue,
      dispatch,
      owner,
    });
    const report = await dispatchClaimedRoutines({
      routineStore: options.routineStore,
      queue: options.queue,
      dispatch,
      owner,
      ...(options.leaseMs === undefined ? {} : { leaseMs: options.leaseMs }),
    });
    if (offered.length > 0 || report.considered > 0)
      log(
        JSON.stringify({
          type: "routine-scheduler-sweep",
          offered,
          considered: report.considered,
          fired: report.fired,
          skipped: report.skipped,
        }),
      );
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    try {
      if (await ensureLeader()) {
        const at = now().getTime();
        if (at - lastSweep >= sweepMs) {
          lastSweep = at;
          await oneSweep();
        }
      }
    } catch (error) {
      log(
        JSON.stringify({
          type: "routine-scheduler-tick-failed",
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      if (!stopped)
        timer = setTimeout(() => {
          void tick();
        }, checkMs);
    }
  }

  void tick();

  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await releaseLeader();
    },
  };
}
