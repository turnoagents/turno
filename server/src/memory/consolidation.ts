/**
 * Periodic per-agent memory consolidation engine (#251).
 *
 * - Merges duplicate / near-duplicate non-essential memories while keeping provenance for undo.
 * - Resolves contradictory facts so the newest wins and the older row is marked `superseded`
 *   (never hard-deleted), disappearing immediately from active search.
 * - Enforces per-agent memory limits and per-round cost ceilings.
 * - Strictly protects `essential === true` ("guardar sempre") memories from merging, superseding,
 *   or limit trimming.
 * - Validates configuration up front before any state mutation (Mem0 #8273).
 */
import { findSimilarMemoryToMerge } from "./search";
import { MemoryRefusedError } from "./types";

export type ConsolidationOperationKind = "merge" | "contradiction" | "limit";
export type SupersededReason = "duplicate" | "contradiction" | "limit";

export interface MemoryConsolidationConfig {
  /** Maximum active non-essential memories kept per `(ownerUserId, agentId)` after consolidation. */
  maxPerAgent: number;
  /** Maximum cost units spent in a single consolidation round for one agent. */
  costCeilingPerRound: number;
  /** Quiet-hours window start (0..23, inclusive) when automatic consolidation may run. */
  quietHoursStart: number;
  /** Quiet-hours window end (0..23, exclusive) when automatic consolidation may run. */
  quietHoursEnd: number;
  /** Bypass quiet-hours check for explicit manual triggers or tests. */
  force?: boolean;
}

const DEFAULT_CONSOLIDATION_CONFIG: MemoryConsolidationConfig = {
  maxPerAgent: 250,
  costCeilingPerRound: 100,
  quietHoursStart: 2,
  quietHoursEnd: 5,
};

export interface ConsolidatableMemory {
  id: string;
  ownerUserId: string;
  agentId: string;
  content: string;
  provenance: string;
  essential: boolean;
  enabled?: boolean;
  deletedAt?: Date | null;
  supersededAt?: Date | null;
  supersededById?: string | null;
  supersededReason?: string | null;
  updatedAt: Date;
}

export interface ConsolidationOperation {
  kind: ConsolidationOperationKind;
  reason: SupersededReason;
  /** Surviving memory (or the trimmed memory itself for `kind === "limit"`). */
  targetMemoryId: string;
  /** Memory marked superseded (never hard-deleted). */
  sourceMemoryId: string;
  originalContent: string;
  originalProvenance: string;
  originalEssential: boolean;
  incomingContent: string;
  incomingProvenance: string;
  mergedContent: string;
  mergedProvenance: string;
  costUnits: number;
}

export interface ConsolidationPlan {
  scannedCount: number;
  mergedCount: number;
  supersededCount: number;
  trimmedCount: number;
  costUnits: number;
  costCeiling: number;
  budgetExhausted: boolean;
  operations: ConsolidationOperation[];
}

/**
 * Validates consolidation config strictly before any memory or database state is mutated
 * (Mem0 #8273). Throws `MemoryRefusedError` on any invalid parameter.
 */
export function validateConsolidationConfig(
  input: Partial<MemoryConsolidationConfig> = {},
): MemoryConsolidationConfig {
  const config: MemoryConsolidationConfig = {
    maxPerAgent: input.maxPerAgent ?? DEFAULT_CONSOLIDATION_CONFIG.maxPerAgent,
    costCeilingPerRound:
      input.costCeilingPerRound ??
      DEFAULT_CONSOLIDATION_CONFIG.costCeilingPerRound,
    quietHoursStart:
      input.quietHoursStart ?? DEFAULT_CONSOLIDATION_CONFIG.quietHoursStart,
    quietHoursEnd:
      input.quietHoursEnd ?? DEFAULT_CONSOLIDATION_CONFIG.quietHoursEnd,
    force: input.force ?? false,
  };

  if (
    !Number.isInteger(config.maxPerAgent) ||
    config.maxPerAgent < 1 ||
    config.maxPerAgent > 10_000
  ) {
    throw new MemoryRefusedError(
      "Consolidation maxPerAgent must be an integer between 1 and 10000.",
    );
  }
  if (
    !Number.isInteger(config.costCeilingPerRound) ||
    config.costCeilingPerRound < 1 ||
    config.costCeilingPerRound > 10_000
  ) {
    throw new MemoryRefusedError(
      "Consolidation costCeilingPerRound must be an integer between 1 and 10000.",
    );
  }
  if (
    !Number.isInteger(config.quietHoursStart) ||
    config.quietHoursStart < 0 ||
    config.quietHoursStart > 23
  ) {
    throw new MemoryRefusedError(
      "Consolidation quietHoursStart must be an integer between 0 and 23.",
    );
  }
  if (
    !Number.isInteger(config.quietHoursEnd) ||
    config.quietHoursEnd < 0 ||
    config.quietHoursEnd > 23
  ) {
    throw new MemoryRefusedError(
      "Consolidation quietHoursEnd must be an integer between 0 and 23.",
    );
  }
  if (config.quietHoursStart === config.quietHoursEnd) {
    throw new MemoryRefusedError(
      "Consolidation quietHoursStart and quietHoursEnd cannot be equal.",
    );
  }

  return config;
}

