import { randomUUID } from "node:crypto";
import {
  SUBAGENT_MAX_AUTO_RESUMES,
  type SubagentInterruptReason,
  type SubagentRunStatus,
  type SubagentRunSummary,
} from "@openbot/shared/subagent";
import { and, desc, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { subagentRuns } from "../db/schema/subagents";
import type { RunOrigin } from "./run-origin";

/** Default lease TTL for a live subagent run (90 seconds). */
export const SUBAGENT_LEASE_TTL_MS = 90_000;
/** Default lease heartbeat interval while a subagent is running (30 seconds). */
export const SUBAGENT_LEASE_RENEW_INTERVAL_MS = 30_000;

export type SubagentRunRecord = {
  id: string;
  ownerUserId: string;
  agentId: string;
  parentThreadId: string;
  parentRunId: string | null;
  threadId: string;
  workspaceDir: string | null;
  task: string;
  answerWanted: string;
  status: SubagentRunStatus;
  interruptReason: SubagentInterruptReason | null;
  error: string | null;
  lastStep: string | null;
  steps: number;
  resumeCount: number;
  maxResumes: number;
  autoResume: boolean;
  runOrigin?: RunOrigin | null;
  runOriginChannel?: string | null;
  partialOutput: string | null;
  finalAnswer: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
};

export type NewSubagentRun = {
  id: string;
  ownerUserId: string;
  agentId: string;
  parentThreadId: string;
  parentRunId?: string | null;
  threadId: string;
  workspaceDir?: string | null;
  task: string;
  answerWanted: string;
  autoResume?: boolean;
  maxResumes?: number;
  runOrigin?: RunOrigin | null;
  runOriginChannel?: string | null;
};

export type SubagentRunStore = {
  /** Identifier of the process/replica that owns leases created or claimed through this store. */
  readonly leaseOwner: string;
  create(input: NewSubagentRun): Promise<SubagentRunRecord>;
  get(
    ownerUserId: string,
    parentThreadId: string,
    id: string,
  ): Promise<SubagentRunRecord | null>;
  listForParent(
    ownerUserId: string,
    parentThreadId: string,
  ): Promise<SubagentRunRecord[]>;
  /** Extend the lease TTL while this process is actively executing the run. */
  renewLease(id: string): Promise<boolean>;
  /** Cheap DB check verifying this process still owns an active, unexpired lease for the run (#796). */
  ownsLease?(id: string): Promise<boolean>;
  recordProgress(
    id: string,
    input: {
      steps: number;
      lastStep?: string | null;
      partialOutput?: string | null;
    },
  ): Promise<void>;
  /**
   * Mark a run completed ONLY if this store still owns the active lease (or the row has no lease).
   * Returns the updated row if written, or `null` if another process took over the run.
   */
  markCompleted(
    id: string,
    input: { answer: string; steps: number },
  ): Promise<SubagentRunRecord | null>;
  markHandedBack(
    id: string,
    input: { steps: number; partialOutput?: string | null; reason: string },
  ): Promise<SubagentRunRecord | null>;
  markInterrupted(
    id: string,
    input: {
      reason: SubagentInterruptReason;
      error?: string | null;
      steps: number;
      lastStep?: string | null;
      partialOutput?: string | null;
    },
  ): Promise<SubagentRunRecord | null>;
  /**
   * Mark a run failed ONLY if this store still owns the active lease (or the row has no lease).
   * Returns the updated row if written, or `null` if another process took over the run.
   */
  markFailed(
    id: string,
    input: {
      reason: SubagentInterruptReason;
      error: string;
      steps: number;
      lastStep?: string | null;
      partialOutput?: string | null;
    },
  ): Promise<SubagentRunRecord | null>;
  /**
   * Atomically claim an interrupted run for continuation in the same thread & workspace,
   * incrementing `resumeCount`, moving `status` back to `running`, and acquiring a fresh lease
   * for this process. Returns null if the run does not belong to `(ownerUserId, parentThreadId)`,
   * is not `interrupted`, or reached `maxResumes`.
   */
  claimForResume(
    ownerUserId: string,
    parentThreadId: string,
    id: string,
  ): Promise<SubagentRunRecord | null>;
  /**
   * Called once on server boot: marks ONLY `running` rows whose lease has expired (or is NULL)
   * as `interrupted` (`reason: 'restart'`), never stealing live runs still renewed by another
   * process during a rolling deploy (#796).
   */
  markRunningInterruptedOnBoot(options?: {
    reason?: "restart" | "lease_expired";
  }): Promise<SubagentRunRecord[]>;
  /**
   * Runs the whole boot recovery under one PostgreSQL session lock, so two processes booting
   * together cannot mark each other's freshly claimed runs as interrupted and run one subagent
   * twice (#796). Returns null when another process holds the lock.
   */
  withBootRecoveryLock<T>(work: () => Promise<T>): Promise<T | null>;
};

export function toSubagentRunSummary(
  row: SubagentRunRecord,
): SubagentRunSummary {
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    agentId: row.agentId,
    parentThreadId: row.parentThreadId,
    parentRunId: row.parentRunId,
    threadId: row.threadId,
    workspaceDir: row.workspaceDir,
    task: row.task,
    answerWanted: row.answerWanted,
    status: row.status,
    interruptReason: row.interruptReason,
    error: row.error,
    lastStep: row.lastStep,
    steps: row.steps,
    resumeCount: row.resumeCount,
    maxResumes: row.maxResumes,
    autoResume: row.autoResume,
    partialOutput: row.partialOutput,
    finalAnswer: row.finalAnswer,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export function createSubagentRunStore(
  database: Database,
  options?: {
    leaseOwner?: string;
    leaseTtlMs?: number;
    now?: () => Date;
  },
): SubagentRunStore {
  const leaseOwner =
    options?.leaseOwner?.trim() ||
    `proc-${process.pid}-${randomUUID().slice(0, 8)}`;
  const leaseTtlMs = options?.leaseTtlMs ?? SUBAGENT_LEASE_TTL_MS;
  const now = options?.now ?? (() => new Date());

  const ownedLeaseCondition = or(
    eq(subagentRuns.leaseOwner, leaseOwner),
    isNull(subagentRuns.leaseOwner),
  );

  return {
    leaseOwner,

    async create(input) {
      const current = now();
      const expiresAt = new Date(current.getTime() + leaseTtlMs);
      const [row] = await database
        .insert(subagentRuns)
        .values({
          id: input.id,
          ownerUserId: input.ownerUserId,
          agentId: input.agentId,
          parentThreadId: input.parentThreadId,
          parentRunId: input.parentRunId ?? null,
          threadId: input.threadId,
          workspaceDir: input.workspaceDir ?? null,
          task: input.task,
          answerWanted: input.answerWanted,
          status: "running",
          autoResume: input.autoResume ?? true,
          maxResumes: input.maxResumes ?? SUBAGENT_MAX_AUTO_RESUMES,
          runOrigin: input.runOrigin ?? null,
          runOriginChannel: input.runOriginChannel ?? null,
          leaseOwner,
          leaseExpiresAt: expiresAt,
          createdAt: current,
          updatedAt: current,
        })
        .returning();
      if (!row) throw new Error("Failed to insert subagent_runs row.");
      return row;
    },

    async get(ownerUserId, parentThreadId, id) {
      const [row] = await database
        .select()
        .from(subagentRuns)
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.ownerUserId, ownerUserId),
            eq(subagentRuns.parentThreadId, parentThreadId),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    async listForParent(ownerUserId, parentThreadId) {
      return database
        .select()
        .from(subagentRuns)
        .where(
          and(
            eq(subagentRuns.ownerUserId, ownerUserId),
            eq(subagentRuns.parentThreadId, parentThreadId),
          ),
        )
        .orderBy(desc(subagentRuns.createdAt))
        .limit(50);
    },

    async renewLease(id) {
      const current = now();
      const nextExpiry = new Date(current.getTime() + leaseTtlMs);
      const [row] = await database
        .update(subagentRuns)
        .set({
          leaseExpiresAt: nextExpiry,
          updatedAt: current,
        })
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.status, "running"),
            eq(subagentRuns.leaseOwner, leaseOwner),
          ),
        )
        .returning({ id: subagentRuns.id });
      return Boolean(row);
    },

    async ownsLease(id) {
      const current = now();
      const [row] = await database
        .select({ id: subagentRuns.id })
        .from(subagentRuns)
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.status, "running"),
            eq(subagentRuns.leaseOwner, leaseOwner),
            or(
              isNull(subagentRuns.leaseExpiresAt),
              sql`${subagentRuns.leaseExpiresAt} > ${current}`,
            ),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async recordProgress(id, input) {
      const current = now();
      const nextExpiry = new Date(current.getTime() + leaseTtlMs);
      await database
        .update(subagentRuns)
        .set({
          steps: input.steps,
          ...(input.lastStep !== undefined ? { lastStep: input.lastStep } : {}),
          ...(input.partialOutput !== undefined
            ? { partialOutput: input.partialOutput?.slice(0, 4000) ?? null }
            : {}),
          leaseExpiresAt: nextExpiry,
          updatedAt: current,
        })
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.status, "running"),
            ownedLeaseCondition,
          ),
        );
    },

    async markCompleted(id, input) {
      const current = now();
      const [row] = await database
        .update(subagentRuns)
        .set({
          status: "completed",
          finalAnswer: input.answer,
          steps: input.steps,
          interruptReason: null,
          error: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: current,
          finishedAt: current,
        })
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.status, "running"),
            ownedLeaseCondition,
          ),
        )
        .returning();
      return row ?? null;
    },

    async markHandedBack(id, input) {
      const current = now();
      const [row] = await database
        .update(subagentRuns)
        .set({
          status: "handed_back",
          steps: input.steps,
          partialOutput: input.partialOutput?.slice(0, 4000) ?? null,
          error: input.reason.slice(0, 500),
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: current,
          finishedAt: current,
        })
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.status, "running"),
            ownedLeaseCondition,
          ),
        )
        .returning();
      return row ?? null;
    },

    async markInterrupted(id, input) {
      const current = now();
      const [row] = await database
        .update(subagentRuns)
        .set({
          status: "interrupted",
          interruptReason: input.reason,
          error: input.error?.slice(0, 500) ?? null,
          steps: input.steps,
          ...(input.lastStep !== undefined ? { lastStep: input.lastStep } : {}),
          ...(input.partialOutput !== undefined
            ? { partialOutput: input.partialOutput?.slice(0, 4000) ?? null }
            : {}),
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: current,
        })
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.status, "running"),
            ownedLeaseCondition,
          ),
        )
        .returning();
      return row ?? null;
    },

    async markFailed(id, input) {
      const current = now();
      const [row] = await database
        .update(subagentRuns)
        .set({
          status: "failed",
          interruptReason: input.reason,
          error: input.error.slice(0, 500),
          steps: input.steps,
          ...(input.lastStep !== undefined ? { lastStep: input.lastStep } : {}),
          ...(input.partialOutput !== undefined
            ? { partialOutput: input.partialOutput?.slice(0, 4000) ?? null }
            : {}),
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: current,
          finishedAt: current,
        })
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.status, "running"),
            ownedLeaseCondition,
          ),
        )
        .returning();
      return row ?? null;
    },

    async claimForResume(ownerUserId, parentThreadId, id) {
      const current = now();
      const expiresAt = new Date(current.getTime() + leaseTtlMs);
      const [row] = await database
        .update(subagentRuns)
        .set({
          status: "running",
          resumeCount: sql`${subagentRuns.resumeCount} + 1`,
          leaseOwner,
          leaseExpiresAt: expiresAt,
          updatedAt: current,
        })
        .where(
          and(
            eq(subagentRuns.id, id),
            eq(subagentRuns.ownerUserId, ownerUserId),
            eq(subagentRuns.parentThreadId, parentThreadId),
            eq(subagentRuns.status, "interrupted"),
            lt(subagentRuns.resumeCount, subagentRuns.maxResumes),
          ),
        )
        .returning();
      return row ?? null;
    },

    async markRunningInterruptedOnBoot(options?: {
      reason?: "restart" | "lease_expired";
    }) {
      const current = now();
      const reason = options?.reason ?? "restart";
      const errorText =
        reason === "lease_expired"
          ? "Subagent lease expired before completion."
          : "Server restarted while subagent was running.";
      const rows = await database
        .update(subagentRuns)
        .set({
          status: "interrupted",
          interruptReason: reason,
          error: errorText,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: current,
        })
        .where(
          and(
            eq(subagentRuns.status, "running"),
            or(
              isNull(subagentRuns.leaseExpiresAt),
              lte(subagentRuns.leaseExpiresAt, current),
            ),
          ),
        )
        .returning();
      return rows;
    },

    async withBootRecoveryLock<T>(work: () => Promise<T>): Promise<T | null> {
      const client = database.$client as unknown as {
        reserve?: () => Promise<{
          unsafe: (query: string) => Promise<unknown>;
          release: () => Promise<void> | void;
        }>;
      };
      if (!client.reserve) return work();
      const connection = await client.reserve();
      try {
        const rows = (await connection.unsafe(
          BOOT_RECOVERY_LOCK_SQL,
        )) as Array<{
          locked?: boolean;
        }>;
        if (rows[0]?.locked !== true) return null;
        try {
          return await work();
        } finally {
          await connection
            .unsafe(BOOT_RECOVERY_UNLOCK_SQL)
            .catch(() => undefined);
        }
      } finally {
        try {
          await connection.release();
        } catch {
          // A reserved connection that cannot be released is closed by the driver with the process.
        }
      }
    },
  };
}

const BOOT_RECOVERY_LOCK_NAME = "openbot:subagent:boot-recovery";
const BOOT_RECOVERY_LOCK_SQL = `select pg_try_advisory_lock(hashtext('${BOOT_RECOVERY_LOCK_NAME}')) as locked`;
const BOOT_RECOVERY_UNLOCK_SQL = `select pg_advisory_unlock(hashtext('${BOOT_RECOVERY_LOCK_NAME}')) as unlocked`;
