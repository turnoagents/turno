/**
 * A skill an agent revised, announced in the conversation it was talking in.
 *
 * `SKILL-AUTO`. The screen draws a line "Habilidade revisada · <nome> · hh:mm" with "Ver o que
 * mudou" and "Desfazer", and it reads that line from a part on the assistant message — the same
 * shape and the same path as a delivered file (`DeliveredFilePart`): a part written into the turn
 * while the run streams, and stored with it, so it survives a reload.
 *
 * WHY A PART AND NOT A TOAST. A revision is part of what happened in that conversation: it changed
 * what the Bot will do next time it is asked for that skill. A one-off notice would be gone by the
 * time the person reads the turn, and a reload would lose it entirely.
 *
 * THE PREVIOUS VERSION IS NOT HERE, and that is deliberate: the part says what changed, and the
 * previous text lives in the server (`skill_revisions`, readable through the undo route). Putting a
 * whole skill inside a message part would grow every conversation row with text the screen only
 * shows after a click.
 */
export type SkillRevisedPart = {
  type: "skill_revised";
  /** The `/` name of the skill, which is what identifies it across Bots and people. */
  slug: string;
  /** What the person sees the skill called; the part carries it so the line needs no fetch. */
  title: string;
  /** The version the revision produced, as `skillVersion` computes it. Undo names it. */
  version: string;
  /** The version it replaced, or null when this created the skill. Undo goes back to this one. */
  previousVersion: string | null;
  /** When it happened, ISO 8601. The screen formats the hh:mm. */
  at: string;
};

/** Whether a stored part is one of these, narrowed field by field: parts come off the wire. */
export function isSkillRevisedPart(part: unknown): part is SkillRevisedPart {
  if (typeof part !== "object" || part === null) return false;
  const candidate = part as Record<string, unknown>;
  return (
    candidate.type === "skill_revised" &&
    typeof candidate.slug === "string" &&
    candidate.slug.length > 0 &&
    typeof candidate.title === "string" &&
    typeof candidate.version === "string" &&
    candidate.version.length > 0 &&
    (candidate.previousVersion === null ||
      typeof candidate.previousVersion === "string") &&
    typeof candidate.at === "string" &&
    !Number.isNaN(Date.parse(candidate.at))
  );
}
