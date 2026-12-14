/**
 * The tool every Bot uses to give a piece of its own work to a subagent.
 *
 * A SUBAGENT IS THE SAME BOT, RUN AGAIN. A fresh headless turn of the Bot that called it, as the same
 * person and the same initiator, one level deeper, in a thread of its own: so it holds exactly the
 * Bot's granted tools, its computer, its approval rules and its standing instructions, and nothing
 * the Bot was not given. What it does not have is the conversation. It starts from the task alone and
 * hands back only its answer, which is the point: the Bot's own context stays clean for planning and
 * deciding, and twenty pages of reading stay in the subagent's thread.
 *
 * DURABLE RESUME (#796, adapted from NousResearch/hermes-agent #154163/#154353/#164016, MIT):
 * Every subagent run is persisted (`subagent_runs`) with its thread, workspace folder, last step,
 * and interrupt reason. On restart, crash, or rate limit it is marked `interrupted` and (when
 * `autoResume` is enabled, up to `maxResumes = 2`) resumes in the SAME thread and folder without
 * sending a fake intermediate reply to the parent. Parents can also call
 * `run_subagent(action="continue", subagentRunId=...)` on an interrupted run.
 *
 * No nesting: a subagent is built with no coordination at all, so it is offered neither this nor
 * `message_bot` nor `ask_person`, and its thread is no conversation a coordination callback accepts.
 */

import type { AbstractAgent, Message } from "@ag-ui/client";
import {
  canAutoResume,
  classifySubagentFailure,
  formatSubagentContinuePrompt,
  formatSubagentStoppedMessage,
  SUBAGENT_MAX_AUTO_RESUMES,
  SUBAGENT_TOOL,
  SUBAGENTS_PER_ANSWER,
  type SubagentInterruptReason,
  type SubagentResult,
  subagentThreadId,
} from "@openbot/shared/subagent";
import type { GrantedTool, ToolExecution } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { z } from "zod";
import { currentApprovalContext } from "../approvals/types";
import {
  type AuditInitiator,
  type AuditStore,
  DEPLOYMENT_INITIATOR,
  recordAuditEvent,
} from "../audit";
import { guardedTurnRunner } from "../model-accounts/proxy-runs";
import { REFUSAL_MARKER } from "../plugins/tools";
import type { ProductSurface } from "../telemetry/product";
import {
  currentRunOrigin,
  inheritRunOrigin,
  type RunOrigin,
  withRunOrigin,
} from "./run-origin";
import {
  SUBAGENT_LEASE_RENEW_INTERVAL_MS,
  type SubagentRunRecord,
  type SubagentRunStore,
} from "./subagent-store";
import {
  classifyStreamEvent,
  DEFAULT_SUBAGENT_INACTIVITY_MS,
  SubagentInactivityWatchdog,
} from "./subagent-watchdog";

const parameters = z.object({
  action: z
    .enum(["start", "continue"])
    .optional()
    .default("start")
    .describe(
      'Use "start" (default) for a new subagent, or "continue" with subagentRunId to resume an interrupted subagent in its same thread and folder.',
    ),
  task: z
    .string()
    .optional()
    .describe(
      "The piece of work, complete in itself (required when action is start). The subagent sees none of this conversation, so include every name, date, id and constraint it needs",
    ),
  answer: z
    .string()
    .optional()
    .describe(
      "What to hand back (required when action is start): a list, a figure, a short summary with its sources, a yes or no with the reason",
    ),
  subagentRunId: z
    .string()
    .optional()
    .describe(
      'The id of an interrupted subagent run from this conversation (required when action is "continue").',
    ),
  instruction: z
    .string()
    .optional()
    .describe('Optional extra guidance when action is "continue".'),
  autoResume: z
    .boolean()
    .optional()
    .describe(
      "Whether to automatically resume on crash or rate limit in the same thread (default true, max 2 resumes).",
    ),
});

export const SUBAGENT_HANDED_BACK =
  "Handed back to your conversation with this Bot, where you're asked instead.";

/**
 * Thrown before executing a side-effecting tool when this process lost its subagent lease
 * to another replica, preventing duplicate writes or external actions (#796).
 */
