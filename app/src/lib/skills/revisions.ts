import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * What `GET /api/plugins/skills/:slug/revisions/:version` answers (Nexus, SKILL-AUTO).
 *
 * The route is the skill owner's: it holds the text the revision replaced (`previous`) and the text
 * it produced (`current`), both as stored. A version somebody else owns, or one that is gone, is a
 * 404 — the screen says so rather than drawing an empty comparison.
 */
export type SkillRevisionSide = {
  title: string;
  summary: string;
  instructions: string;
};

export type SkillRevisionRead = {
  slug: string;
  /** The version asked for, as the part named it. */
  version: string;
  /** The version it replaced, or null when the revision created the skill. */
  previousVersion: string | null;
  previous: SkillRevisionSide;
  current: SkillRevisionSide;
};

export const skillRevisionKeys = {
  all: ["skills", "revisions"] as const,
  read: (slug: string, version: string) =>
    [...skillRevisionKeys.all, slug, version] as const,
};

export function skillRevisionQueryOptions(slug: string, version: string) {
  return queryOptions({
    queryKey: skillRevisionKeys.read(slug, version),
    // A revision's two texts never change: it is a fact about a version, not a document being
    // edited. Re-reading it on every open would cost a round trip for the same answer.
    staleTime: Number.POSITIVE_INFINITY,
    /*
     * THE ROUTE ANSWERS THE OBJECT ITSELF, not an envelope with a key, so the response is read here
     * rather than through `client(path, key)`: that form looks for a property named after the key and
     * would answer `undefined` for a body that is the revision.
     */
    queryFn: async (): Promise<SkillRevisionRead> => {
      const response = await client(
        `/api/plugins/skills/${encodeURIComponent(slug)}/revisions/${encodeURIComponent(version)}`,
        { fallback: "Couldn't load this skill revision." },
      );
      return (await response.json()) as SkillRevisionRead;
    },
  });
}

/**
 * Undo a revision: put the skill back to the text this revision replaced.
 *
 * `POST /api/plugins/skills/:slug/undo` with the version the line carries. The refusals are the
 * server's own sentences, already in pt-BR, and they are the ones a person needs to read:
 *
 *  - 409 when the skill changed after this revision (undoing would discard the newer edit), or when
 *    the revision created the skill (there is nothing to go back to);
 *  - 403 when the revision is somebody else's;
 *  - 404 when it is gone.
 */
export function undoSkillRevision(
  slug: string,
  version: string,
): Promise<{ ok: true; slug: string; previousVersion: string }> {
  return client(
    `/api/plugins/skills/${encodeURIComponent(slug)}/undo`,
    "skill",
    {
      method: "POST",
      body: { version },
      fallback: "Couldn't undo this revision. Try again.",
    },
  );
}
