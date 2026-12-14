/**
 * A subagent: a fresh run of the same Bot, as the same person, given one piece of a larger answer.
 *
 * ONE DECLARATION, READ FROM BOTH SIDES. The server runs `run_subagent` and answers the Bot that
 * called it with the result below; the browser draws the call's card from that same result, and
 * finds the subagent's own thread by the same derivation while it is still working, before any
 * result exists.
 */

/** What the model is offered. One name, so a transcript can find every subagent by searching for it. */
export const SUBAGENT_TOOL = "run_subagent";

/** How many subagents one answer may start. The next one is refused with a sentence. */
export const SUBAGENTS_PER_ANSWER = 5;

/** Default cap on automatic resumes per subagent run (#796). */
export const SUBAGENT_MAX_AUTO_RESUMES = 2;

export type SubagentRunStatus =
  | "running"
  | "interrupted"
  | "completed"
  | "failed"
  | "handed_back";

export type SubagentInterruptReason =
  | "restart"
  | "lease_expired"
  | "crash"
  | "rate_limit"
  | "inactivity"
  | "error";

export type SubagentRunSummary = {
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
  partialOutput: string | null;
  finalAnswer: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

/** What a subagent hands back to the Bot that started it, and what its card is drawn from. */
export type SubagentResult =
  /** It finished: its answer, and where its steps are. */
  | {
      answer: string;
      threadId: string;
      steps: number;
      subagentRunId?: string;
      resumedCount?: number;
    }
  /**
   * It stopped before an action that needs the person's yes. Nothing was done and nobody was asked;
   * `next` tells the Bot to do it itself, in the conversation, where the person is asked as usual.
   */
  | {
      handedBack: {
        /** The tool it called, by the name the model is offered. */
        tool: string;
        args: unknown;
        /** Why it stopped, as the approval gate said it. */
        reason: string;
        /** What it had said before stopping, if anything: the why, in its own words. */
        said?: string;
      };
      next: string;
      threadId: string;
      steps: number;
      subagentRunId?: string;
      resumedCount?: number;
    }
  /** It ran and did not finish. */
  | {
      error: string;
      threadId: string;
      steps: number;
      subagentRunId?: string;
      resumedCount?: number;
    };

/** Classify an error message into a durable subagent interrupt reason (#796). */
export function classifySubagentFailure(
  errorMessage: string,
): SubagentInterruptReason {
  if (
    /429|rate[ _-]?limit|too many requests|quota|throttl/i.test(errorMessage)
  ) {
    return "rate_limit";
  }
  if (/without activity|sem progresso|stalled|inactivity/i.test(errorMessage)) {
    return "inactivity";
  }
  if (
    /restart|shutdown|sigterm|sigkill|econnreset|socket hang up|crash|process exited|terminated/i.test(
      errorMessage,
    )
  ) {
    return "crash";
  }
  return "error";
}

/** Whether a persisted subagent run is eligible for automatic resume (#796). */
export function canAutoResume(run: {
  status: SubagentRunStatus;
  autoResume: boolean;
  resumeCount: number;
  maxResumes: number;
}): boolean {
  return (
    run.status === "interrupted" &&
    run.autoResume &&
    run.resumeCount < run.maxResumes
  );
}

/** Build the continuation user message for a resumed subagent in the same thread & folder (#796). */
export function formatSubagentContinuePrompt(run: {
  task: string;
  answerWanted: string;
  lastStep: string | null;
  partialOutput: string | null;
  workspaceDir: string | null;
  interruptReason: SubagentInterruptReason | null;
  resumeCount: number;
  instruction?: string;
}): string {
  const parts = [
    `Continue your previous subagent work in this same thread${run.workspaceDir ? ` and workspace (${run.workspaceDir})` : ""}.`,
    `This is resume #${run.resumeCount} after an interruption (${run.interruptReason ?? "interrupted"}). Do NOT repeat steps already completed in this thread; pick up from where you stopped and finish the task.`,
    `Original task: ${run.task}`,
    `Answer wanted: ${run.answerWanted}`,
  ];
  if (run.lastStep) parts.push(`Last recorded step: ${run.lastStep}`);
  if (run.partialOutput?.trim()) {
    parts.push(
      `Partial progress before interruption:\n${run.partialOutput.trim().slice(0, 1200)}`,
    );
  }
  if (run.instruction?.trim()) {
    parts.push(`Additional guidance from parent: ${run.instruction.trim()}`);
  }
  return parts.join("\n\n");
}

const REASON_LABEL_PT: Record<SubagentInterruptReason, string> = {
  restart: "reinício do servidor",
  lease_expired: "tempo limite da execução expirado",
  crash: "falha inesperada do processo",
  rate_limit: "limite de uso do provedor",
  inactivity: "sem progresso",
  error: "erro na execução",
};

/** Clear terminal stop message returned to the parent after exhausting resumes (#796). */
export function formatSubagentStoppedMessage(
  reason: SubagentInterruptReason | null,
  detail?: string | null,
): string {
  const label = reason ? REASON_LABEL_PT[reason] : "motivo desconhecido";
  const suffix = detail?.trim() ? ` (${detail.trim().slice(0, 200)})` : "";
  return `parou: ${label}${suffix}`;
}

/** The result, read back from the text a tool call carries, or null when it is not one. */
export function readSubagentResult(text: string): SubagentResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
    // The runtime may carry a tool's string answer encoded once more.
    if (typeof parsed === "string") parsed = JSON.parse(parsed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const result = parsed as Record<string, unknown>;
  if (typeof result.threadId !== "string" || typeof result.steps !== "number")
    return null;
  if (typeof result.answer === "string") return result as SubagentResult;
  if (typeof result.error === "string") return result as SubagentResult;
  const handedBack = result.handedBack as Record<string, unknown> | undefined;
  if (
    handedBack &&
    typeof handedBack === "object" &&
    typeof handedBack.tool === "string" &&
    typeof handedBack.reason === "string" &&
    typeof result.next === "string"
  )
    return result as SubagentResult;
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The thread a subagent runs in: its own, derived from the conversation and the call that started it.
 *
 * DERIVED RATHER THAN MINTED, so the browser can find it while the subagent is still working. A call
 * on screen knows its conversation and its own id and nothing else until its result arrives, and
 * the result is what arrives last. Both sides compute it the same way from those two values.
 *
 * A UUID because every thread id this deployment mints is one, and version 8 for the reason
 * `channels/thread-identity.ts` gives: these bits are not random. The first six bytes are the
 * parent's when the parent is a UUID, so a subagent's thread carries the same deployment fingerprint
 * as the conversation it belongs to.
 *
 * Nothing here is a secret. A thread is read as its owner only, so knowing the id reaches nothing.
 */
export async function subagentThreadId(
  parentThreadId: string,
  toolCallId: string,
): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        `${SUBAGENT_TOOL}\n${parentThreadId}\n${toolCallId}`,
      ),
    ),
  );
  const bytes = digest.slice(0, 16);
  if (UUID.test(parentThreadId)) {
    const hex = parentThreadId.replaceAll("-", "");
    for (let index = 0; index < 6; index += 1)
      bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}
