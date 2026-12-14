import { connectorMarkId } from "@/lib/connectors/marks";
import type { PluginSkill } from "@/lib/plugins/queries";

/** The two tabs of the Skills page. "Mine" is what the person has; "Discover" is what they could add. */
export type SkillTab = "mine" | "discover";

/** Where a skill comes from, which is how the list groups it. */
export type SkillGroup = "created" | "company" | "catalogue" | "elsewhere";

export const SKILL_GROUP_ORDER: readonly SkillGroup[] = [
  "created",
  "company",
  "elsewhere",
  "catalogue",
];

export type SkillSort = "name" | "recent";

/** A skill with the optional date the server may send (`updatedAt`); the list shows it when it is there. */
export type ListedSkill = PluginSkill & { updatedAt?: string | null };

/**
 * Which group a skill belongs to.
 *
 * `elsewhere` is another person's private skill, which only an administrator is sent at all (see
 * `SkillRecord.readable`). It gets its own group rather than falling into the catalogue: it is not
 * something the deployment ships, and it would otherwise appear under "From Turno and partners"
 * under a name nobody there wrote.
 */
export function skillGroup(
  skill: PluginSkill,
  meId: string | undefined,
): SkillGroup {
  if (meId !== undefined && skill.ownerUserId === meId) return "created";
  if (skill.readable === false) return "elsewhere";
  if (skill.ownerUserId === null && skill.origin !== "catalogue")
    return "company";
  return "catalogue";
}

/** The label a skill shows for its category, or none. */
export function skillTag(skill: PluginSkill): string | null {
  return skill.category?.trim() || null;
}

/** Up to two tags and how many more there are. A skill has one category today; the shape is the list's. */
export function skillTags(skill: PluginSkill): {
  shown: string[];
  more: number;
} {
  const tag = skillTag(skill);
  const all = tag ? [tag] : [];
  return { shown: all.slice(0, 2), more: Math.max(0, all.length - 2) };
}

export type SkillQuery = {
  tab: SkillTab;
  meId: string | undefined;
  /** Whether one of the person's Bots carries it. */
  installed: (skill: PluginSkill) => boolean;
  search?: string;
  /** Only this category. */
  tag?: string | null;
  /** Only this origin; "all" or absent keeps every one. */
  origin?: SkillGroup | "all";
  sort?: SkillSort;
};

function compare(a: ListedSkill, b: ListedSkill, sort: SkillSort): number {
  if (sort === "recent") {
    const left = a.updatedAt
      ? Date.parse(a.updatedAt)
      : Number.NEGATIVE_INFINITY;
    const right = b.updatedAt
      ? Date.parse(b.updatedAt)
      : Number.NEGATIVE_INFINITY;
    if (left !== right) return right - left;
  }
  return a.title.localeCompare(b.title, "pt-BR");
}

/**
 * The skills of a tab, narrowed by search, category and origin, ordered, and split into the groups
 * the page draws. Mine holds what the person wrote, the company's, and the catalogue's they carry;
 * Discover holds the catalogue's they do not carry yet. A group with nothing in it is left out.
 */
export function arrangeSkills(
  skills: ListedSkill[],
  query: SkillQuery,
): { group: SkillGroup; skills: ListedSkill[] }[] {
  const text = query.search?.trim().toLocaleLowerCase() ?? "";
  const sort = query.sort ?? "name";
  const chosen = skills.filter((skill) => {
    const group = skillGroup(skill, query.meId);
    /*
     * ANOTHER PERSON'S PRIVATE SKILL BELONGS TO "MINE" AND NEVER TO "DISCOVER". It is not something
     * the deployment ships and nobody could add it; it is listed because an administrator governs
     * which Bots carry it. Discover is the catalogue, so `elsewhere` is kept out of it by falling to
     * the same branch as the person's own and the company's.
     */
    if (query.tab === "mine") {
      if (group === "catalogue" && !query.installed(skill)) return false;
    } else if (group !== "catalogue" || query.installed(skill)) return false;
    if (query.origin && query.origin !== "all" && group !== query.origin)
      return false;
    if (query.tag && skillTag(skill) !== query.tag) return false;
    if (
      text &&
      !`${skill.title} ${skill.summary} ${skill.slug}`
        .toLocaleLowerCase()
        .includes(text)
    )
      return false;
    return true;
  });
  return SKILL_GROUP_ORDER.map((group) => ({
    group,
    skills: chosen
      .filter((skill) => skillGroup(skill, query.meId) === group)
      .sort((a, b) => compare(a, b, sort)),
  })).filter((entry) => entry.skills.length > 0);
}

/** The categories in use, for the filter, in name order. */
export function skillTagsIn(skills: PluginSkill[]): string[] {
  return [
    ...new Set(skills.map(skillTag).filter((tag): tag is string => !!tag)),
  ].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

/** Marks whose id is also an everyday word: a skill's first word alone never names these. */
const AMBIGUOUS_WORDS = new Set([
  "aleph",
  "bird",
  "bling",
  "buffer",
  "clarify",
  "close",
  "craft",
  "dart",
]);

/**
 * The official mark of the service a skill belongs to, or null when it has no provider.
 *
 * The same resolution as Connections (`connectorMarkId`): first the servers the skill's tools name,
 * then the vendor its slug or title opens with ("notion-meeting-notes", "Notion: resumo"). The
 * generic icon is only for skills with no provider.
 */
export function skillMarkId(skill: PluginSkill): string | null {
  for (const ref of skill.tools) {
    if (ref.startsWith("@")) continue;
    const id = connectorMarkId(ref.split("/")[0]);
    if (id) return id;
  }
  const words = [
    skill.slug.split(/[^a-z0-9]+/i)[0],
    skill.title.split(/[^\p{L}\p{N}]+/u).find(Boolean),
  ];
  for (const word of words) {
    const lower = word?.toLowerCase();
    if (!lower || AMBIGUOUS_WORDS.has(lower)) continue;
    const id = connectorMarkId(lower);
    if (id) return id;
  }
  return null;
}
