/**
 * Shared contract and pure detection rules for per-skill load and token accounting (#794).
 *
 * Counts skill loads from:
 * - the `skills_read` tool (`source: "tool"`),
 * - automatic prompt injection (`source: "auto"`), and
 * - shell read commands targeting `skills/<slug>/SKILL.md` (`source: "shell"`),
 *   excluding writes (`>`, `>>`, `tee`, `sed -i`, etc.) and failed commands.
 *
 * Never stores the read skill content — only counts, estimated tokens, and timestamps.
 */

export const SKILL_USAGE_DAYS = [7, 30] as const;
export type SkillUsageDays = (typeof SKILL_USAGE_DAYS)[number];

export type SkillLoadSource = "tool" | "shell" | "auto";

export type SkillUsageRow = {
  slug: string;
  loads: number;
  estimatedTokens: number;
  lastUsedAt: string;
  agentIds: string[];
  estimated: true;
};

export type SkillUsageResponse = {
  days: SkillUsageDays;
  agentId: string | null;
  skills: SkillUsageRow[];
  totalLoads: number;
  totalEstimatedTokens: number;
  estimated: true;
};

export function parseSkillUsageDays(
  raw: string | null | undefined,
): SkillUsageDays | null {
  if (raw == null || raw.trim() === "") return 7;
  if (raw.trim() === "7") return 7;
  if (raw.trim() === "30") return 30;
  return null;
}

/** Rough token estimate (~4 chars/token) for injected or read skill text. */
export function estimateSkillTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

const READ_CMD_RE =
  /^\s*(?:sudo\s+)?(?:cat|head|tail|less|more|bat|nl|sed\s+-n|awk|grep|rg)\b/;
const WRITE_REDIR_RE = /(?:^|[^0-9])(?:>>?|\|\s*tee\b)/;
const WRITE_CMD_RE =
  /\b(?:sed\s+(?:-[a-zA-Z]*i|--in-place)|perl\s+-[a-zA-Z]*i|rm|mv|cp|touch|truncate|chmod|chown|install)\b/;
const SKILL_MD_PATH_RE =
  /(?:^|[\s"'=:/])skills\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})\/SKILL\.md(?=$|[\s"';|&)])/g;

/**
 * Detects successful read-only shell commands that read `skills/<slug>/SKILL.md` (#794).
 *
 * - Failed commands (`succeeded === false` or non-zero `exitCode`) return `[]`.
 * - Write commands (`>`, `>>`, `tee`, `sed -i`, `mv`, `rm`, `cp`, `touch`, etc.) targeting
 *   `SKILL.md` return `[]`.
 * - Deduplicates slugs within a single shell command.
 */
export function detectShellSkillReads(input: {
  command: string;
  exitCode?: number | null;
  succeeded?: boolean;
  output?: string;
}): Array<{ slug: string; estimatedTokens: number }> {
  if (input.succeeded === false) return [];
  if (
    input.exitCode !== undefined &&
    input.exitCode !== null &&
    input.exitCode !== 0
  ) {
    return [];
  }

  const command = input.command.trim();
  if (!command) return [];

  // Split chained commands on &&, ||, ; and evaluate each segment independently.
  const segments = command.split(/\s*(?:&&|\|\||;)\s*/);
  const slugs = new Set<string>();

  for (const segment of segments) {
    if (!segment.includes("SKILL.md")) continue;
    if (WRITE_REDIR_RE.test(segment)) continue;
    if (WRITE_CMD_RE.test(segment)) continue;
    if (!READ_CMD_RE.test(segment)) continue;

    SKILL_MD_PATH_RE.lastIndex = 0;
    let match: RegExpExecArray | null = SKILL_MD_PATH_RE.exec(segment);
    while (match !== null) {
      const slug = match[1]?.trim();
      if (slug) slugs.add(slug);
      match = SKILL_MD_PATH_RE.exec(segment);
    }
  }

  if (slugs.size === 0) return [];
  const totalTokens = input.output ? estimateSkillTokens(input.output) : 0;
  const perSkillTokens =
    slugs.size > 0 ? Math.ceil(totalTokens / slugs.size) : 0;

  return [...slugs].map((slug) => ({
    slug,
    estimatedTokens: perSkillTokens,
  }));
}