/**
 * Returns the hour (0..23) for `now` in the given IANA `timeZone`, falling back to server local
 * time when `timeZone` is absent or invalid.
 */
function hourInTimeZone(now: Date, timeZone?: string | null): number {
  const trimmed = timeZone?.trim();
  if (trimmed) {
    try {
      const formatted = new Intl.DateTimeFormat("en-US", {
        timeZone: trimmed,
        hour: "numeric",
        hourCycle: "h23",
      }).format(now);
      const parsed = Number.parseInt(formatted, 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 23) {
        return parsed;
      }
    } catch {
      // Invalid IANA timezone: fall back to server local hour.
    }
  }
  return now.getHours();
}

/**
 * Returns true when `now` falls inside the configured quiet-hours window (supports both
 * same-day windows like 02:00-05:00 and overnight windows like 22:00-06:00).
 * Uses `timeZone` (the owner's profile timezone) when available, falling back to server local time.
 */
export function isWithinQuietHours(
  now: Date,
  config: Pick<
    MemoryConsolidationConfig,
    "quietHoursStart" | "quietHoursEnd" | "force"
  >,
  timeZone?: string | null,
): boolean {
  if (config.force) return true;
  const hour = hourInTimeZone(now, timeZone);
  if (config.quietHoursStart < config.quietHoursEnd) {
    return hour >= config.quietHoursStart && hour < config.quietHoursEnd;
  }
  return hour >= config.quietHoursStart || hour < config.quietHoursEnd;
}

const stripDiacritics = (value: string): string =>
  value.normalize("NFD").replace(/\p{Diacritic}/gu, "");

