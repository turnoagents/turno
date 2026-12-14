import { estimateSkillTokens } from "@openbot/shared/skill-usage";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import type { SkillActor, SkillRecord } from "./plugin-store/model";
import {
  defaultSkillDiscoveryTracker,
  type SkillDiscoveryTracker,
} from "./skill-bm25";
import { skillVersion } from "./skill-version";

/** Read the signed person's skills through the same visibility rule as the Skills screen. */
export function skillReadTools(options: {
  store: { listSkills(actor?: SkillActor): Promise<SkillRecord[]> };
  actorId: string;
  tracker?: SkillDiscoveryTracker;
  turnId?: string;
  onSkillRead?: (slug: string, hit: boolean) => void;
  /** Called only when a skill is successfully read and handed into context (#794). */
  onSkillLoaded?: (input: {
    slug: string;
    estimatedTokens: number;
    source: "tool";
  }) => void | Promise<void>;
}): GrantedTool[] {
  const visible = () =>
    options.store.listSkills({ id: options.actorId, isAdmin: false });
  const list: GrantedTool = {
    name: "skills_list",
    ref: "skills/skills_list",
    description:
      "List the skills visible to this person, with their slugs and descriptions. Use it when the skills index in the prompt does not show the one you need.",
    parameters: z.object({}).strict(),
    reads: true,
    async execute() {
      return JSON.stringify(
        (await visible()).map(({ slug, title, summary, ownerUserId }) => ({
          slug,
          title,
          summary,
          ownerUserId,
        })),
      );
    },
  };
  const readParameters = z.object({ slug: z.string().min(1).max(40) }).strict();
  const read: GrantedTool = {
    name: "skills_read",
    ref: "skills/skills_read",
    description:
      "Read a visible skill's instructions before following it or proposing a revision.",
    parameters: readParameters,
    reads: true,
    async execute(args) {
      const parsed = readParameters.safeParse(args);
      if (!parsed.success) return "Refused. Invalid skill slug.";
      /*
       * `isAdmin: false` ALREADY REFUSES ANOTHER PERSON'S SKILL HERE, and this filter keeps it true
       * if the list ever grows a row it may see and not read. A Bot must never be handed the text of
       * a skill its person cannot read.
       */
      const skill = (await visible()).find(
        (item) => item.slug === parsed.data.slug && item.readable,
      );
      if (!skill) return "Refused. Skill not found.";

      const tracker = options.tracker ?? defaultSkillDiscoveryTracker;
      const hit = tracker.recordOpened(skill.slug, options.turnId);
      options.onSkillRead?.(skill.slug, hit);

      const payload = JSON.stringify({
        slug: skill.slug,
        title: skill.title,
        summary: skill.summary,
        instructions: skill.instructions,
        ownerUserId: skill.ownerUserId,
        tools: skill.tools,
        version: skillVersion(skill),
      });
      await options.onSkillLoaded?.({
        slug: skill.slug,
        estimatedTokens: estimateSkillTokens(payload),
        source: "tool",
      });

      return payload;
    },
  };
  return [list, read];
}
