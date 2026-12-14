/**
 * A computer step runs once, whoever asks and however often (#501).
 *
 * The key is `(userId, botId, threadId, toolCallId)`: a reconnection, a page retry and a carried
 * turn all name the same four. The first caller claims the row and acts; the others read it. The
 * claim happens BEFORE the policy, the approval and the audit, so a repeat never asks the person
 * twice and never writes a second trail row.
 *
 * WHAT IS KEPT IS SEALED. A step's result may hold page text, a command's output or a file; the row
 * is encrypted with the deployment key, redacted under the audit rules and capped. It is read only
 * by this service to answer a repeat, and the worker removes it under `AUDIT_RETENTION_DAYS`.
 */

import { randomUUID } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq, inArray, lt } from "drizzle-orm";
import { redactAuditPayload } from "../audit";
import type { Database } from "../db/client";
import {
  type ComputerStepStatus,
  computerSteps,
} from "../db/schema/computer-steps";

export type ComputerStepRecord = typeof computerSteps.$inferSelect;

export type ComputerStepFailure = {
  message: string;
  code?: string;
  status?: number;
  rule?: string;
};

export type ComputerStepStore = {
  /** Claim atomically; `created` says whether this caller owns the run. */
  claim(input: {
    userId: string;
    botId: string;
    threadId: string;
    toolCallId: string;
    runId: string;
    tool: string;
    owner: string;
    now: Date;
    leaseUntil: Date;
  }): Promise<{ created: boolean; step: ComputerStepRecord | null }>;
  get(input: {
    userId: string;
    botId: string;
    threadId: string;
    toolCallId: string;
  }): Promise<ComputerStepRecord | null>;
  /** The owner writes the outcome; a sweeper may have marked it `unknown` meanwhile. */
  finish(input: {
    userId: string;
    botId: string;
    threadId: string;
    toolCallId: string;
    owner: string;
    status: "done" | "failed" | "unknown";
    outcomeCiphertext: string | null;
    now: Date;
  }): Promise<boolean>;
  /** `running` rows whose lease expired become `unknown`; never `done`. */
  markStale(now: Date): Promise<number>;
  /** Remove rows older than the audit retention window. */
  purge(before: Date): Promise<number>;
};

const keyOf = (input: {
  userId: string;
  botId: string;
  threadId: string;
  toolCallId: string;
}) =>
  and(
    eq(computerSteps.userId, input.userId),
    eq(computerSteps.botId, input.botId),
    eq(computerSteps.threadId, input.threadId),
    eq(computerSteps.toolCallId, input.toolCallId),
  );