const cleanFactText = (value: string): string =>
  stripDiacritics(value)
    .toLowerCase()
    .replace(/[.!?;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

interface ExtractedAssertion {
  subjectKey: string;
  value: string;
  negated: boolean;
}

/**
 * Closed list of single-value `key: value` attributes (pt-BR and en) that can be safely treated
 * as mutually exclusive during automatic consolidation. Multi-value keys such as "preferência"
 * are deliberately excluded to avoid false contradictions.
 */
const SINGLE_VALUE_KV_KEYS: Readonly<Record<string, string>> = {
  fuso: "timezone",
  "fuso horario": "timezone",
  timezone: "timezone",
  "time zone": "timezone",
  time_zone: "timezone",
  idioma: "language",
  language: "language",
  "e-mail": "email",
  email: "email",
  telefone: "phone",
  phone: "phone",
  moeda: "currency",
  currency: "currency",
  cargo: "role",
  role: "role",
};

const USER_SUBJECT_ALIASES = new Set([
  "the user",
  "user",
  "person",
  "the person",
  "o usuario",
  "usuario",
  "a pessoa",
  "pessoa",
]);

const normalizePolaritySubject = (rawSubject: string | undefined): string => {
  const cleaned = (rawSubject ?? "").trim();
  if (!cleaned) return "__implicit__";
  if (USER_SUBJECT_ALIASES.has(cleaned)) return "__user__";
  return cleaned;
};

const KV_PATTERN = /^([a-z0-9 _-]{2,32}):\s*(.+)$/i;

const NEGATED_POLARITY_PATTERN =
  /^(?:(.{1,48}?)\s+)?(?:does not|doesn't|do not|don't|never|nao|não)\s+(use|uses|prefer|prefers|like|likes|want|wants|usa|prefere|gosta de|quer)\s+(.+)$/i;

const POSITIVE_POLARITY_PATTERN =
  /^(?:(.{1,48}?)\s+)?(uses|use|prefers|prefer|likes|like|wants|want|usa|prefere|gosta de|quer)\s+(.+)$/i;

/** The same act in pt-BR or en: "usa X" and "não usa X" clash, "gosta de X" and "não usa X" do not. */
const POLARITY_VERB: Readonly<Record<string, string>> = {
  use: "use",
  uses: "use",
  usa: "use",
  prefer: "prefer",
  prefers: "prefer",
  prefere: "prefer",
  like: "like",
  likes: "like",
  "gosta de": "like",
  want: "want",
  wants: "want",
  quer: "want",
};
const polarityVerb = (raw: string | undefined): string =>
  POLARITY_VERB[(raw ?? "").toLowerCase()] ?? (raw ?? "").toLowerCase();

const extractAssertion = (content: string): ExtractedAssertion | null => {
  const cleaned = cleanFactText(content);
  if (!cleaned) return null;

  // 1. Closed single-value `key: value` attributes (pt-BR / en).
  const kvMatch = cleaned.match(KV_PATTERN);
  if (kvMatch) {
    const rawKey = kvMatch[1]?.trim();
    const rawValue = kvMatch[2]?.trim();
    if (!rawKey || !rawValue) return null;
    const canonicalKey = SINGLE_VALUE_KV_KEYS[rawKey];
    if (!canonicalKey) return null;
    return {
      subjectKey: `kv:${canonicalKey}`,
      value: rawValue,
      negated: false,
    };
  }

  // 2. Opposite polarity on the exact same subject AND exact same target.
  const negMatch = cleaned.match(NEGATED_POLARITY_PATTERN);
  if (negMatch) {
    const rawSubject = negMatch[1]?.trim();
    const verb = polarityVerb(negMatch[2]);
    const target = negMatch[3]?.trim();
    if (!target || target.length < 2) return null;
    if (rawSubject && rawSubject.split(" ").length > 6) return null;
    return {
      subjectKey: `polarity:${normalizePolaritySubject(rawSubject)}|${verb}|${target}`,
      value: "false",
      negated: true,
    };
  }

  const posMatch = cleaned.match(POSITIVE_POLARITY_PATTERN);
  if (posMatch) {
    const rawSubject = posMatch[1]?.trim();
    const verb = polarityVerb(posMatch[2]);
    const target = posMatch[3]?.trim();
    if (!target || target.length < 2) return null;
    if (rawSubject && rawSubject.split(" ").length > 6) return null;
    return {
      subjectKey: `polarity:${normalizePolaritySubject(rawSubject)}|${verb}|${target}`,
      value: "true",
      negated: false,
    };
  }

  return null;
};

/**
 * Returns true when two distinct memory texts are 100% certain contradictions:
 * - opposite polarity on the exact same subject and exact same target, OR
 * - different values for a key in the closed single-value `key: value` list.
 */
function areContradictoryMemories(a: string, b: string): boolean {
  const normA = cleanFactText(a);
  const normB = cleanFactText(b);
  if (!normA || !normB || normA === normB) return false;

  const assertionA = extractAssertion(a);
  const assertionB = extractAssertion(b);
  if (!assertionA || !assertionB) return false;

  if (assertionA.subjectKey !== assertionB.subjectKey) return false;
  if (assertionA.negated !== assertionB.negated) return true;
  return assertionA.value !== assertionB.value;
}

export interface UndoneMergePair {
  targetMemoryId: string;
  sourceMemoryId: string | null;
}

const pairKey = (a: string, b: string): string =>
  a < b ? `${a}\0${b}` : `${b}\0${a}`;

const NEGATION_WORD_PATTERN =
  /\b(?:nao|não|nunca|jamais|not|never|don't|doesn't|didn't|won't|can't|cannot|no)\b/i;

const hasNegationWord = (content: string): boolean =>
  NEGATION_WORD_PATTERN.test(cleanFactText(content));

const canMergeAsDuplicate = (a: string, b: string): boolean => {
  if (hasNegationWord(a) !== hasNegationWord(b)) return false;
  const assertionA = extractAssertion(a);
  const assertionB = extractAssertion(b);
  if (
    assertionA?.subjectKey.startsWith("polarity:") &&
    assertionB?.subjectKey.startsWith("polarity:") &&
    assertionA.subjectKey !== assertionB.subjectKey
  ) {
    return false;
  }
  return true;
};

/**
 * Plans a deterministic, idempotent consolidation pass for one `(ownerUserId, agentId)` pair.
 *
 * - Validates `config` before inspecting or returning any mutation (Mem0 #8273).
 * - Never merges, supersedes, or trims `essential === true` ("guardar sempre") memories.
 * - Skips any memory pair `(a, b)` that was previously undone by the user.
 * - Marks duplicates, contradictions, and over-limit memories as `superseded` (never deleted).
 * - Respects `costCeilingPerRound` and stops cleanly when the budget is reached.
 */
export function planAgentConsolidation<T extends ConsolidatableMemory>(
  allMemories: readonly T[],
  ownerUserId: string,
  agentId: string,
  rawConfig?: Partial<MemoryConsolidationConfig>,
  undonePairs: readonly UndoneMergePair[] = [],
): ConsolidationPlan {
  const config = validateConsolidationConfig(rawConfig);

  const blockedPairs = new Set<string>();
  const blockedLimitIds = new Set<string>();
  for (const pair of undonePairs) {
    if (pair.sourceMemoryId && pair.sourceMemoryId !== pair.targetMemoryId) {
      blockedPairs.add(pairKey(pair.targetMemoryId, pair.sourceMemoryId));
    } else if (pair.sourceMemoryId === pair.targetMemoryId) {
      blockedLimitIds.add(pair.targetMemoryId);
    }
  }
  const isUndonePair = (a: string, b: string): boolean =>
    blockedPairs.has(pairKey(a, b));

  const activeScoped = allMemories.filter(
    (m) =>
      m.ownerUserId === ownerUserId &&
      m.agentId === agentId &&
      m.enabled !== false &&
      (m.deletedAt === undefined || m.deletedAt === null) &&
      (m.supersededAt === undefined || m.supersededAt === null),
  );

  // Essential ("guardar sempre") memories are strictly untouched.
  const candidates = activeScoped
    .filter((m) => !m.essential)
    .sort((a, b) => {
      const diff = b.updatedAt.getTime() - a.updatedAt.getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

  const survivors: T[] = [];
  const operations: ConsolidationOperation[] = [];
  let costUnits = 0;
  let mergedCount = 0;
  let supersededCount = 0;
  let trimmedCount = 0;
  let budgetExhausted = false;

  // Pass 1 & 2: walk newest -> oldest so the newest memory always survives duplicates & contradictions.
  for (const current of candidates) {
    if (costUnits >= config.costCeilingPerRound) {
      budgetExhausted = true;
      survivors.push({ ...current });
      continue;
    }

    // Check contradiction FIRST so conflicting facts on the same subject supersede rather than merge.
    const contradicting = survivors.find(
      (newer) =>
        !isUndonePair(newer.id, current.id) &&
        areContradictoryMemories(newer.content, current.content),
    );
    if (contradicting) {
      operations.push({
        kind: "contradiction",
        reason: "contradiction",
        targetMemoryId: contradicting.id,
        sourceMemoryId: current.id,
        originalContent: contradicting.content,
        originalProvenance: contradicting.provenance,
        originalEssential: contradicting.essential,
        incomingContent: current.content,
        incomingProvenance: current.provenance,
        mergedContent: contradicting.content,
        mergedProvenance: contradicting.provenance,
        costUnits: 1,
      });
      supersededCount += 1;
      costUnits += 1;
      continue;
    }

    // Check duplicate / near-duplicate against already-kept newer survivors (skipping undone pairs).
    const eligibleForMerge = survivors
      .filter(
        (s) =>
          !isUndonePair(s.id, current.id) &&
          canMergeAsDuplicate(s.content, current.content),
      )
      .map((s) => ({ ...s, reviewState: "unreviewed" as const }));
    const dup = findSimilarMemoryToMerge(
      eligibleForMerge,
      current.content,
      current.provenance,
    );
    if (dup) {
      const idx = survivors.findIndex((s) => s.id === dup.target.id);
      const target = idx >= 0 ? survivors[idx] : undefined;
      if (target) {
        const mergedContent = dup.alreadyContained
          ? target.content
          : dup.mergedContent;
        const mergedProvenance = dup.mergedProvenance;
        operations.push({
          kind: "merge",
          reason: "duplicate",
          targetMemoryId: target.id,
          sourceMemoryId: current.id,
          originalContent: target.content,
          originalProvenance: target.provenance,
          originalEssential: target.essential,
          incomingContent: current.content,
          incomingProvenance: current.provenance,
          mergedContent,
          mergedProvenance,
          costUnits: 1,
        });
        survivors[idx] = {
          ...target,
          content: mergedContent,
          provenance: mergedProvenance,
        };
        mergedCount += 1;
        costUnits += 1;
        continue;
      }
    }

    survivors.push({ ...current });
  }

  // Pass 3: enforce per-agent limit on remaining non-essential survivors (oldest trimmed first).
  if (survivors.length > config.maxPerAgent) {
    const excess = survivors
      .slice(config.maxPerAgent)
      .filter((m) => !blockedLimitIds.has(m.id));
    for (const trimmed of excess) {
      if (costUnits >= config.costCeilingPerRound) {
        budgetExhausted = true;
        break;
      }
      operations.push({
        kind: "limit",
        reason: "limit",
        targetMemoryId: trimmed.id,
        sourceMemoryId: trimmed.id,
        originalContent: trimmed.content,
        originalProvenance: trimmed.provenance,
        originalEssential: trimmed.essential,
        incomingContent: trimmed.content,
        incomingProvenance: trimmed.provenance,
        mergedContent: trimmed.content,
        mergedProvenance: trimmed.provenance,
        costUnits: 1,
      });
      trimmedCount += 1;
      costUnits += 1;
    }
  }

  return {
    scannedCount: activeScoped.length,
    mergedCount,
    supersededCount,
    trimmedCount,
    costUnits,
    costCeiling: config.costCeilingPerRound,
    budgetExhausted,
    operations,
  };
}
