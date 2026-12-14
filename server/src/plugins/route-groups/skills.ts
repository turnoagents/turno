import { currentEdition } from "../../edition";
import { PluginConflictError, PluginRefusedError } from "../store";
import type { PluginRouteContext } from "./context";

/** Writing and deleting skills. */
export function mountSkillRoutes({
  routes,
  store,
  requireUser,
  actorEmail,
  skillActor,
  skillRefusal,
  onSkillUndone,
}: PluginRouteContext) {
  /**
   * Write a skill.
   *
   * Not admin-only. A skill is an instruction, not a capability: it can only ask a
   * Bot to use tools that Bot was already granted, and every one of those calls is still decided,
   * policy-checked and audited. Adding an MCP server is the opposite, and stays an administrator's.
   *
   * A person's skill is their own. `global` writes one for the whole deployment, which an
   * administrator may do and nobody else.
   */
  routes.post("/skills", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      slug?: unknown;
      title?: unknown;
      summary?: unknown;
      instructions?: unknown;
      global?: boolean;
      tools?: unknown;
      expectedRevision?: unknown;
    } | null;
    /*
     * The body is JSON, so the annotations are wishes: `{"slug":123}` passes a truthiness
     * check and `RegExp.test` then coerces it to `"123"`, and `{"summary":{}}` reaches the
     * store where the insert throws a 500. A slug, a title and instructions are non-empty
     * strings here, and a summary is absent or a string. Anything else is a 400 before
     * any refusal check, store write, or audit row.
     */
    if (
      typeof body?.slug !== "string" ||
      typeof body?.title !== "string" ||
      !body.title.trim() ||
      typeof body?.instructions !== "string" ||
      !body.instructions.trim()
    ) {
      return context.json(
        { error: "A slug, a title and instructions are required." },
        400,
      );
    }
    if (!/^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/.test(body.slug)) {
      return context.json(
        { error: "A slug is lower-case letters, numbers and hyphens." },
        400,
      );
    }
    if (body.summary !== undefined && typeof body.summary !== "string") {
      return context.json(
        { error: "A summary is text when it is present." },
        400,
      );
    }

    const actor = skillActor(context);
    if (body.global && !actor.isAdmin) {
      return context.json(
        { error: "Only an admin can write a skill for everyone." },
        403,
      );
    }

    // Editing an existing slug, which is what a repeated save is, needs the right to edit that
    // skill. Without this, saving over somebody else's name would silently take it.
    const refusal = await skillRefusal(context, body.slug);
    if (refusal) return context.json({ error: refusal }, 403);

    /*
     * Absent leaves the declarations alone, so a caller that predates this field does not silently
     * clear one. An array, including an empty one, says what the skill needs now.
     *
     * Every entry must be a non-empty string: silently dropping mistyped entries would turn a
     * client bug into a skill that declares nothing and answers success. `global` must be a
     * boolean when present, so the string `"yes"` cannot create a deployment-wide skill.
     */
    if (body.global !== undefined && typeof body.global !== "boolean") {
      return context.json(
        { error: "Global must be true or false when it is present." },
        400,
      );
    }
    if (body.tools !== undefined) {
      if (
        !Array.isArray(body.tools) ||
        body.tools.some((ref) => typeof ref !== "string" || !ref.trim())
      ) {
        return context.json(
          { error: "Tools are a list of serverId/toolName references." },
          400,
        );
      }
    }
    const tools = Array.isArray(body.tools)
      ? (body.tools as string[]).map((ref) => ref.trim())
      : undefined;
    if (
      body.expectedRevision !== undefined &&
      (typeof body.expectedRevision !== "string" ||
        !body.expectedRevision.trim())
    ) {
      return context.json(
        { error: "Expected revision must be a non-empty string." },
        400,
      );
    }
    const expectedRevision =
      typeof body.expectedRevision === "string"
        ? body.expectedRevision.trim()
        : undefined;

    /*
     * FOR EVERYBODY ONLY WHERE THERE IS SOMEBODY ELSE. The personal edition has one person, and its
     * Settings > Skills is the page Admin > Skills is, so it saves with `global` too. Stored as
     * nobody's, the skill was missing from everything that lists the person's own, such as a Bot's
     * "Your skills". There it is the person's. Existing rows are given to them at startup
     * (`ensurePersonalSkillsOwned`).
     */
    const forEverybody =
      body.global === true && currentEdition() !== "personal";

    try {
      await store.installSkill({
        slug: body.slug,
        title: body.title.trim(),
        summary: body.summary ?? "",
        instructions: body.instructions.trim(),
        ownerUserId: forEverybody ? null : actor.id,
        ...(tools === undefined ? {} : { tools }),
        ...(expectedRevision ? { expectedRevision } : {}),
        by: actorEmail(context),
      });
    } catch (error) {
      if (error instanceof PluginConflictError) {
        return context.json(
          {
            error: error.message,
            code: "skill_conflict",
            current: error.current,
          },
          409,
        );
      }
      // A ref naming no tool this deployment has seen. Answered rather than thrown, because it is
      // something the person writing the skill can fix and the message says what to fix.
      if (error instanceof PluginRefusedError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
    return context.json({ skills: await store.listSkills(actor) });
  });

  routes.delete("/skills/:slug", requireUser, async (context) => {
    const slug = context.req.param("slug");
    const refusal = await skillRefusal(context, slug);
    if (refusal) return context.json({ error: refusal }, 403);

    await store.uninstallSkill(slug, actorEmail(context));
    return context.json({ ok: true });
  });

  /**
   * This person's pending skill proposals (`LEARN-LOOP`, #115, fatia 2).
   *
   * THE ROUTE THE SETTINGS SCREEN READS. A proposal a Bot makes is stored `pending`, and every read
   * that offers a skill to a run filters it out — so without this the proposal would be invisible and
   * undecidable for ever. Answers only the caller's own rows: no administrator view, no other
   * person's text, no catalogue.
   *
   * ABOVE `/skills/:slug`, or "proposals" would be read as a slug.
   */
  routes.get("/skills/proposals", requireUser, async (context) => {
    context.header("Cache-Control", "private, no-store");
    try {
      return context.json({
        proposals: await store.pendingProposals(skillActor(context).id),
      });
    } catch {
      return context.json(
        { error: "Não foi possível carregar as propostas." },
        500,
      );
    }
  });

  /**
   * Undo one revision, named by the version the chat line carried (`SKILL-AUTO`).
   *
   * THE LINE IN THE CONVERSATION IS THE WHOLE AUTHORISATION, so the body names the revision and
   * nothing else: whose skill it is, and whether the revision is still current, are the store's to
   * answer. Parsed here rather than trusted, because a version is a client-supplied string and the
   * store compares it against text it wrote.
   *
   * Answers 200 with the restored version, or 404/403/409 with a sentence a reader can act on. The
   * refusals are the store's own words: a person sees the same sentence whether the screen or an
   * agent asked.
   */
  routes.get(
    "/skills/:slug/revisions/:version",
    requireUser,
    async (context) => {
      const revision = await store.readSkillRevision({
        slug: context.req.param("slug"),
        version: context.req.param("version"),
        actorId: skillActor(context).id,
      });
      if (!revision) return context.json({ error: "Revision not found." }, 404);
      context.header("Cache-Control", "private, no-store");
      return context.json(revision);
    },
  );

  routes.post("/skills/:slug/undo", requireUser, async (context) => {
    const slug = context.req.param("slug");
    const body = (await context.req.json().catch(() => null)) as {
      version?: unknown;
    } | null;
    if (typeof body?.version !== "string" || body.version.length !== 64) {
      return context.json(
        { error: "A revision is named by the version it produced." },
        400,
      );
    }
    const actor = skillActor(context);
    const outcome = await store.undoSkillRevision({
      slug,
      version: body.version,
      actorId: actor.id,
      by: actorEmail(context),
    });
    /*
     * The evidence, after the undo is stored (`LEARN-LOOP`, #115). The version the person put back is
     * the one the Bot produced, and the conversation it happened in is on the revision. Never fails
     * the undo.
     */
    if (outcome.ok && onSkillUndone)
      await onSkillUndone({
        ownerUserId: actor.id,
        slug: outcome.slug,
        version: body.version,
        threadId: outcome.threadId ?? null,
      }).catch(() => undefined);
    if (outcome.ok)
      return context.json({
        ok: true,
        slug: outcome.slug,
        previousVersion: outcome.previousVersion,
      });
    // The store's reason decides the status, so the screen never parses a sentence: a missing
    // revision is 404, somebody else's is 403, one that created the skill has nothing to undo, and
    // one a newer change moved past is a conflict rather than a mistake in the request.
    const status =
      outcome.reason === "not-found"
        ? 404
        : outcome.reason === "not-yours"
          ? 403
          : 409;
    return context.json({ error: outcome.refusal }, status);
  });

  /**
   * Accept or decline a proposed skill (`LEARN-LOOP`, #115, fatia 2).
   *
   * THE DECISION IS THE SERVER'S, and this is the only door to it: a proposal a Bot made is stored
   * `pending` and published here, by the person it belongs to, or not at all. Body: `{ decision:
   * "accept" | "decline" }`. Accepting makes the pending row the skill; declining removes it, which
   * loses nothing because a pending row was never a skill anybody could run.
   *
   * A person cannot decide somebody else's proposal: the store answers 404 for a row that is not
   * theirs, the same answer a nonexistent one gets.
   */
  routes.post("/skills/:slug/proposal", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      decision?: unknown;
    } | null;
    if (body?.decision !== "accept" && body?.decision !== "decline")
      return context.json({ error: "Choose accept or decline." }, 400);
    const actor = skillActor(context);
    const decided = await store.decideProposal({
      slug: context.req.param("slug"),
      actorId: actor.id,
      decision: body.decision,
      by: actorEmail(context),
    });
    if (!decided.ok)
      return context.json(
        { error: decided.refusal },
        decided.reason === "not-found" ? 404 : 409,
      );
    return context.json({
      ok: true,
      slug: decided.slug,
      status: decided.status,
    });
  });
}