export function createComputerStepStore(database: Database): ComputerStepStore {
  return {
    async claim(input) {
      const [created] = await database
        .insert(computerSteps)
        .values({
          userId: input.userId,
          botId: input.botId,
          threadId: input.threadId,
          toolCallId: input.toolCallId,
          runId: input.runId,
          tool: input.tool,
          status: "running",
          owner: input.owner,
          leaseUntil: input.leaseUntil,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .onConflictDoNothing()
        .returning();
      if (created) return { created: true, step: created };
      const [existing] = await database
        .select()
        .from(computerSteps)
        .where(keyOf(input))
        .limit(1);
      return { created: false, step: existing ?? null };
    },

    async get(input) {
      const [row] = await database
        .select()
        .from(computerSteps)
        .where(keyOf(input))
        .limit(1);
      return row ?? null;
    },

    async finish(input) {
      const [row] = await database
        .update(computerSteps)
        .set({
          status: input.status,
          outcomeCiphertext: input.outcomeCiphertext,
          updatedAt: input.now,
        })
        .where(
          and(
            keyOf(input),
            eq(computerSteps.owner, input.owner),
            inArray(computerSteps.status, [
              "running",
              "unknown",
            ] satisfies ComputerStepStatus[]),
          ),
        )
        .returning({ id: computerSteps.id });
      return Boolean(row);
    },

    async markStale(now) {
      const rows = await database
        .update(computerSteps)
        .set({ status: "unknown", updatedAt: now })
        .where(
          and(
            eq(computerSteps.status, "running"),
            lt(computerSteps.leaseUntil, now),
          ),
        )
        .returning({ id: computerSteps.id });
      return rows.length;
    },

    async purge(before) {
      const rows = await database
        .delete(computerSteps)
        .where(lt(computerSteps.createdAt, before))
        .returning({ id: computerSteps.id });
      return rows.length;
    },
  };
}

export class ComputerStepRunningError extends Error {
  readonly code = "COMPUTER_STEP_RUNNING";
  readonly retryable = true;
  constructor() {
    super("This computer step is still running. Ask again with the same ids.");
    this.name = "ComputerStepRunningError";
  }
}

export class ComputerStepUnknownError extends Error {
  readonly code = "COMPUTER_STEP_OUTCOME_UNKNOWN";
  constructor() {
    super(
      "This computer step was cut off before it answered. It is not run again; check the page before deciding.",
    );
    this.name = "ComputerStepUnknownError";
  }
}

export type ComputerStepRun<T> =
  | { taken: false; result: T }
  | { taken: true; status: "done"; result: unknown }
  | { taken: true; status: "failed"; error: ComputerStepFailure };

export type ComputerStepService = {
  run<T>(
    input: {
      userId: string;
      botId: string;
      threadId: string;
      toolCallId: string;
      runId: string;
      tool: string;
      execute: () => Promise<T>;
    },
    options?: {
      /** A pause (the person has to answer) is not a failure and is not retried. */
      isPause?: (error: unknown) => boolean;
      /** How long a repeat of a running step waits before answering 409. */
      waitMs?: number;
      /** The caller's own error mapping, so a repeat returns the same status and rule. */
      failureOf?: (error: unknown) => ComputerStepFailure;
    },
  ): Promise<ComputerStepRun<T>>;
  markStale(now?: Date): Promise<number>;
  purge(before: Date): Promise<number>;
};

const DEFAULT_LEASE_MS = 20 * 60 * 1000;
const DEFAULT_MAX_OUTCOME_BYTES = 128 * 1024;
const FAILURE_MESSAGE_MAX = 2_000;

function messageOf(error: unknown): string {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "The step failed.";
  return message.slice(0, FAILURE_MESSAGE_MAX);
}

function failureOf(error: unknown): ComputerStepFailure {
  const record =
    error && typeof error === "object"
      ? (error as {
          code?: unknown;
          status?: unknown;
          rule?: unknown;
        })
      : {};
  return {
    message: messageOf(error),
    ...(typeof record.code === "string" ? { code: record.code } : {}),
    ...(typeof record.status === "number" ? { status: record.status } : {}),
    ...(typeof record.rule === "string" ? { rule: record.rule } : {}),
  };
}

type SealedOutcome =
  | { v: 1; ok: true; result: unknown }
  | { v: 1; ok: false; error: ComputerStepFailure };

export function createComputerStepService(options: {
  store: ComputerStepStore;
  /** The deployment key that seals the outcome (the key-encryption key). */
  key: string;
  owner?: string;
  now?: () => number;
  leaseMs?: number;
  maxOutcomeBytes?: number;
  /**
   * Masks a saved secret in a result kept for a repeat (#725). A page's text or a command's output
   * can hold one, and a repeat must not hand it back to the model or the screen.
   */
  redactText?: (input: {
    ownerUserId: string;
    agentId: string | null;
    text: string;
  }) => Promise<string>;
  /** Bytes larger than this are kept as a note, never as the result. */
}): ComputerStepService {
  const owner = options.owner ?? randomUUID();
  const now = options.now ?? Date.now;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const maxOutcomeBytes = options.maxOutcomeBytes ?? DEFAULT_MAX_OUTCOME_BYTES;

  async function seal(outcome: SealedOutcome): Promise<string> {
    return symmetricEncrypt({
      key: options.key,
      data: JSON.stringify(outcome),
    });
  }

  async function open(step: ComputerStepRecord): Promise<SealedOutcome | null> {
    if (!step.outcomeCiphertext) return null;
    try {
      const parsed = JSON.parse(
        await symmetricDecrypt({
          key: options.key,
          data: step.outcomeCiphertext,
        }),
      ) as SealedOutcome;
      return parsed?.v === 1 ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * The result the first run produced, prepared for the row: audit-redacted, secret-redacted, then
   * capped. The caller that ran it still gets the original; only a repeat reads this.
   */
  async function keepable(
    result: unknown,
    scope: { ownerUserId: string; agentId: string | null },
  ): Promise<unknown> {
    const masked = await redactValue(redactAuditPayload(result), scope);
    let serialized: string;
    try {
      serialized = JSON.stringify(masked);
    } catch {
      return {
        truncated: true,
        note: "The step ran once; its result could not be kept.",
      };
    }
    if (serialized === undefined || serialized.length <= maxOutcomeBytes)
      return masked;
    return {
      truncated: true,
      note: "The step ran once; its result was too large to keep. Read the conversation for what it returned.",
    };
  }

  /** Strings anywhere in the kept value, keys untouched: a result is a document or a command output. */
  async function redactValue(
    value: unknown,
    scope: { ownerUserId: string; agentId: string | null },
  ): Promise<unknown> {
    if (typeof value === "string")
      return options.redactText
        ? options.redactText({ ...scope, text: value })
        : value;
    if (Array.isArray(value))
      return Promise.all(value.map((item) => redactValue(item, scope)));
    if (value && typeof value === "object") {
      const entries = await Promise.all(
        Object.entries(value).map(async ([key, nested]) => [
          key,
          await redactValue(nested, scope),
        ]),
      );
      return Object.fromEntries(entries);
    }
    return value;
  }

  async function finish(
    step: ComputerStepRecord,
    status: "done" | "failed" | "unknown",
    outcomeCiphertext: string | null,
  ): Promise<void> {
    try {
      await options.store.finish({
        userId: step.userId,
        botId: step.botId,
        threadId: step.threadId,
        toolCallId: step.toolCallId,
        owner: step.owner,
        status,
        outcomeCiphertext,
        now: new Date(now()),
      });
    } catch {
      /*
       * The action already happened. A failed write leaves `running`; the sweeper turns it into
       * `unknown` and a repeat will not run it again. The caller still gets its result.
       */
    }
  }

  async function waitFor(
    step: ComputerStepRecord,
    waitMs: number,
  ): Promise<ComputerStepRecord> {
    let current = step;
    const deadline = now() + waitMs;
    while (current.status === "running" && now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      current =
        (await options.store.get({
          userId: step.userId,
          botId: step.botId,
          threadId: step.threadId,
          toolCallId: step.toolCallId,
        })) ?? current;
    }
    return current;
  }

  return {
    async run(input, runOptions) {
      /*
       * Without both ids this is the old behaviour: no key, no repeat protection. A page or a
       * script that does not name its step keeps working exactly as before.
       */
      if (!input.threadId || !input.toolCallId)
        return { taken: false, result: await input.execute() };

      const claim = await options.store.claim({
        userId: input.userId,
        botId: input.botId,
        threadId: input.threadId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        tool: input.tool,
        owner,
        now: new Date(now()),
        leaseUntil: new Date(now() + leaseMs),
      });
      if (!claim.step) {
        // A row disappeared between the insert conflict and the read; run it as an unkeyed call
        // rather than click blindly twice.
        throw new ComputerStepRunningError();
      }

      if (!claim.created) {
        const current =
          claim.step.status === "running" && (runOptions?.waitMs ?? 0) > 0
            ? await waitFor(claim.step, runOptions?.waitMs as number)
            : claim.step;
        if (current.status === "running") throw new ComputerStepRunningError();
        if (current.status === "unknown") throw new ComputerStepUnknownError();
        const outcome = await open(current);
        if (!outcome) throw new ComputerStepUnknownError();
        if (!outcome.ok)
          return { taken: true, status: "failed", error: outcome.error };
        return { taken: true, status: "done", result: outcome.result };
      }

      try {
        const result = await input.execute();
        await finish(
          claim.step,
          "done",
          await seal({
            v: 1,
            ok: true,
            result: await keepable(result, {
              ownerUserId: claim.step.userId,
              agentId: claim.step.botId,
            }),
          }),
        );
        return { taken: false, result };
      } catch (error) {
        if (runOptions?.isPause?.(error)) {
          // The run is waiting on a person; the step is not done and must not run again.
          await finish(claim.step, "unknown", null);
          throw error;
        }
        const failure = runOptions?.failureOf?.(error) ?? failureOf(error);
        await finish(
          claim.step,
          "failed",
          await seal({ v: 1, ok: false, error: failure }),
        );
        throw error;
      }
    },

    markStale(at) {
      return options.store.markStale(at ?? new Date(now()));
    },

    purge(before) {
      return options.store.purge(before);
    },
  };
}
