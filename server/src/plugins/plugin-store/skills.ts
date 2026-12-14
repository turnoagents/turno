import { and, asc, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  agentProfiles,
  agents,
  mcpServers,
  mcpTools,
  pluginGrants,
  skillRevisions,
  skills,
  skillTools,
  users,
  vendorNameOf,
} from "../../db/schema";
import { currentEdition } from "../../edition";
import {
  revisionVersion,
  stillCurrent,
  type UndoFailReason,
  type UndoRefusal,
  undoOutcome,
} from "../skill-revision";
import type { StoreContext } from "./context";
import {
  PluginConflictError,
  PluginRefusedError,
  type SkillActor,
  type SkillRecord,
} from "./model";

/** Whether `error` is a Postgres unique_violation (SQLSTATE 23505). */
function isUniqueViolation(error: unknown): boolean {
  type Driver = { code?: unknown; errno?: unknown };
  /*
   * Bun's driver keeps the SQLSTATE in `errno`, and drizzle wraps the driver error as `cause` —
   * the same reading `app-access.ts` and `identity/store.ts` make. Reading only the top-level
   * `code` (Bun writes `ERR_POSTGRES_SERVER_ERROR` there) turned every collision into a failure.
   */
  return [
    error as Driver | null | undefined,
    (error as { cause?: Driver } | null | undefined)?.cause,
  ].some(
    (candidate) => candidate?.errno === "23505" || candidate?.code === "23505",
  );
}

/**
 * The `/` name a ready-made agent's skill takes: the title without accents, lower-case and with
 * runs of anything else as one hyphen.
 *
 * Shaped like the skills route's own rule (`^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$`), capped with room
 * for the `-2`, `-3` a repeated install adds. A title that reduces to fewer than two characters
 * falls back to `skill`, which the loop then numbers.
 */
function skillSlugOf(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return slug.length >= 2 ? slug : "skill";
}

