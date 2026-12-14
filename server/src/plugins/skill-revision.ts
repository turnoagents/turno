import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { skillRevisions } from "../db/schema";
import type { SkillRecord } from "./plugin-store/model";
import { PluginRefusedError } from "./plugin-store/model";
import { skillVersion } from "./skill-version";

/**
 * Revising a skill in place, and undoing it (`SKILL-AUTO`).
 *
 * The store writes what a skill is now; this keeps the one thing an undo needs — the text the
 * revision replaced — and puts it back. A revision is two writes that have to agree (the skill row
 * and the row that remembers what was there before), so they live together here and a caller cannot
 * do one without the other.
 *
 * AN UNDO IS THE PERSON'S, AND ONLY ON THE CURRENT VERSION. It is refused when the skill is not
 * theirs, and when a later revision moved the skill on: undoing an old line would silently drop the
 * work of the newer one. A revision that CREATED the skill has nothing to go back to — undoing it
 * would mean deleting the skill, which is a different gesture with its own confirmation.
 */

/** What a revision produced, as the chat line names it. */
export type RevisionRecord = {
  slug: string;
  /** The version this revision produced, which is what undo names. */
  version: string;
  /** The version it replaced, or null when it created the skill. */
  previousVersion: string | null;
  createdAt: Date;
};

/**
 * The fields a version is computed from, which is all this module reads off a skill.
 *
 * Taken as fields rather than a whole `SkillRecord`, so the prospective text can be named before it
 * is written and a raw row read back can be checked with the same function.
 */
export type VersionFields = Pick<
  SkillRecord,
  "slug" | "ownerUserId" | "title" | "summary" | "instructions"
>;

/** For the skill as it is now. Thin, so a reader sees it is not a second version format. */
export function revisionVersion(skill: VersionFields): string {
  return skillVersion(skill);
}

/**
 * Remember the text a revision is about to replace.
 *
 * CALLED BEFORE THE SKILL IS WRITTEN, so a crash between the two leaves a revision whose undo is a
 * harmless no-op — `stillCurrent` refuses it because that version never became the skill's — rather
 * than a written skill whose previous text nobody kept. Losing the undo is recoverable; losing the
 * person's text is not.
 */
export async function recordRevision(input: {
  database: Database;
  /** The skill as it stood before the write, or null when this creates it. */
  previous: VersionFields | null;
  /** The text the write is about to make current. */
  next: VersionFields;
  /** Who made the revision: the person, or the Bot acting for them. */
  revisedBy: string;
  /** The conversation it was made in, recorded so an undo can say where it came from. */
  threadId: string | null;
}): Promise<RevisionRecord> {
  const version = revisionVersion(input.next);
  const previousVersion = input.previous
    ? revisionVersion(input.previous)
    : null;
  const createdAt = new Date();
  /*
   * A revision belongs to a person: the row is what "only they may undo it" is read from, and a
   * deployment skill has nobody to be. The tool refuses those before it gets here; this says so
   * rather than letting a NOT NULL column turn it into a 500.
   */
  if (!input.next.ownerUserId)
    throw new PluginRefusedError(
      "A deployment skill has no revision to keep.",
      null,
    );
  await input.database
    .insert(skillRevisions)
    .values({
      id: randomUUID(),
      slug: input.next.slug,
      ownerUserId: input.next.ownerUserId,
      version,
      previousVersion,
      previousTitle: input.previous?.title ?? null,
      previousSummary: input.previous?.summary ?? null,
      previousInstructions: input.previous?.instructions ?? null,
      revisedBy: input.revisedBy,
      threadId: input.threadId,
      createdAt,
    })
    // A revision of text that is already the current version is one revision, not two rows.
    .onConflictDoNothing();
  return {
    slug: input.next.slug,
    version,
    previousVersion,
    createdAt,
  };
}

/** Why an undo cannot happen. Each is a sentence the caller returns, not a silent no-op. */
export type UndoRefusal = "not-found" | "not-yours" | "created-here";

/** Every way an undo can be refused, including the one only the store can see. */
export type UndoFailReason = UndoRefusal | "changed-since";

/** What undoing needs to write back, or why it will not. */
export type UndoOutcome =
  | {
      ok: true;
      slug: string;
      /** The version being undone. */
      version: string;
      /** The text to put back. */
      previousVersion: string;
      title: string;
      summary: string;
      instructions: string;
      /** The conversation the revision was made in, for the learning evidence (`LEARN-LOOP`). */
      threadId: string | null;
    }
  | { ok: false; refusal: UndoRefusal };

/**
 * What putting back a revision would write.
 *
 * A READ, not the write: the caller goes through `installSkill` so the skill row keeps the guards
 * every other write has (an atomic revision check, the tools declaration, the audit row). This
 * answers only whether the undo may happen at all, and with what text.
 */
export async function undoOutcome(input: {
  database: Database;
  actorId: string;
  slug: string;
  /** The version the caller believes is current: the one the chat line named. */
  version: string;
}): Promise<UndoOutcome> {
  const [revision] = await input.database
    .select()
    .from(skillRevisions)
    .where(
      and(
        eq(skillRevisions.slug, input.slug),
        eq(skillRevisions.version, input.version),
      ),
    )
    .limit(1);
  if (!revision) return { ok: false, refusal: "not-found" };
  if (revision.ownerUserId !== input.actorId)
    return { ok: false, refusal: "not-yours" };
  if (
    revision.previousVersion === null ||
    revision.previousTitle === null ||
    revision.previousInstructions === null
  )
    return { ok: false, refusal: "created-here" };
  return {
    ok: true,
    slug: revision.slug,
    version: revision.version,
    previousVersion: revision.previousVersion,
    title: revision.previousTitle,
    summary: revision.previousSummary ?? "",
    instructions: revision.previousInstructions,
    threadId: revision.threadId ?? null,
  };
}

/**
 * Whether `version` is still the skill's current one.
 *
 * Checked before an undo writes, so a revision made while the person was reading the line is not
 * quietly thrown away. Takes the fields the version is computed from, so a caller holding a raw row
 * asks the same question as one holding a record.
 */
export function stillCurrent(
  skill: Pick<
    SkillRecord,
    "slug" | "ownerUserId" | "title" | "summary" | "instructions"
  >,
  version: string,
): boolean {
  return skillVersion(skill) === version;
}
