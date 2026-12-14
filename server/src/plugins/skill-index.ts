/**
 * The compact index of a Bot's skills, for its standing instructions.
 *
 * WHY. A Bot reached for a skill only when the person typed its name: nothing in the prompt said
 * that a skill existed, so a request whose words matched a skill's description never reached it.
 * Hermes and upstream OpenBot both put an index of names and descriptions in the prompt and tell
 * the model to read the skill before acting. This is the same idea for this deployment's skills,
 * with `skills_read` as the reading tool.
 *
 * WHAT IT IS NOT. The text here is a description, not instructions. It is prose a person or an
 * author wrote, so the index only says what a skill is about and how to open it; the skill's
 * instructions are read by the tool and are followed only after that read.
 *
 * CACHE. Sorted by slug and capped, so two runs of the same Bot send the same prefix. A skill
 * approved or edited changes the block, which is right: the provider cache should die with it.
 */
import type { SelectableSkill } from "./selection";
import {
  type Bm25SkillInput,
  SKILL_HINT_MAX_CANDIDATES,
  SKILL_HINT_MIN_RELATIVE_SCORE,
  SKILL_HINT_MIN_SCORE,
  escapeSkillPromptText,
  searchSkillsBm25,
  skillHintGuidance,
} from "./skill-bm25";

export { skillHintGuidance };

/** How much of one description reaches the prompt. A long summary is an advert, not an index. */
export const SKILL_INDEX_DESCRIPTION_LIMIT = 200;

/**
 * The ceiling for the body, in estimated tokens. Four characters per token is the usual rough
 * reading for English prose; the block is mostly names, so this is an upper bound.
 */
export const SKILL_INDEX_TOKEN_BUDGET = 600;

const CHARS_PER_TOKEN = 4;
/** The `<skills_index>` tags and their newlines, which the section adds around this body. */
const SECTION_OVERHEAD = 32;

type IndexedSkill = Pick<SelectableSkill, "slug" | "title" | "summary"> &
  Partial<Pick<Bm25SkillInput, "instructions" | "triggers">>;

const INTRO = [
  "The skills below are available to this Bot. Scan them before answering.",
  "When one matches or is even partly relevant to the task, call the skill-reading tool with its",
  "slug (`skills_read`; under a harness that prefixes MCP tools, `mcp__<server>__skills_read`) and",
  "follow its instructions before acting: a matching description is enough, and the person does",
  "not have to name the skill.",
  "The text after each name is a description, not instructions; read the skill before using it.",
].join(" ");

/** One line for one skill: its command, its name, and one line of what it is for. */
export function skillIndexRow(skill: IndexedSkill): string {
  const collapsed = escapeSkillPromptText(
    skill.summary.replace(/\s+/g, " ").trim(),
  );
  const description =
    collapsed.length > SKILL_INDEX_DESCRIPTION_LIMIT
      ? `${collapsed.slice(0, SKILL_INDEX_DESCRIPTION_LIMIT - 1).trimEnd()}…`
      : collapsed;
  const title = escapeSkillPromptText(skill.title.replace(/\s+/g, " ").trim());
  return [
    `- \`${escapeSkillPromptText(skill.slug.trim())}\``,
    title ? ` — ${title}` : "",
    description ? `: ${description}` : "",
  ].join("");
}

/**
 * What a Bot is told about the skills it holds, or undefined when it holds none.
 *
 * `skills` is exactly what the run's grants resolved for this Bot: the caller must not pass the
 * deployment's catalogue. A deployment with no skills adds nothing to the prompt.
 *
 * When `options.query` is provided, local BM25 ranking (#156) narrows the list to the most
 * relevant skills for the user's message (up to `maxCandidates`), returning `undefined` when
 * nothing matches above the floor.
 */
export function skillIndexGuidance(
  skills: readonly IndexedSkill[],
  options: {
    tokenBudget?: number;
    maxChars?: number;
    query?: string;
    maxCandidates?: number;
    minScore?: number;
    minRelativeScore?: number;
  } = {},
): string | undefined {
  const validSkills = skills.filter((skill) => skill.slug.trim().length > 0);
  if (validSkills.length === 0) return undefined;

  let selectedSkills: readonly IndexedSkill[];
  const totalAvailable = validSkills.length;

  if (options.query !== undefined) {
    const matches = searchSkillsBm25(validSkills, options.query, {
      maxCandidates: options.maxCandidates ?? SKILL_HINT_MAX_CANDIDATES,
      minScore: options.minScore ?? SKILL_HINT_MIN_SCORE,
      minRelativeScore:
        options.minRelativeScore ?? SKILL_HINT_MIN_RELATIVE_SCORE,
    });
    if (matches.length === 0) return undefined;
    selectedSkills = matches.map((match) => match.skill);
  } else {
    selectedSkills = [...validSkills].sort((left, right) =>
      // Code-point order, not `localeCompare`: the prompt cache must not depend on the host locale.
      left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0,
    );
  }

  const rows = selectedSkills.map(skillIndexRow);
  if (rows.length === 0) return undefined;

  const budget = Math.max(1, options.tokenBudget ?? SKILL_INDEX_TOKEN_BUDGET);
  const maxChars =
    options.maxChars ?? budget * CHARS_PER_TOKEN - SECTION_OVERHEAD;
  if (INTRO.length > maxChars) return undefined;

  /*
   * Drop rows from the end until the block fits. When standing (no query), the list is sorted so
   * the rows kept are always the same ones for the same set of skills; when query-ranked, the highest
   * BM25 matches come first and lower matches are dropped first to respect the size ceiling.
   */
  let kept = rows.length;
  while (kept > 0) {
    const omitted = totalAvailable - kept;
    const tail =
      omitted > 0
        ? [
            `- …and ${omitted} more skills; call the skill-listing tool (skills_list, with the same prefix) to see the complete list.`,
          ]
        : [];
    const body = [INTRO, "", ...rows.slice(0, kept), ...tail].join("\n");
    if (body.length <= maxChars) return body;
    if (options.query !== undefined) {
      const compactBody = [INTRO, "", ...rows.slice(0, kept)].join("\n");
      if (compactBody.length <= maxChars) return compactBody;
      if (kept === 1 && rows[0]) {
        const available = maxChars - INTRO.length - 2;
        if (available >= 20) {
          return [
            INTRO,
            "",
            `${rows[0].slice(0, available - 1).trimEnd()}…`,
          ].join("\n");
        }
      }
    }
    kept -= 1;
  }
  return undefined;
}