export class SubagentLeaseLostError extends Error {
  readonly subagentRunId: string;
  readonly leaseOwner: string;
  constructor(subagentRunId: string, leaseOwner: string) {
    super(
      `Subagent run ${subagentRunId} lost its lease (owner ${leaseOwner}); stopping before executing side-effecting tool.`,
    );
    this.name = "SubagentLeaseLostError";
    this.subagentRunId = subagentRunId;
    this.leaseOwner = leaseOwner;
  }
}

/**
 * Wraps a list of executable tools so every tool execution first checks that this process still
 * holds the active DB lease for `subagentRunId`. If the lease was lost or taken over, aborts the
 * turn and throws `SubagentLeaseLostError` without invoking the underlying tool (#796).
 */
export function guardSubagentToolsWithLease<
  T extends { execute: (...args: any[]) => Promise<any> },
>(
  tools: readonly T[],
  guard: {
    subagentRunId: string;
    leaseOwner: string;
    checkLease: () => Promise<boolean>;
    onLeaseLost?: (error: SubagentLeaseLostError) => void;
  },
): T[] {
  return tools.map((tool) => ({
    ...tool,
    execute: async (...args: unknown[]) => {
      // A read has no effect to duplicate, so it must not pay for a database round-trip (#796).
      if ((tool as { reads?: true }).reads === true) {
        return tool.execute(...args);
      }
      const stillOwned = await guard.checkLease();
      if (!stillOwned) {
        const err = new SubagentLeaseLostError(
          guard.subagentRunId,
          guard.leaseOwner,
        );
        guard.onLeaseLost?.(err);
        throw err;
      }
      return tool.execute(...args);
    },
  }));
}

export type SubagentParent = {
  runId?: string;
  rootTaskId?: string;
  surface?: ProductSurface;
  actorId: string;
  botId: string;
  threadId: string;
  initiator: AuditInitiator;
  depth?: number;
  runOrigin?: RunOrigin;
  runOriginChannel?: string;
};

type TurnOptions = Parameters<typeof createTurnRunner>[0];

function framed(task: string, answer: string): string {
  return [
    "You are a subagent: you were given one part of a larger piece of work, to do on your own. Nobody is watching this run and you cannot ask the person anything. Do the work with your tools, then reply with the answer asked for and nothing else.",
    "If an action needs the person's approval, it is handed back to the main conversation; do not look for another way to do it.",
    `Task: ${task}`,
    `Answer wanted: ${answer}`,
  ].join("\n\n");
}

function stepsIn(messages: readonly Message[]): number {
  return messages.reduce(
    (sum, message) =>
      sum +
      (message.role === "assistant" ? (message.toolCalls?.length ?? 0) : 0),
    0,
  );
}

function toolsIn(messages: readonly Message[]): string[] {
  return messages.flatMap((message) =>
    message.role === "assistant"
      ? (message.toolCalls ?? []).map((call) => call.function.name)
      : [],
  );
}

function saidIn(messages: readonly Message[]): string | undefined {
  const said = messages
    .flatMap((message) =>
      message.role === "assistant" &&
      typeof message.content === "string" &&
      message.content.trim()
        ? [message.content.trim()]
        : [],
    )
    .join("\n\n");
  return said || undefined;
}

const DEFAULT_RATE_LIMIT_BACKOFF_MS = 1_500;

