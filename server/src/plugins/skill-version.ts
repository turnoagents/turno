import { createHash } from "node:crypto";
import type { SkillRecord } from "./plugin-store/model";

/** A revision must name the version the Bot read, and that version must still be current. */
export function skillVersion(
  skill: Pick<
    SkillRecord,
    "slug" | "ownerUserId" | "title" | "summary" | "instructions"
  >,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        skill.slug,
        skill.ownerUserId,
        skill.title,
        skill.summary,
        skill.instructions,
      ]),
    )
    .digest("hex");
}