/** Skills, and what the store answers about Bots and servers for the routes and the desk. */
export function skillMethods(context: StoreContext) {
  const { database, auditStore, grantsFor, toolsDeclaredBy, knownToolRefs } =
    context;

  /** The people who wrote the skills listed, by their display name, for an administrator's list. */
  async function ownerNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await database
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(inArray(users.id, unique));
    return new Map(
      rows.map((row) => [
        row.id,
        row.name ?? row.email.split("@")[0] ?? row.id,
      ]),
    );
  }

  return {
    /**
     * The skills this person may see: the deployment's, plus their own — and, for an administrator,
     * another person's private skills as a NAME AND NOT AS TEXT.
     *
     * The administrator governs what Bots are told, which is why the row, its command, whose it is
     * and which Bots carry it are listed. What the skill SAYS is its author's, the same way a key
     * somebody saved is theirs (KEY-REQ): an administrator does not read or act in another person's
     * place. So the row arrives with `instructions` empty and the author's name in `ownerName`,
     * and every route that returns a body goes through {@link readableSkill} before doing so.
     */
    async listSkills(actor?: SkillActor): Promise<SkillRecord[]> {
      /*
       * EVERY ROW, THEN NARROWED IN MEMORY, because an administrator's answer is "every row, some
       * without their text" rather than one SQL predicate. Everybody else's is one clause and is
       * written as one, so no other reader gains a path to a row it should not have.
       */
      const visible = !actor
        ? undefined
        : actor.isAdmin
          ? undefined
          : or(isNull(skills.ownerUserId), eq(skills.ownerUserId, actor.id));
      const rows = await database
        .select()
        .from(skills)
        /*
         * A PENDING PROPOSAL IS THE AUTHOR'S TO SEE, AND NOBODY ELSE'S (`LEARN-LOOP`, fatia 2).
         * This is the read behind the `/` menu, the catalogue and what a Bot is told it holds; a
         * proposal the person has not accepted must not appear in any of them. It stays visible to
         * its author so the screen can offer the decision, which is the one place it belongs.
         */
        .where(
          visible
            ? and(
                visible,
                or(
                  ne(skills.status, "pending"),
                  eq(skills.ownerUserId, actor?.id ?? ""),
                ),
              )
            : ne(skills.status, "pending"),
        )
        .orderBy(asc(skills.title));
      const grants = await grantsFor(
        "skill",
        rows.map((row) => row.slug),
      );
      const declared = await toolsDeclaredBy(rows.map((row) => row.id));
      const owners = await ownerNames(
        rows
          .map((row) => row.ownerUserId)
          .filter((id): id is string => id !== null),
      );
      return rows.map((row) => {
        const theirs =
          actor !== undefined &&
          row.ownerUserId !== null &&
          row.ownerUserId !== actor.id;
        return {
          id: row.id,
          slug: row.slug,
          ownerUserId: row.ownerUserId,
          ownerName: row.ownerUserId
            ? (owners.get(row.ownerUserId) ?? null)
            : null,
          title: row.title,
          summary: theirs ? "" : row.summary,
          instructions: theirs ? "" : row.instructions,
          readable: !theirs,
          status: row.status === "pending" ? "pending" : "active",
          origin: row.origin,
          installedBy: row.installedBy,
          category: row.category,
          license: row.license,
          sourceUrl: row.sourceUrl,
          grantedTo: grants.get(row.slug) ?? [],
          tools: declared.get(row.id) ?? [],
          ...(theirs ? {} : { revision: revisionVersion(row) }),
        };
      });
    },

    /**
     * One skill's body, when this person may read it.
     *
     * The single door for every route and tool that returns instructions, so the rule is written
     * once: the deployment's, the person's own, or nothing. `null` means either "no such skill" or
     * "not yours to read", deliberately told apart by the caller that needs to, never by the person
     * asking.
     */
    async readableSkill(input: {
      slug: string;
      actorId: string;
    }): Promise<SkillRecord | null> {
      const listed = await database
        .select()
        .from(skills)
        .where(eq(skills.slug, input.slug))
        .limit(1);
      const row = listed[0];
      if (!row) return null;
      /*
       * A PENDING PROPOSAL IS NOT READABLE (`LEARN-LOOP`, fatia 2), not even by its author through
       * this door: this is the call that hands a skill's text to a run, and a proposal nobody accepted
       * must never be prepended to one. The author sees it through the proposals read instead, which
       * is a list rather than a run's instruction.
       */
      if (row.status === "pending") return null;
      if (row.ownerUserId !== null && row.ownerUserId !== input.actorId)
        return null;
      return {
        id: row.id,
        slug: row.slug,
        ownerUserId: row.ownerUserId,
        ownerName: null,
        title: row.title,
        summary: row.summary,
        instructions: row.instructions,
        readable: true,
        status: row.status === "pending" ? "pending" : "active",
        origin: row.origin,
        installedBy: row.installedBy,
        category: row.category,
        license: row.license,
        sourceUrl: row.sourceUrl,
        grantedTo: (await grantsFor("skill", [row.slug])).get(row.slug) ?? [],
        tools: (await toolsDeclaredBy([row.id])).get(row.id) ?? [],
        revision: revisionVersion(row),
      };
    },

    /** Whose a skill is, or `undefined` if there is no such skill. Null owner means the deployment's. */
    async skillOwner(slug: string): Promise<string | null | undefined> {
      const [row] = await database
        .select({ ownerUserId: skills.ownerUserId })
        .from(skills)
        .where(eq(skills.slug, slug))
        .limit(1);
      return row ? row.ownerUserId : undefined;
    },

    /**
     * Whose a Bot is, or `undefined` if there is no such Bot.
     *
     * Read here rather than through the coworker store because the only question this file asks is
     * "may this person put their skill on that Bot", and a whole profile is more than that needs.
     */
    /**
     * Whether this Bot can be granted handing work on, or `undefined` if there is no such Bot.
     *
     * Any Bot that exists can: a built-in Bot runs `message_bot` in this process, and a Bot at its
     * own endpoint calls back for it through the signed tool callback, which reaches the same desk.
     */
    async agentCanHandOn(agentId: string): Promise<boolean | undefined> {
      const [row] = await database
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        // A deleted Bot is not one anybody may be given, and answering about it at all would say it
        // had existed.
        .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))
        .limit(1);
      return row ? true : undefined;
    },

    /**
     * Whether this Bot is one somebody could be handed work by, at all.
     *
     * The TARGET of a bot grant, unlike the grantee, may perfectly well run at its own endpoint —
     * being handed work is not the same as being able to hand it on. What it may not be is absent:
     * `ref` is bare text with no foreign key, so a typo stored happily, `message_bot` was offered,
     * and every hop refused as not-granted. That is the same row-that-cannot-work this check exists
     * to stop, arriving from the other side.
     */
    async agentIsRegistered(agentId: string): Promise<boolean> {
      const [row] = await database
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))
        .limit(1);
      return row !== undefined;
    },

    /**
     * Whether this deployment has an app by this id.
     *
     * The narrowest question a caller can ask about a server, and deliberately not `listServers`,
     * which materialises every tool and every grant in the deployment to answer. One row, one
     * column, one limit — this runs on the grant path, which is a person waiting on a switch.
     *
     * Existence only. Whether the app currently ADVERTISES a given tool is a different question and
     * is not asked here: a grant naming a tool a server has stopped offering is a supported state
     * ({@link GrantOnWithdrawnTool}), held and not offered, because what a vendor advertises today
     * is not what somebody decided yesterday. A grant naming no app at all is not that state.
     */
    async serverExists(serverId: string): Promise<boolean> {
      if (!serverId) return false;
      const [row] = await database
        .select({ id: mcpServers.id })
        .from(mcpServers)
        .where(eq(mcpServers.id, serverId))
        .limit(1);
      return row !== undefined;
    },

    /**
     * Whether this server publishes an action named EXACTLY this.
     *
     * One indexed read on `mcp_tools`, and deliberately not `listServers`, which materialises every
     * tool and every grant in the deployment to answer. The comparison is `=` on the stored text and
     * so CASE-SENSITIVE: Arcade names are dotted and case-sensitive and are never normalized, and
     * `Gmail.SendEmail` is not `gmail.sendemail`.
     *
     * ASKED OF `vendor_name`, WHICH IS THE NAME THE QUESTION IS ABOUT. Every caller of this reaches
     * it holding an action out of the per-action authorization flow, and that flow speaks the
     * vendor's spelling from end to end: `grantsFor` lists what Arcade reports, the Authorize button
     * sends that back, the attempt row stores it, `?action=` carries it home and `authorize({
     * action })` is refused by the vendor under any other spelling. Asking `name` — this
     * deployment's own identifier, which for Arcade is the qualified name with its toolkit removed —
     * would make this gate answer false for every action that exists, and `/servers/:id/authorize`
     * would refuse the whole flow with "does not publish an action by that name".
     *
     * The two columns hold the same string for every other transport, so no other provider's gate
     * moves. See {@link mcpTools.vendorName}.
     */
    async serverPublishesAction(
      serverId: string,
      action: string,
    ): Promise<boolean> {
      if (!serverId || !action) return false;
      const [row] = await database
        .select({ name: vendorNameOf() })
        .from(mcpTools)
        .where(and(eq(mcpTools.serverId, serverId), eq(vendorNameOf(), action)))
        .limit(1);
      return row !== undefined;
    },

    async agentOwner(agentId: string): Promise<string | null | undefined> {
      const [row] = await database
        .select({ ownerUserId: agentProfiles.ownerUserId })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, agentId))
        .limit(1);
      return row ? row.ownerUserId : undefined;
    },

    /**
     * Ownership and visibility of a live registered Bot, or null when absent or deleted.
     * Used by connect-with-agents (#810) to refuse granting to another person's private Bot or an
     * unknown/deleted Bot at both connect start and OAuth callback.
     */
    async agentGrantTarget(agentId: string): Promise<{
      ownerUserId: string | null;
      visibility: "public" | "private";
    } | null> {
      const [row] = await database
        .select({
          ownerUserId: agentProfiles.ownerUserId,
          visibility: agentProfiles.visibility,
        })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))
        .limit(1);
      return row ?? null;
    },

    /**
     * Snapshot of today's live Bots this person may grant a personal app to (#810).
     * Never includes another person's private Bot, even for an admin.
     */
    async eligibleGrantAgents(actor: {
      id: string;
      isAdmin: boolean;
    }): Promise<string[]> {
      const scope = actor.isAdmin
        ? or(
            eq(agentProfiles.visibility, "public"),
            isNull(agentProfiles.ownerUserId),
            eq(agentProfiles.ownerUserId, actor.id),
          )
        : eq(agentProfiles.ownerUserId, actor.id);
      const rows = await database
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(and(isNull(agentProfiles.deletedAt), scope))
        .orderBy(asc(agents.id));
      return rows.map((row) => row.id);
    },

    async installSkill(input: {
      slug: string;
      title: string;
      summary: string;
      instructions: string;
      origin?: string;
      /** Whose it is. Null writes a skill for the whole deployment, which is an admin's to make. */
      ownerUserId: string | null;
      /** Atomic guard used by an approved agent proposal. */
      expected?:
        | { kind: "new" }
        | {
            kind: "revision";
            title: string;
            summary: string;
            instructions: string;
            ownerUserId: string;
          };
      /**
       * Optimistic concurrency guard for manual edits (#824): the revision hash
       * loaded when the editor opened. If the stored skill moved on since then,
       * the write is refused with `PluginConflictError` carrying the latest version.
       */
      expectedRevision?: string;
      /**
       * The tools this skill needs, as `<serverId>/<toolName>` refs. Absent leaves whatever was
       * declared before; an empty array clears it, which is how a skill stops asking for anything.
       */
      tools?: string[];
      /**
       * Where the skill stands (`LEARN-LOOP`, fatia 2). Omitted writes `active`, which is everything
       * a person or an approved proposal writes. `pending` is a Bot's proposal awaiting the person,
       * and every read that offers a skill to somebody filters it out.
       */
      status?: "active" | "pending";
      by: string;
    }): Promise<void> {
      /*
       * Checked before anything is written, so a save is all-or-nothing from the caller's side: a
       * skill is never left saved with half its declarations because the fourth ref was a typo.
       */
      const declared =
        input.tools === undefined
          ? undefined
          : [...new Set(input.tools.map((ref) => ref.trim()).filter(Boolean))];
      if (declared !== undefined && declared.length > 0) {
        const known = await knownToolRefs(declared);
        const unknown = declared.filter((ref) => !known.has(ref));
        if (unknown.length > 0) {
          throw new PluginRefusedError(
            `No tool by that name has been seen here: ${unknown.join(", ")}. A skill names tools as serverId/toolName, and the server has to have been refreshed at least once.`,
            // No policy rule refused this; the name simply matches nothing. `rule` is what an audit
            // reader is shown as the reason, and inventing one here would put a rule in the trail
            // that nobody wrote.
            null,
          );
        }
      }

      const values = {
        id: input.slug,
        slug: input.slug,
        ownerUserId: input.ownerUserId,
        title: input.title,
        summary: input.summary,
        instructions: input.instructions,
        origin: input.origin ?? "yours",
        installedBy: input.by,
        status: input.status ?? "active",
      };
      const changed = {
        title: input.title,
        summary: input.summary,
        instructions: input.instructions,
        origin: input.origin ?? "yours",
        status: input.status ?? "active",
        updatedAt: new Date(),
      };
      const conflictSnapshot = async (): Promise<SkillRecord | null> => {
        const [latest] = await database
          .select()
          .from(skills)
          .where(eq(skills.slug, input.slug))
          .limit(1);
        if (!latest) return null;
        return {
          id: latest.id,
          slug: latest.slug,
          ownerUserId: latest.ownerUserId,
          ownerName: null,
          title: latest.title,
          summary: latest.summary,
          instructions: latest.instructions,
          readable: true,
          status: latest.status === "pending" ? "pending" : "active",
          origin: latest.origin,
          installedBy: latest.installedBy,
          category: latest.category,
          license: latest.license,
          sourceUrl: latest.sourceUrl,
          grantedTo:
            (await grantsFor("skill", [latest.slug])).get(latest.slug) ?? [],
          tools: (await toolsDeclaredBy([latest.id])).get(latest.id) ?? [],
          revision: revisionVersion(latest),
        };
      };

      if (input.expected?.kind === "revision") {
        const previous = input.expected;
        const updated = await database
          .update(skills)
          .set(changed)
          .where(
            and(
              eq(skills.slug, input.slug),
              eq(skills.ownerUserId, previous.ownerUserId),
              eq(skills.title, previous.title),
              eq(skills.summary, previous.summary),
              eq(skills.instructions, previous.instructions),
            ),
          )
          .returning({ slug: skills.slug });
        if (updated.length !== 1)
          throw new PluginRefusedError(
            "The skill changed since it was proposed. Review it again.",
            null,
          );
      } else if (input.expected?.kind === "new") {
        const inserted = await database
          .insert(skills)
          .values(values)
          .onConflictDoNothing()
          .returning({ slug: skills.slug });
        if (inserted.length !== 1)
          throw new PluginRefusedError(
            "That skill name is already in use. Propose another name.",
            null,
          );
      } else if (input.expectedRevision) {
        const [current] = await database
          .select()
          .from(skills)
          .where(eq(skills.slug, input.slug))
          .limit(1);
        if (current) {
          if (revisionVersion(current) !== input.expectedRevision) {
            throw new PluginConflictError(
              "This skill changed while you were editing it.",
              await conflictSnapshot(),
            );
          }
          const updated = await database
            .update(skills)
            .set({
              title: input.title,
              summary: input.summary,
              instructions: input.instructions,
              origin: input.origin ?? "yours",
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(skills.slug, input.slug),
                eq(skills.title, current.title),
                eq(skills.summary, current.summary),
                eq(skills.instructions, current.instructions),
              ),
            )
            .returning({ slug: skills.slug });
          if (updated.length !== 1) {
            throw new PluginConflictError(
              "This skill changed while you were editing it.",
              await conflictSnapshot(),
            );
          }
        } else {
          await database.insert(skills).values(values);
        }
      } else
        await database
          .insert(skills)
          .values(values)
          // Editing keeps the owner it already had. Whose a skill is, is not something a re-save
          // should quietly change, and the route has already checked this person may edit it.
          // `installed_by` is left alone too: it records who first installed it, not who last saved.
          .onConflictDoUpdate({
            target: skills.slug,
            set: {
              title: input.title,
              summary: input.summary,
              instructions: input.instructions,
              /*
               * WHERE THE TEXT NOW COMES FROM, WRITTEN BESIDE THE TEXT.
               *
               * CRITERION. A save through here leaves `origin` saying what it says on an insert.
               *
               * REASON. `origin = 'catalogue'` is the condition the package seed (`tenant-package.ts`,
               * `setWhere`) overwrites a skill on at every boot. Leaving it standing after somebody
               * edited a shipped skill here kept the row eligible, so the next boot silently replaced
               * their edit with the package's text — the exact outcome that seed's own comment says
               * it exists to prevent ("rather than the package silently replacing something somebody
               * wrote").
               */
              origin: input.origin ?? "yours",
              updatedAt: new Date(),
            },
          });

      /*
       * Replaced wholesale rather than merged. What a skill needs is a set the author is editing, so
       * a save says what it is now; merging would make removing one a thing with no gesture for it.
       */
      if (declared !== undefined) {
        await database
          .delete(skillTools)
          .where(eq(skillTools.skillId, input.slug));
        if (declared.length > 0) {
          await database.insert(skillTools).values(
            declared.map((ref) => ({
              skillId: input.slug,
              ref,
              declaredBy: input.by,
            })),
          );
        }
      }

      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "skill",
        targetId: input.slug,
        payload: {
          actor: input.by,
          change: "skill_installed",
          skill: input.slug,
          // Recorded because it is what the skill will pull into a model's context once selection is
          // built. It changes nothing about what may be called; the grant still decides that.
          ...(declared === undefined ? {} : { declares: declared }),
        },
      });
    },

    /**
     * A ready-made agent's skill, written on install as the person's own copy and given to the new
     * Bot.
     *
     * A COPY, not a deployment skill: the text has to be theirs to edit, and the install may happen
     * twice ("QA e Testes" and "QA e Testes 2"), so the second copy gets the next free slug. The
     * name is global (`skills_slug_key`), so the loop is what stops one person's install from
     * silently overwriting a skill somebody else already wrote under the same name.
     *
     * The row and the grant are written in ONE transaction. A skill nobody's Bot carries would sit
     * in the person's list doing nothing, and a grant naming a row that failed to insert would show
     * an agent holding a skill that does not exist.
     */
    async installTemplateSkill(input: {
      ownerUserId: string;
      by: string;
      agentId: string;
      title: string;
      summary: string;
      instructions: string;
    }): Promise<string> {
      const base = skillSlugOf(input.title);
      for (let number = 1; number <= 50; number += 1) {
        const slug = number === 1 ? base : `${base}-${number}`;
        try {
          await database.transaction(async (transaction) => {
            await transaction.insert(skills).values({
              id: slug,
              slug,
              ownerUserId: input.ownerUserId,
              title: input.title,
              summary: input.summary,
              instructions: input.instructions,
              origin: "yours",
              installedBy: input.by,
            });
            await transaction.insert(pluginGrants).values({
              kind: "skill",
              ref: slug,
              agentId: input.agentId,
              grantedBy: input.by,
            });
          });
        } catch (error) {
          // Only the slug's unique index is a reason to try the next number. Any other failure is
          // the database's and must reach the caller, not become "the name was taken".
          if (isUniqueViolation(error)) continue;
          throw error;
        }
        await recordAuditEvent(auditStore, {
          eventType: "configuration.changed",
          targetType: "skill",
          targetId: slug,
          payload: {
            actor: input.by,
            change: "skill_installed",
            skill: slug,
            bot: input.agentId,
          },
        });
        return slug;
      }
      throw new PluginRefusedError(
        "Too many skills already have this name. Rename the skill and try again.",
        null,
      );
    },

    async uninstallSkill(slug: string, by: string): Promise<void> {
      await database.transaction(async (transaction) => {
        await transaction
          .delete(pluginGrants)
          .where(
            and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug)),
          );
        await transaction.delete(skills).where(eq(skills.slug, slug));
      });
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "skill",
        targetId: slug,
        payload: { actor: by, change: "skill_uninstalled", skill: slug },
      });
    },

    /**
     * Put back the text a revision replaced (`SKILL-AUTO`), through the same write every other save
     * takes.
     *
     * WHOSE REVISION IT IS, is the revision's own row: the person it belongs to is the only one who
     * may undo it. `undoOutcome` answers that, so this does not ask again off the skill row.
     *
     * THE LAST REFUSAL IS THE ONE THAT NEEDS THE SKILL: if the text has moved on since — a later
     * revision, or the person's own edit — writing the older text over it would silently drop the
     * newer change. Read and write are one decision, so the check lives here.
     */
    async readSkillRevision(input: {
      slug: string;
      version: string;
      actorId: string;
    }) {
      const [revision] = await database
        .select()
        .from(skillRevisions)
        .where(
          and(
            eq(skillRevisions.slug, input.slug),
            eq(skillRevisions.version, input.version),
            eq(skillRevisions.ownerUserId, input.actorId),
          ),
        )
        .limit(1);
      if (
        !revision ||
        revision.previousVersion === null ||
        revision.previousTitle === null ||
        revision.previousInstructions === null
      )
        return null;
      const [skill] = await database
        .select()
        .from(skills)
        .where(
          and(
            eq(skills.slug, input.slug),
            eq(skills.ownerUserId, input.actorId),
          ),
        )
        .limit(1);
      if (!skill) return null;
      let current = {
        title: skill.title,
        summary: skill.summary,
        instructions: skill.instructions,
      };
      if (!stillCurrent(skill, input.version)) {
        const [next] = await database
          .select()
          .from(skillRevisions)
          .where(
            and(
              eq(skillRevisions.slug, input.slug),
              eq(skillRevisions.ownerUserId, input.actorId),
              eq(skillRevisions.previousVersion, input.version),
            ),
          )
          .limit(1);
        if (
          !next ||
          next.previousTitle === null ||
          next.previousInstructions === null
        )
          return null;
        current = {
          title: next.previousTitle,
          summary: next.previousSummary ?? "",
          instructions: next.previousInstructions,
        };
        if (
          revisionVersion({
            slug: input.slug,
            ownerUserId: input.actorId,
            ...current,
          }) !== input.version
        )
          return null;
      }
      return {
        slug: input.slug,
        version: input.version,
        previousVersion: revision.previousVersion,
        previous: {
          title: revision.previousTitle,
          summary: revision.previousSummary ?? "",
          instructions: revision.previousInstructions,
        },
        current,
      };
    },

    /**
     * Accept or decline a proposed skill (`LEARN-LOOP`, #115, fatia 2).
     *
     * ONE ROW, AND ONE OWNER. A proposal is a row with `status = 'pending'`; accepting sets it
     * `active`, declining deletes it. The owner check is the same one every other read uses — a
     * proposal that is not the caller's answers exactly like one that does not exist, so a person
     * cannot learn that somebody else's proposal is there.
     *
     * WHY NOTHING IS PUBLISHED ELSEWHERE: every read that offers a skill filters `pending` out, so
     * accepting is the only transition that makes a proposal runnable. That is the whole of "nothing
     * publishes itself" — one place can set `active`, and it is this one.
     */
    /**
     * This person's pending proposals, and only theirs (`LEARN-LOOP`, #115, fatia 2).
     *
     * A DEDICATED READ, not `listSkills` with a filter. `listSkills` is the catalogue's read: for an
     * administrator it returns every row in the deployment, with other people's text withheld but
     * their names, commands and grants present. A screen that decides a proposal needs none of that
     * and must not be able to reach it, so this answers ONE person's own rows — the ones they are
     * allowed to accept or decline — and nothing else.
     *
     * NO `pending` ROW OF SOMEBODY ELSE CAN APPEAR HERE, and that is the point: the `where` clause
     * names the caller on both columns, so the query cannot return another person's proposal even if
     * a caller passed a different id through a bug elsewhere.
     */
    async pendingProposals(actorId: string): Promise<
      Array<{
        slug: string;
        title: string;
        summary: string;
        instructions: string;
        status: "pending";
        createdAt: Date;
      }>
    > {
      const rows = await database
        .select({
          slug: skills.slug,
          title: skills.title,
          summary: skills.summary,
          instructions: skills.instructions,
          createdAt: skills.createdAt,
        })
        .from(skills)
        .where(
          and(eq(skills.ownerUserId, actorId), eq(skills.status, "pending")),
        )
        .orderBy(desc(skills.createdAt));
      return rows.map((row) => ({ ...row, status: "pending" as const }));
    },

    async decideProposal(input: {
      slug: string;
      actorId: string;
      decision: "accept" | "decline";
      by: string;
    }): Promise<
      | { ok: true; slug: string; status: "active" | "declined" }
      | { ok: false; reason: "not-found" | "changed-since"; refusal: string }
    > {
      const [row] = await database
        .select()
        .from(skills)
        .where(eq(skills.slug, input.slug))
        .limit(1);
      // Somebody else's proposal is "not found", never "forbidden": a 403 would confirm it exists.
      if (!row || row.ownerUserId !== input.actorId)
        return {
          ok: false,
          reason: "not-found",
          refusal: "That proposal is no longer available.",
        };
      if (row.status !== "pending")
        return {
          ok: false,
          reason: "changed-since",
          refusal:
            "That proposal was already decided. Refresh the list to see it.",
        };
      if (input.decision === "decline") {
        await database.delete(skills).where(eq(skills.slug, input.slug));
        await recordAuditEvent(auditStore, {
          eventType: "configuration.changed",
          targetType: "skill",
          targetId: input.slug,
          actorUserId: input.actorId,
          payload: {
            change: "skill_proposal_declined",
            skill: input.slug,
            by: input.by,
          },
        });
        return { ok: true, slug: input.slug, status: "declined" };
      }
      const updated = await database
        .update(skills)
        .set({ status: "active", updatedAt: new Date() })
        .where(and(eq(skills.slug, input.slug), eq(skills.status, "pending")))
        .returning({ slug: skills.slug });
      if (updated.length !== 1)
        return {
          ok: false,
          reason: "changed-since",
          refusal:
            "That proposal was already decided. Refresh the list to see it.",
        };
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "skill",
        targetId: input.slug,
        actorUserId: input.actorId,
        payload: {
          change: "skill_proposal_accepted",
          skill: input.slug,
          by: input.by,
        },
      });
      return { ok: true, slug: input.slug, status: "active" };
    },

    async undoSkillRevision(input: {
      slug: string;
      version: string;
      actorId: string;
      by: string;
    }): Promise<
      | {
          ok: true;
          slug: string;
          version: string;
          previousVersion: string;
          /** The conversation the undone revision was made in (`LEARN-LOOP`). */
          threadId: string | null;
        }
      | { ok: false; reason: UndoFailReason; refusal: string }
    > {
      const outcome = await undoOutcome({
        database,
        actorId: input.actorId,
        slug: input.slug,
        version: input.version,
      });
      if (!outcome.ok) {
        const sentences: Record<UndoRefusal, string> = {
          "not-found": "That revision is no longer available.",
          "not-yours": "That revision is somebody else's.",
          "created-here":
            "That revision created the skill, so there is nothing to go back to.",
        };
        return {
          ok: false,
          reason: outcome.refusal,
          refusal: sentences[outcome.refusal],
        };
      }
      const [current] = await database
        .select()
        .from(skills)
        .where(eq(skills.slug, input.slug))
        .limit(1);
      if (!current)
        return {
          ok: false,
          reason: "not-found",
          refusal: "That skill is no longer here.",
        };
      if (!stillCurrent(current, input.version))
        return {
          ok: false,
          reason: "changed-since",
          refusal:
            "That skill changed after this revision, so undoing it would drop the newer change.",
        };
      await this.installSkill({
        slug: input.slug,
        title: outcome.title,
        summary: outcome.summary,
        instructions: outcome.instructions,
        ownerUserId: current.ownerUserId,
        by: input.by,
      });
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "skill",
        targetId: input.slug,
        payload: {
          actor: input.by,
          change: "skill_revision_undone",
          skill: input.slug,
          version: input.version,
          restoredVersion: outcome.previousVersion,
        },
      });
      return {
        ok: true,
        slug: input.slug,
        version: input.version,
        previousVersion: outcome.previousVersion,
        // The conversation the undone revision was made in, so the evidence can find its run.
        threadId: outcome.threadId,
      };
    },

    /**
     * The Bots one Bot has been granted, read fresh.
     *
     * NEVER CACHED. Whether one Bot may address another is a decision an administrator can change,
     * and a grant revoked a minute ago has to apply to the next hop rather than after a restart. It
     * is a single indexed read, which is the right price for that.
     */
    /**
     * The Bots this one may hand work to.
     *
     * Whatever the grantee's type. A Bot at its own endpoint is offered `message_bot` as a tool it
     * calls back for, and the call reaches the same handoff desk, grant check and caps as a built-in
     * Bot's (see `createCoordinationTools`). This used to keep only built-in grantees, from before
     * remote Bots could call back for coordination, which left every remote Bot's grant reading as
     * configured while no hop ever happened.
     *
     * The join keeps a grant held by a Bot that no longer exists from counting.
     *
     * In the personal edition, every other Bot, granted or not. There is one person and every Bot
     * is theirs, so there is nobody to keep one Bot from another, as there is nobody to keep an app
     * from a Bot (see `personal-defaults.ts`), and nobody else to grant it either: Personal
     * Assistant told the person it had no way to ask the Bot they had just picked.
     */
    async botsReachableFrom(agentId: string): Promise<string[]> {
      if (currentEdition() === "personal") {
        const rows = await database
          .select({ id: agents.id })
          .from(agents)
          .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
          .where(and(ne(agents.id, agentId), isNull(agentProfiles.deletedAt)));
        return rows.map((row) => row.id);
      }
      /*
       * IN A COMPANY, THE PUBLIC ROSTER IS THE BASELINE (#193).
       *
       * A deployment used to need an administrator to grant every pair by hand before one Bot could
       * ask another; a fresh company therefore had `agent_teams = 0`, no grants, and no `message_bot`
       * at all. The public Bots of the installation are now reachable without a row, and a person's
       * private Bots stay reachable only from that person's own Bots. Explicit grants still add a
       * private Bot to one pair, and revoking one cannot take the public roster away.
       */
      const [from] = await database
        .select({ ownerUserId: agentProfiles.ownerUserId })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, agentId))
        .limit(1);
      const base = await database
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(
          and(
            ne(agents.id, agentId),
            isNull(agentProfiles.deletedAt),
            from?.ownerUserId
              ? or(
                  eq(agentProfiles.visibility, "public"),
                  eq(agentProfiles.ownerUserId, from.ownerUserId),
                )
              : eq(agentProfiles.visibility, "public"),
          ),
        );
      const granted = await database
        .select({ ref: pluginGrants.ref })
        .from(pluginGrants)
        .innerJoin(agents, eq(agents.id, pluginGrants.agentId))
        .where(
          and(eq(pluginGrants.kind, "bot"), eq(pluginGrants.agentId, agentId)),
        );
      return [
        ...new Set([
          ...base.map((row) => row.id),
          ...granted.map((row) => row.ref),
        ]),
      ];
    },
  };
}