export function createSubagents(options: {
  turn: Omit<TurnOptions, "buildAgentFor" | "components">;
  buildAgentFor: TurnOptions["buildAgentFor"];
  withdrawApprovals: (ownerUserId: string, runId: string) => Promise<unknown>;
  asksEveryStep?: (ownerUserId: string, threadId: string) => Promise<boolean>;
  perAnswer?: number;
  inactivityMs?: number;
  auditStore?: AuditStore;
  /** Durable store for subagent runs (#796). Optional so existing unit tests keep working. */
  store?: SubagentRunStore;
  /** Default auto-resume flag (default true, #796). */
  autoResumeDefault?: boolean;
  /** Default max automatic resumes per subagent (default 2, #796). */
  maxResumes?: number;
  /** Optional workspace folder resolver for a subagent run. */
  workspaceDirFor?: (botId: string, ownerUserId: string) => string | null;
  /** Checks whether a parent thread belongs to an external conversation (guards legacy rows with null `runOrigin`). */
  isExternalThread?: (
    ownerUserId: string,
    parentThreadId: string,
  ) => Promise<boolean>;
  /** Wait function for rate-limit backoff (injectable for deterministic tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Backoff delay in ms before auto-resuming after a rate limit. */
  rateLimitBackoffMs?: number;
  now?: () => number;
}) {
  const perAnswer = options.perAnswer ?? SUBAGENTS_PER_ANSWER;
  const subagentInactivityMs =
    options.inactivityMs ??
    TURN_LIMITS.subagentInactivityMs ??
    DEFAULT_SUBAGENT_INACTIVITY_MS;
  const autoResumeDefault = options.autoResumeDefault ?? true;
  const maxResumes = options.maxResumes ?? SUBAGENT_MAX_AUTO_RESUMES;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const rateLimitBackoffMs =
    options.rateLimitBackoffMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;

  /**
   * Executes one attempt of a subagent run in its own `threadId`, and when `autoResume` is active
   * transparently resumes in the same thread & workspace up to `maxResumes` before returning either
   * the real answer or a clear `"parou: <motivo>"` terminal error.
   */
  async function executeWithResume(input: {
    record: SubagentRunRecord | null;
    parent: SubagentParent;
    threadId: string;
    task: string;
    answerWanted: string;
    initialPrompt: string;
    autoResume: boolean;
    maxResumes: number;
    execution?: ToolExecution;
  }): Promise<SubagentResult> {
    let currentRecord = input.record;
    let prompt = input.initialPrompt;
    let accumulatedSteps = currentRecord?.steps ?? 0;
    let resumedCount = currentRecord?.resumeCount ?? 0;

    for (;;) {
      const attemptRunId = crypto.randomUUID();
      let agent: AbstractAgent | undefined;
      let latestStreamedText = "";
      const watchdog = new SubagentInactivityWatchdog({
        inactivityMs: subagentInactivityMs,
        ...(options.now ? { now: options.now } : {}),
      });
      const leaseAbortController = new AbortController();
      const activeRecord = currentRecord;
      const checkActiveLease = async (): Promise<boolean> => {
        if (!activeRecord || !options.store) return true;
        if (typeof options.store.ownsLease === "function") {
          return options.store.ownsLease(activeRecord.id);
        }
        return options.store.renewLease(activeRecord.id);
      };
      const guardedToolsForTurn = options.turn.toolsForTurn
        ? async (
            turnToolInput: Parameters<
              NonNullable<typeof options.turn.toolsForTurn>
            >[0],
          ) => {
            const baseTools = await options.turn.toolsForTurn!(turnToolInput);
            if (!activeRecord || !options.store) return baseTools;
            return guardSubagentToolsWithLease(baseTools, {
              subagentRunId: activeRecord.id,
              leaseOwner: options.store.leaseOwner,
              checkLease: checkActiveLease,
              onLeaseLost: (err) => {
                if (!leaseAbortController.signal.aborted) {
                  leaseAbortController.abort(err);
                }
              },
            });
          }
        : undefined;
      const runTurn = createTurnRunner({
        ...options.turn,
        ...(guardedToolsForTurn ? { toolsForTurn: guardedToolsForTurn } : {}),
        ...(subagentInactivityMs > 0
          ? { inactivityMs: subagentInactivityMs }
          : {}),
        buildAgentFor: async (buildInput) => {
          agent = await options.buildAgentFor(buildInput);
          return agent;
        },
      });
      const messages = () => agent?.messages ?? [];
      const signals: AbortSignal[] = [
        watchdog.signal,
        leaseAbortController.signal,
      ];
      if (input.execution?.signal) signals.push(input.execution.signal);
      const combinedSignal = AbortSignal.any(signals);
      /*
       * The runner's own inactivity timer is pushed forward by every event, including a bare
       * stream ping. So the subagent watchdog has to check its own clock: a run that only pings
       * makes the runner look alive for ever, and this poll is what stops it (#799).
       */
      const watchdogPollTimer =
        subagentInactivityMs > 0
          ? setInterval(
              () => watchdog.sweep(),
              Math.min(
                30_000,
                Math.max(25, Math.floor(subagentInactivityMs / 2)),
              ),
            )
          : null;
      watchdogPollTimer?.unref?.();
      const leaseRenewTimer =
        activeRecord && options.store
          ? setInterval(() => {
              if (!options.store) return;
              void options.store
                .renewLease(activeRecord.id)
                .then((renewed) => {
                  if (!renewed && !leaseAbortController.signal.aborted) {
                    leaseAbortController.abort(
                      new SubagentLeaseLostError(
                        activeRecord.id,
                        options.store!.leaseOwner,
                      ),
                    );
                  }
                })
                .catch(() => undefined);
            }, SUBAGENT_LEASE_RENEW_INTERVAL_MS)
          : null;
      leaseRenewTimer?.unref?.();

      const inheritedOrigin = inheritRunOrigin(
        currentRunOrigin(),
        input.parent.runOrigin
          ? {
              origin: input.parent.runOrigin,
              channel: input.parent.runOriginChannel,
            }
          : undefined,
      );
      try {
        const { replyText } = await withRunOrigin(inheritedOrigin, () =>
          guardedTurnRunner(runTurn)({
            ownerUserId: input.parent.actorId,
            telemetry: {
              trigger: "subagent",
              surface: input.parent.surface,
              parentRunId: input.parent.runId,
              inheritedRootTaskId: input.parent.rootTaskId,
            },
            routineId: SUBAGENT_TOOL,
            agentId: input.parent.botId,
            threadId: input.threadId,
            runId: attemptRunId,
            ...(input.parent.runId ? { budgetRunId: input.parent.runId } : {}),
            instruction: input.task,
            userMessage: {
              id: crypto.randomUUID(),
              role: "user",
              content: prompt,
            },
            initiator: input.parent.initiator,
            depth: (input.parent.depth ?? 0) + 1,
            ...(subagentInactivityMs > 0
              ? { inactivityMs: subagentInactivityMs }
              : {}),
            onText: (text) => {
              latestStreamedText = text;
              watchdog.record({ kind: "text", text });
              if (currentRecord && options.store) {
                void options.store
                  .recordProgress(currentRecord.id, {
                    steps: accumulatedSteps + stepsIn(messages()),
                    lastStep: toolsIn(messages()).at(-1) ?? null,
                    partialOutput: text,
                  })
                  .catch(() => undefined);
              }
            },
            onHeartbeat: (event) => {
              watchdog.record(
                classifyStreamEvent(event) ?? { kind: "heartbeat" },
              );
            },
            signal: combinedSignal,
          }),
        );
        watchdog.close();
        const totalSteps = accumulatedSteps + stepsIn(messages());
        if (currentRecord && options.store) {
          await options.store.markCompleted(currentRecord.id, {
            answer: replyText,
            steps: totalSteps,
          });
        }
        return {
          answer: replyText,
          threadId: input.threadId,
          steps: totalSteps,
          ...(currentRecord ? { subagentRunId: currentRecord.id } : {}),
          ...(resumedCount > 0 ? { resumedCount } : {}),
        };
      } catch (error) {
        if (
          error instanceof SubagentLeaseLostError ||
          leaseAbortController.signal.aborted
        ) {
          watchdog.close();
          return {
            error:
              "parou: esta retomada já está em andamento em outro processo",
            threadId: input.threadId,
            steps: accumulatedSteps + stepsIn(messages()),
            ...(currentRecord ? { subagentRunId: currentRecord.id } : {}),
            ...(resumedCount > 0 ? { resumedCount } : {}),
          };
        }
        if (input.execution?.signal?.aborted) {
          watchdog.close();
          if (currentRecord && options.store) {
            await options.store.markInterrupted(currentRecord.id, {
              reason: "restart",
              error: "Parent aborted.",
              steps: accumulatedSteps + stepsIn(messages()),
              lastStep: toolsIn(messages()).at(-1) ?? null,
              partialOutput:
                saidIn(messages()) ?? (latestStreamedText.trim() || null),
            });
          }
          throw error;
        }

        if (error instanceof HeadlessToolSuspension) {
          watchdog.enterApprovalWait();
          watchdog.close();
          await options.withdrawApprovals(input.parent.actorId, attemptRunId);
          const waited = error.waiting.continuation as
            | { toolName?: unknown; args?: unknown }
            | undefined;
          const said =
            saidIn(messages()) ?? (latestStreamedText.trim() || undefined);
          const totalSteps = accumulatedSteps + stepsIn(messages());
          if (currentRecord && options.store) {
            await options.store.markHandedBack(currentRecord.id, {
              steps: totalSteps,
              partialOutput: said ?? null,
              reason: error.message,
            });
          }
          return {
            handedBack: {
              tool:
                typeof waited?.toolName === "string"
                  ? waited.toolName
                  : "unknown",
              args: waited?.args ?? {},
              reason: error.message,
              ...(said ? { said } : {}),
            },
            next: "The subagent stopped before this action and nothing was done; the person has not been asked. If it still needs doing, call that tool yourself in this conversation with those arguments, so the person is asked here.",
            threadId: input.threadId,
            steps: totalSteps,
            ...(currentRecord ? { subagentRunId: currentRecord.id } : {}),
            ...(resumedCount > 0 ? { resumedCount } : {}),
          };
        }

        const rawMessage =
          error instanceof Error ? error.message : String(error);
        const isInactivityTimeout =
          watchdog.stalled !== null ||
          /without activity/i.test(rawMessage) ||
          /sem progresso/i.test(rawMessage);
        const attemptSteps = stepsIn(messages());
        const attemptTools = toolsIn(messages());
        const attemptSaid =
          saidIn(messages()) ?? (latestStreamedText.trim() || undefined);
        accumulatedSteps += attemptSteps;

        if (isInactivityTimeout) {
          const stall = watchdog.triggerStall(undefined, {
            steps: accumulatedSteps,
            tools: attemptTools,
            said: attemptSaid,
          });
          if (currentRecord && options.store) {
            await options.store.markInterrupted(currentRecord.id, {
              reason: "inactivity",
              error: stall.message,
              steps: stall.progress.steps,
              lastStep: attemptTools.at(-1) ?? null,
              partialOutput: stall.progress.said ?? null,
            });
          }
          if (options.auditStore) {
            await recordAuditEvent(options.auditStore, {
              eventType: "subagent.stalled",
              targetType: "agent",
              targetId: input.parent.botId,
              actorUserId: input.parent.actorId,
              initiator: input.parent.initiator,
              payload: {
                bot: input.parent.botId,
                threadId: input.threadId,
                parentThreadId: input.parent.threadId,
                runId: attemptRunId,
                silentForMs: stall.silentForMs,
                minutes: stall.minutes,
                steps: stall.progress.steps,
                tools: stall.progress.tools,
                ...(stall.progress.said ? { said: stall.progress.said } : {}),
              },
            }).catch(() => undefined);
          }
          return {
            error: stall.message,
            threadId: input.threadId,
            steps: stall.progress.steps,
            ...(currentRecord ? { subagentRunId: currentRecord.id } : {}),
            ...(resumedCount > 0 ? { resumedCount } : {}),
          };
        }

        watchdog.close();
        const reason: SubagentInterruptReason =
          classifySubagentFailure(rawMessage);
        const lastStep = attemptTools.at(-1) ?? currentRecord?.lastStep ?? null;
        const partialOutput =
          attemptSaid ?? currentRecord?.partialOutput ?? null;

        const retryable =
          reason === "crash" || reason === "rate_limit" || reason === "restart";
        if (retryable && input.autoResume && resumedCount < input.maxResumes) {
          if (currentRecord && options.store) {
            await options.store.markInterrupted(currentRecord.id, {
              reason,
              error: rawMessage,
              steps: accumulatedSteps,
              lastStep,
              partialOutput,
            });
            const claimed = await options.store.claimForResume(
              input.parent.actorId,
              input.parent.threadId,
              currentRecord.id,
            );
            if (!claimed) {
              const stopped = formatSubagentStoppedMessage(reason, rawMessage);
              return {
                error: stopped,
                threadId: input.threadId,
                steps: accumulatedSteps,
                subagentRunId: currentRecord.id,
                resumedCount,
              };
            }
            currentRecord = claimed;
            resumedCount = claimed.resumeCount;
          } else {
            resumedCount += 1;
          }

          if (reason === "rate_limit") {
            await sleep(rateLimitBackoffMs * resumedCount);
          }

          prompt = formatSubagentContinuePrompt({
            task: input.task,
            answerWanted: input.answerWanted,
            lastStep,
            partialOutput,
            workspaceDir: currentRecord?.workspaceDir ?? null,
            interruptReason: reason,
            resumeCount: resumedCount,
          });
          continue;
        }

        const terminalError =
          resumedCount >= input.maxResumes && retryable
            ? formatSubagentStoppedMessage(reason, rawMessage)
            : `parou: ${rawMessage}`;

        if (currentRecord && options.store) {
          if (retryable && resumedCount < input.maxResumes) {
            await options.store.markInterrupted(currentRecord.id, {
              reason,
              error: rawMessage,
              steps: accumulatedSteps,
              lastStep,
              partialOutput,
            });
          } else {
            await options.store.markFailed(currentRecord.id, {
              reason,
              error: terminalError,
              steps: accumulatedSteps,
              lastStep,
              partialOutput,
            });
          }
        }

        return {
          error: terminalError,
          threadId: input.threadId,
          steps: accumulatedSteps,
          ...(currentRecord ? { subagentRunId: currentRecord.id } : {}),
          ...(resumedCount > 0 ? { resumedCount } : {}),
        };
      } finally {
        if (leaseRenewTimer) clearInterval(leaseRenewTimer);
        if (watchdogPollTimer) clearInterval(watchdogPollTimer);
      }
    }
  }

  /**
   * Explicitly continue an interrupted subagent run in its same thread and workspace, enforcing
   * owner + parentThreadId isolation and refusing completed or exhausted runs (#796).
   */
  async function continueRun(input: {
    ownerUserId: string;
    parentThreadId: string;
    subagentRunId: string;
    initiator: AuditInitiator;
    instruction?: string;
    parentRunId?: string;
    rootTaskId?: string;
    surface?: ProductSurface;
    depth?: number;
    runOrigin?: RunOrigin;
    runOriginChannel?: string;
    execution?: ToolExecution;
  }): Promise<SubagentResult> {
    if (!options.store) {
      return {
        error: "parou: persistência de subagentes não está configurada.",
        threadId: "",
        steps: 0,
      };
    }
    const existing = await options.store.get(
      input.ownerUserId,
      input.parentThreadId,
      input.subagentRunId,
    );
    if (!existing) {
      return {
        error: "parou: subagente não encontrado nesta conversa.",
        threadId: "",
        steps: 0,
      };
    }
    if (existing.status === "completed") {
      return {
        answer: existing.finalAnswer ?? "",
        threadId: existing.threadId,
        steps: existing.steps,
        subagentRunId: existing.id,
        ...(existing.resumeCount > 0
          ? { resumedCount: existing.resumeCount }
          : {}),
      };
    }
    if (existing.status === "running") {
      return {
        error: "parou: esta retomada já está em andamento",
        threadId: existing.threadId,
        steps: existing.steps,
        subagentRunId: existing.id,
        ...(existing.resumeCount > 0
          ? { resumedCount: existing.resumeCount }
          : {}),
      };
    }
    if (existing.status !== "interrupted") {
      return {
        error:
          existing.error ??
          formatSubagentStoppedMessage(existing.interruptReason),
        threadId: existing.threadId,
        steps: existing.steps,
        subagentRunId: existing.id,
        ...(existing.resumeCount > 0
          ? { resumedCount: existing.resumeCount }
          : {}),
      };
    }
    const claimed = await options.store.claimForResume(
      input.ownerUserId,
      input.parentThreadId,
      existing.id,
    );
    if (!claimed) {
      const latest = await options.store
        .get(input.ownerUserId, input.parentThreadId, existing.id)
        .catch(() => null);
      const errorMsg =
        latest?.status === "running"
          ? "parou: esta retomada já está em andamento"
          : formatSubagentStoppedMessage(
              existing.interruptReason,
              "limite de retomadas atingido",
            );
      return {
        error: errorMsg,
        threadId: existing.threadId,
        steps: existing.steps,
        subagentRunId: existing.id,
        resumedCount: latest?.resumeCount ?? existing.resumeCount,
      };
    }

    return runClaimedSubagent(claimed, input);
  }

  function runClaimedSubagent(
    claimed: SubagentRunRecord,
    input: {
      initiator: AuditInitiator;
      instruction?: string;
      parentRunId?: string;
      rootTaskId?: string;
      surface?: ProductSurface;
      depth?: number;
      runOrigin?: RunOrigin;
      runOriginChannel?: string;
      execution?: ToolExecution;
    },
  ): Promise<SubagentResult> {
    const prompt = formatSubagentContinuePrompt({
      task: claimed.task,
      answerWanted: claimed.answerWanted,
      lastStep: claimed.lastStep,
      partialOutput: claimed.partialOutput,
      workspaceDir: claimed.workspaceDir,
      interruptReason: claimed.interruptReason,
      resumeCount: claimed.resumeCount,
      instruction: input.instruction,
    });

    const restoredOrigin = input.runOrigin ?? claimed.runOrigin ?? undefined;
    const restoredChannel =
      input.runOriginChannel ?? claimed.runOriginChannel ?? undefined;

    return executeWithResume({
      record: claimed,
      parent: {
        actorId: claimed.ownerUserId,
        botId: claimed.agentId,
        threadId: claimed.parentThreadId,
        runId: input.parentRunId ?? claimed.parentRunId ?? undefined,
        rootTaskId: input.rootTaskId,
        surface: input.surface,
        initiator: input.initiator,
        depth: input.depth,
        ...(restoredOrigin ? { runOrigin: restoredOrigin } : {}),
        ...(restoredChannel ? { runOriginChannel: restoredChannel } : {}),
      },
      threadId: claimed.threadId,
      task: claimed.task,
      answerWanted: claimed.answerWanted,
      initialPrompt: prompt,
      autoResume: claimed.autoResume,
      maxResumes: claimed.maxResumes,
      execution: input.execution,
    });
  }

  /**
   * Boot recovery (#796): marks runs left `running` with expired leases as `interrupted`
   * (`restart` on boot, `lease_expired` on periodic sweep) and automatically resumes those
   * with `autoResume === true` and remaining budget, counting `resumed` only after `claimForResume` wins.
   */
  async function recoverInterruptedOnBoot(recoveryOptions?: {
    reason?: "restart" | "lease_expired";
  }): Promise<{
    interrupted: number;
    resumed: number;
    skippedCount?: number;
    skipped?: boolean;
  }> {
    if (!options.store) return { interrupted: 0, resumed: 0 };
    // One process owns the pass: two servers booting together must not mark each other's freshly
    // claimed runs as interrupted, which would run the same subagent twice (#796).
    const outcome = await options.store.withBootRecoveryLock(async () => {
      const interrupted = await options.store!.markRunningInterruptedOnBoot(
        recoveryOptions?.reason
          ? { reason: recoveryOptions.reason }
          : undefined,
      );
      let resumed = 0;
      let skippedCount = 0;
      for (const run of interrupted) {
        if (!canAutoResume(run)) {
          skippedCount += 1;
          continue;
        }
        // Legacy subagent rows saved before `run_origin` existed: if the parent thread belongs to
        // an external conversation, refuse to auto-resume without persisted origin rather than
        // risking resuming it as an owner run (#806).
        if (
          run.runOrigin == null &&
          options.isExternalThread &&
          (await options.isExternalThread(run.ownerUserId, run.parentThreadId))
        ) {
          skippedCount += 1;
          continue;
        }
        const claimed = await options.store!.claimForResume(
          run.ownerUserId,
          run.parentThreadId,
          run.id,
        );
        if (!claimed) {
          skippedCount += 1;
          continue;
        }
        resumed += 1;
        await runClaimedSubagent(claimed, {
          initiator: DEPLOYMENT_INITIATOR,
        }).catch(() => undefined);
      }
      return {
        interrupted: interrupted.length,
        resumed,
        ...(skippedCount > 0 ? { skippedCount } : {}),
      };
    });
    return outcome ?? { interrupted: 0, resumed: 0, skipped: true };
  }

  /**
   * Periodic lease recovery sweeper (#796): runs `recoverInterruptedOnBoot({ reason: "lease_expired" })`
   * on an unref'd interval (default 60 s) so runs whose lease was still active during a restart are
   * picked up automatically once their TTL expires, without requiring a second restart.
   */
  function startLeaseRecoverySweeper(intervalMs = 60_000): () => void {
    let sweeping = false;
    const timer = setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      void recoverInterruptedOnBoot({ reason: "lease_expired" })
        .catch(() => undefined)
        .finally(() => {
          sweeping = false;
        });
    }, intervalMs);
    timer.unref?.();
    return () => {
      clearInterval(timer);
    };
  }

  return {
    continueRun,
    recoverInterruptedOnBoot,
    startLeaseRecoverySweeper,
    /** The tool for one run. Its count of subagents is that run's, which is one answer. */
    toolForRun(parent: SubagentParent): GrantedTool {
      const capturedOrigin = inheritRunOrigin(
        currentRunOrigin(),
        parent.runOrigin
          ? { origin: parent.runOrigin, channel: parent.runOriginChannel }
          : undefined,
      );
      const effectiveParent: SubagentParent =
        capturedOrigin.origin === "external"
          ? {
              ...parent,
              runOrigin: "external",
              ...(capturedOrigin.channel
                ? { runOriginChannel: capturedOrigin.channel }
                : {}),
            }
          : parent;
      let started = 0;
      return {
        name: SUBAGENT_TOOL,
        ref: `bot/${SUBAGENT_TOOL}`,
        audience: "customer",
        description:
          "Give one self-contained part of your work to a subagent: a fresh copy of you, with your tools, acting for the same person, that sees none of this conversation and returns only its answer. " +
          "Each one is slower than doing the work yourself and is more for the person to follow, so use it only when a request falls into several independent parts that each need a lot of reading of their own, such as one account, document or company each. " +
          "A single question, one search, or a lookup that takes a handful of tool calls, do yourself. " +
          "Give it everything it needs to know and say what answer you want back. Call it several times in one step to run independent parts at the same time. " +
          'To resume an interrupted subagent in its same thread and folder without redoing completed work, pass action="continue" with its subagentRunId. ' +
          "If the subagent reaches an action that needs the person's approval, it stops and hands that action back to you.",
        parameters,
        initiator: parent.initiator,
        concurrent: true,
        execute: async (args: unknown, execution?: ToolExecution) => {
          const parsed = parameters.safeParse(args);
          if (!parsed.success)
            return `${REFUSAL_MARKER} No subagent was started: say what the task is and what answer you want back, or pass action="continue" with subagentRunId.`;
          if (started >= perAnswer)
            return `${REFUSAL_MARKER} No subagent was started: one answer can start up to ${perAnswer} subagents, and this one has. Do this part yourself.`;
          started += 1;
          if (await options.asksEveryStep?.(parent.actorId, parent.threadId))
            return `${REFUSAL_MARKER} No subagent was started: in a task from a check-in, every step is checked with the person in this conversation. Do this part yourself.`;

          if (parsed.data.action === "continue") {
            if (!parsed.data.subagentRunId?.trim()) {
              return `${REFUSAL_MARKER} Pass subagentRunId when action is "continue".`;
            }
            const result = await continueRun({
              ownerUserId: parent.actorId,
              parentThreadId: parent.threadId,
              subagentRunId: parsed.data.subagentRunId.trim(),
              initiator: parent.initiator,
              instruction: parsed.data.instruction,
              parentRunId: parent.runId,
              rootTaskId: parent.rootTaskId,
              surface: parent.surface,
              depth: parent.depth,
              runOrigin: effectiveParent.runOrigin,
              runOriginChannel: effectiveParent.runOriginChannel,
              execution,
            });
            return JSON.stringify(result);
          }

          const task = parsed.data.task?.trim();
          const answerWanted = parsed.data.answer?.trim();
          if (!task || !answerWanted) {
            return `${REFUSAL_MARKER} No subagent was started: say what the task is and what answer you want back.`;
          }

          const toolCallId =
            execution?.toolCallId ??
            currentApprovalContext()?.toolCallId ??
            crypto.randomUUID();
          const threadId = await subagentThreadId(parent.threadId, toolCallId);
          const subagentRunId = crypto.randomUUID();
          const autoResume = parsed.data.autoResume ?? autoResumeDefault;
          const workspaceDir =
            options.workspaceDirFor?.(parent.botId, parent.actorId) ?? null;

          const record = options.store
            ? await options.store.create({
                id: subagentRunId,
                ownerUserId: parent.actorId,
                agentId: parent.botId,
                parentThreadId: parent.threadId,
                parentRunId: parent.runId ?? null,
                threadId,
                workspaceDir,
                task,
                answerWanted,
                autoResume,
                maxResumes,
                runOrigin: effectiveParent.runOrigin ?? "owner",
                runOriginChannel: effectiveParent.runOriginChannel ?? null,
              })
            : null;

          const result = await executeWithResume({
            record,
            parent: effectiveParent,
            threadId,
            task,
            answerWanted,
            initialPrompt: framed(task, answerWanted),
            autoResume,
            maxResumes,
            execution,
          });
          return JSON.stringify(result);
        },
      };
    },
  };
}
