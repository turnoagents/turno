import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { scrubCommand } from "../telemetry/scrub";
import { isUnattended, runModeOf } from "./run-mode";

export const REPORT_PROBLEM_TOOL = "report_problem";
export const REPORT_PROBLEM_EVENT = "agent.problem_reported" as const;

export const REPORT_PROBLEM_RESPONSE =
  "Registrado. Ninguém responde durante esta execução; siga com o que der.";

export const REPORT_PROBLEM_DESCRIPTION =
  "Report a broken tool, missing permission, or unexpected failure during an unattended run so an administrator can review it later. Name clearly what broke. Never include secrets, tokens, passwords, keys, or file contents.";

const MAX_PROBLEM_TEXT_LENGTH = 1_000;

/**
 * The credential names a pt-BR-speaking agent writes instead of the English ones `scrubCommand`
 * knows. The value is removed, the label kept, so the row still says what failed (#799).
 */
const PT_BR_SECRET_ASSIGNMENT =
  /\b((?:senha|palavra[- ]passe|credencial|chave(?:\s+(?:de\s+)?(?:api|acesso))?)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi;

function scrubPortugueseCredentials(text: string): string {
  return text.replace(
    PT_BR_SECRET_ASSIGNMENT,
    (_match, lead: string) => `${lead}[REDACTED]`,
  );
}

/**
 * Offered ONLY in unattended runs (routine, responsibility/goal, check-in, automation, or subagent).
 * Never offered in an attended chat where a person is present.
 */
export function isUnattendedProblemReportRun(input: {
  initiator?: AuditInitiator | null;
  subagent?: boolean;
}): boolean {
  if (input.subagent === true) return true;
  return isUnattended(runModeOf(input.initiator));
}

/**
 * Masks secret-like substrings (API keys, tokens, JWTs, passwords, credentials in URLs, PEM blocks)
 * before a problem report is stored in the audit trail.
 */
/** Distinct problem rows one run may write; more are acknowledged but not stored. */
export const MAX_DISTINCT_REPORTS_PER_RUN = 5;

export function maskProblemText(
  raw: string,
  extraRedactor?: (text: string) => string,
): string {
  // Mask the whole text first, so a secret straddling the length limit is never half-kept.
  let cleaned = scrubPortugueseCredentials(scrubCommand(raw));
  if (extraRedactor) {
    cleaned = extraRedactor(cleaned);
  }
  return cleaned.trim().slice(0, MAX_PROBLEM_TEXT_LENGTH);
}

/** Canonical key used to group identical reports within the same run. */
export function normalizeProblemKey(maskedText: string): string {
  return maskedText.trim().replace(/\s+/g, " ").toLowerCase();
}

export type ProblemReportAuditRecord = {
  eventType: typeof REPORT_PROBLEM_EVENT;
  targetType: "agent";
  targetId: string;
  actorUserId: string;
  initiator: AuditInitiator;
  payload: {
    bot: string;
    agentId: string;
    runId: string;
    text: string;
    count: number;
  };
};

export type ProblemReportRecorder = {
  record: (event: ProblemReportAuditRecord) => Promise<void>;
  updateGroupedCount?: (
    match: {
      eventType: typeof REPORT_PROBLEM_EVENT;
      targetId: string;
      runId: string;
      problemKey: string;
    },
    count: number,
  ) => Promise<void>;
};

export type ProblemReportOutcome = {
  response: string;
  maskedText: string;
  runId: string;
  count: number;
  grouped: boolean;
};

/**
 * Creates the per-run handler for `report_problem`:
 * - Masks secret-like text before saving.
 * - Groups identical reports within the same run with an incrementing counter instead of
 *   inserting duplicate audit rows.
 * - Always returns the fixed pt-BR response telling the agent nobody will answer mid-run.
 */
export function createProblemReportHandler(deps: {
  recorder: ProblemReportRecorder;
  ownerUserId: string;
  agentId: string;
  initiator: AuditInitiator;
  defaultRunId?: string;
  redactText?: (text: string) => string;
}) {
  const fallbackRunId = deps.defaultRunId ?? crypto.randomUUID();
  const seenByRun = new Map<
    string,
    { count: number; text: string; runId: string; problemKey: string }
  >();

  return {
    async report(input: {
      problem: string;
      runId?: string;
    }): Promise<ProblemReportOutcome> {
      const effectiveRunId = input.runId?.trim() || fallbackRunId;
      const maskedText = maskProblemText(input.problem, deps.redactText);
      const problemKey = normalizeProblemKey(maskedText);
      const mapKey = `${effectiveRunId}::${problemKey}`;

      const existing = seenByRun.get(mapKey);
      if (existing) {
        existing.count += 1;
        await deps.recorder
          .updateGroupedCount?.(
            {
              eventType: REPORT_PROBLEM_EVENT,
              targetId: deps.agentId,
              runId: effectiveRunId,
              problemKey,
            },
            existing.count,
          )
          .catch(() => undefined);
        return {
          response: REPORT_PROBLEM_RESPONSE,
          maskedText: existing.text,
          runId: effectiveRunId,
          count: existing.count,
          grouped: true,
        };
      }

      const entry = {
        count: 1,
        text: maskedText,
        runId: effectiveRunId,
        problemKey,
      };
      // A looping run could reword the same failure forever: keep at most
      // MAX_DISTINCT_REPORTS_PER_RUN rows per run, then answer without writing.
      let distinctInRun = 0;
      for (const seen of seenByRun.values()) {
        if (seen.runId === effectiveRunId) distinctInRun += 1;
      }
      if (distinctInRun >= MAX_DISTINCT_REPORTS_PER_RUN) {
        return {
          response: REPORT_PROBLEM_RESPONSE,
          maskedText,
          runId: effectiveRunId,
          count: 0,
          grouped: true,
        };
      }
      seenByRun.set(mapKey, entry);

      await deps.recorder.record({
        eventType: REPORT_PROBLEM_EVENT,
        targetType: "agent",
        targetId: deps.agentId,
        actorUserId: deps.ownerUserId,
        initiator: deps.initiator,
        payload: {
          bot: deps.agentId,
          agentId: deps.agentId,
          runId: effectiveRunId,
          text: maskedText,
          count: 1,
        },
      });

      return {
        response: REPORT_PROBLEM_RESPONSE,
        maskedText,
        runId: effectiveRunId,
        count: 1,
        grouped: false,
      };
    },
    counts(): ReadonlyMap<string, number> {
      const out = new Map<string, number>();
      for (const [key, entry] of seenByRun) {
        out.set(key, entry.count);
      }
      return out;
    },
  };
}
