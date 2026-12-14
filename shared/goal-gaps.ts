/**
 * Shared contract and pure parsers for Goal gap checking and server-side auto-continuation locks (#704).
 *
 * Layered on top of #718 ("o que falta") and `server/src/channels/goal.ts`.
 * Criteria, sub-goals and pause/resume follow the design of Hermes `/goal` (MIT).
 */

export const DEFAULT_MAX_AUTO_CONTINUATIONS = 2;
export const DEFAULT_GOAL_TOKEN_BUDGET = 24_000;
export const DEFAULT_GOAL_COST_CAP_USD = 0.25;
export const MAX_GOAL_CASCADE_DEPTH = 1;

export type GoalGapBlock = {
  falta: string[];
  falhou: string[];
  assumiSemChecar: string[];
  /** Explicit flag indicating a pending item requires human input or approval. */
  dependsOnHuman?: boolean;
  /** The agent may suggest completion, never mark the goal done by itself. */
  suggestsCompletion?: boolean;
};

export type GoalCriterion = {
  id: string;
  text: string;
  met: boolean;
};

export type GoalSubGoal = {
  id: string;
  title: string;
  status: "open" | "paused" | "done";
};

export type GoalStopReason =
  | "max_continuations"
  | "budget_exceeded"
  | "no_progress"
  | "depends_on_human"
  | "cascade_blocked"
  | "paused"
  | "disabled"
  | "stopped_by_user"
  | "none_pending";

export type GoalContinuationRecord = {
  attempt: number;
  maxAttempts: number;
  reason: string;
  tokensUsed: number;
  costUsd: number;
  outcome: "continued" | GoalStopReason;
  at: string;
};

export type GoalGapEvent = {
  channelId: string;
  threadId: string;
  block: GoalGapBlock;
  continuationCount: number;
  maxContinuations: number;
  continued: boolean;
  stopReason: GoalStopReason | null;
  tokensSpent: number;
  tokenBudget: number;
  costSpentUsd: number;
  costCapUsd: number;
  paused: boolean;
  enabled: boolean;
  criteria?: GoalCriterion[];
  subGoals?: GoalSubGoal[];
};

const HUMAN_DEPENDENCY_PATTERNS = [
  /\b(?:aprova[cç][aã]o|aprovar|approval|approve)\b/i,
  /\b(?:senha|segredo|credencial|token|chave\s+de\s+api|password|secret)\b/i,
  /\b(?:decis[aã]o|decidir|escolh[ae]|confirmar|confirma[cç][aã]o|decision|confirm)\b/i,
  /\b(?:login|sign[- ]?in|fazer\s+login|conectar\s+conta|autenticar|2fa|c[oó]digo\s+de\s+verifica[cç][aã]o)\b/i,
  /\b(?:depende\s+d[aeo]\s+(?:pessoa|usu[aá]ri[oa]|voc[eê])|aguardando\s+(?:voc[eê]|resposta|usu[aá]ri[oa]))\b/i,
];

/**
 * Returns true if any pending item requires human action (approval, secret, decision, sign-in).
 */
export function hasHumanDependency(items: readonly string[]): boolean {
  return items.some((item) =>
    HUMAN_DEPENDENCY_PATTERNS.some((pattern) => pattern.test(item)),
  );
}

/**
 * Parse a structured gap block (`falta`, `falhou`, `assumiSemChecar`) from an assistant reply.
 * Supports either a fenced JSON block (`goal-gaps`) or labeled lines.
 */
export function parseGoalGapBlock(text: string): GoalGapBlock | null {
  if (!text?.trim()) return null;

  const jsonMatch = text.match(/```(?:json|goal-gaps)\s*([\s\S]*?)```/i);
  if (jsonMatch?.[1]) {
    try {
      const parsed = JSON.parse(jsonMatch[1]) as Record<string, unknown>;
      const toList = (v: unknown): string[] =>
        Array.isArray(v)
          ? v
              .filter((x): x is string => typeof x === "string")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      if (
        "falta" in parsed ||
        "falhou" in parsed ||
        "assumiSemChecar" in parsed
      ) {
        return {
          falta: toList(parsed.falta),
          falhou: toList(parsed.falhou),
          assumiSemChecar: toList(parsed.assumiSemChecar),
          ...(typeof parsed.dependsOnHuman === "boolean"
            ? { dependsOnHuman: parsed.dependsOnHuman }
            : {}),
          ...(typeof parsed.suggestsCompletion === "boolean"
            ? { suggestsCompletion: parsed.suggestsCompletion }
            : {}),
        };
      }
    } catch {
      // fall through to line parser
    }
  }

  const falta: string[] = [];
  const falhou: string[] = [];
  const assumiSemChecar: string[] = [];
  let matchedAny = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const mFalta = line.match(/^(?:[-*]\s*)?falta\s*:\s*(.+)$/i);
    if (mFalta?.[1]) {
      matchedAny = true;
      for (const item of mFalta[1]
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)) {
        if (!/^(?:nada|nenhum|nenhuma|none)$/i.test(item)) falta.push(item);
      }
      continue;
    }
    const mFalhou = line.match(/^(?:[-*]\s*)?falhou\s*:\s*(.+)$/i);
    if (mFalhou?.[1]) {
      matchedAny = true;
      for (const item of mFalhou[1]
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)) {
        if (!/^(?:nada|nenhum|nenhuma|none)$/i.test(item)) falhou.push(item);
      }
      continue;
    }
    const mAssumi = line.match(
      /^(?:[-*]\s*)?(?:assumi\s+sem\s+checar|assumiSemChecar)\s*:\s*(.+)$/i,
    );
    if (mAssumi?.[1]) {
      matchedAny = true;
      for (const item of mAssumi[1]
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)) {
        if (!/^(?:nada|nenhum|nenhuma|none)$/i.test(item))
          assumiSemChecar.push(item);
      }
    }
  }

  if (!matchedAny) return null;
  return { falta, falhou, assumiSemChecar };
}
