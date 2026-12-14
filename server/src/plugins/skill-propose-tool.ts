import { createHash } from "node:crypto";
import type { SkillRevisedPart } from "@openbot/shared/skill-revised";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import {
  type ApprovalGate,
  approvalPreview,
  currentApprovalContext,
} from "../approvals/types";
import { type AuditStore, recordAuditEvent } from "../audit";
import { PluginRefusedError } from "./plugin-store/model";
import { type RevisionRecord, recordRevision } from "./skill-revision";
import { skillVersion } from "./skill-version";
import type { PluginStore } from "./store";

export const SKILL_PROPOSAL_REF = "skills/skills_propose";
const parameters = z
  .object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/),
    title: z.string().trim().min(1).max(120),
    summary: z.string().max(200),
    instructions: z.string().trim().min(1).max(1900),
    baseVersion: z.string().length(64).optional(),
  })
  .strict();

/** The part a revision announces on the turn (`shared/skill-revised.ts`). */
export type { SkillRevisedPart };

/** Where a revision is announced, so the turn carries the line the screen draws. */
export type RevisionNotifier = (input: {
  threadId: string;
  part: SkillRevisedPart;
}) => void;

/**
 * `skills_propose`: a Bot writes a skill, or revises one of the person's.
 *
 * TWO PATHS, AND THE PERSON CHOOSES WHICH (`SKILL-AUTO`).
 *
 * - By default a REVISION of a skill this person already has is written at once: it is their own
 *   text, the chat shows a line saying it happened, and the line has "Desfazer". A change somebody
 *   can undo from the conversation they are reading is a change they control, and asking first made
 *   every revision a second conversation.
 * - With `skillsReviseRequiresApproval` on — theirs, or an administrator's for everybody — the
 *   revision is the approval request itself, exactly as before: nothing is written until they say
 *   yes.
 *
 * CREATING A SKILL IS ALWAYS ASKED. A new name takes a `/` command that could belong to somebody's
 * habit, and there is no "previous version" to undo to: undoing it would mean deleting the skill.
 * That is a different gesture, so creation keeps the model it had.
 *
 * THE DECISION IS THE SERVER'S. Both switches are read here, from what this deployment stored for
 * this person; nothing the model sends can choose to skip the approval.
 */
export function skillProposeTool(options: {
  store: Pick<PluginStore, "listSkills" | "skillOwner" | "installSkill">;
  auditStore: AuditStore;
  /** The database `skill_revisions` lives in, for the undo. */
  database: Parameters<typeof recordRevision>[0]["database"];
  actorId: string;
  botId: string;
  gate: ApprovalGate;
  /** Whether a revision of an existing skill waits for approval. Read per run. */
  reviseRequiresApproval: boolean;
  /** Told about every revision that was written, so the turn can carry the line. */
  onRevised?: RevisionNotifier;
}): GrantedTool {
  return {
    name: "skills_propose",
    ref: SKILL_PROPOSAL_REF,
    description:
      "Write a skill, or revise one of the person's skills. Read an existing skill first and pass " +
      "its version. Revising one of their own is written at once and announced in the conversation, " +
      "with an undo; creating a new skill, or revising when they asked to approve, waits for them.",
    parameters,
    async execute(args) {
      const parsed = parameters.safeParse(args);
      if (!parsed.success) return "Refused. Invalid skill proposal.";
      const input = parsed.data;
      const context = currentApprovalContext();
      if (!context) return "Refused. A signed conversation is required.";
      const visible = await options.store.listSkills({
        id: options.actorId,
        isAdmin: false,
      });
      const existing = visible.find((skill) => skill.slug === input.slug);
      const owner = await options.store.skillOwner(input.slug);
      if (existing && existing.ownerUserId !== options.actorId)
        return "Refused. This person cannot edit that skill.";
      if (
        existing &&
        (input.baseVersion !== skillVersion(existing) ||
          existing.instructions.length > 1900)
      )
        return "Refused. Read the current skill before proposing its revision, and keep the review complete.";
      if (!existing && input.baseVersion)
        return "Refused. That skill is no longer available; read the list again.";
      // A private name belonging to someone else is never replaced or revealed.
      const suffix = createHash("sha256")
        .update(
          `${options.actorId}\0${options.botId}\0${context.runId}\0${context.toolCallId}`,
        )
        .digest("hex")
        .slice(0, 8);
      const slug =
        owner !== undefined && !existing
          ? `${input.slug.slice(0, 31).replace(/-+$/, "")}-${suffix}`
          : input.slug;
      const proposal = {
        slug,
        title: input.title,
        summary: input.summary,
        ...(existing ? { previousInstructions: existing.instructions } : {}),
        instructions: input.instructions,
        ...(existing ? { baseVersion: input.baseVersion } : {}),
      };

      /*
       * THE DIRECT PATH, WITHOUT PUBLISHING (`LEARN-LOOP`, fatia 2). A revision of this person's own
       * skill with approval off used to be written and published at once, with an undo. The undo is
       * still there, but "nothing publishes itself" is the rule now: the revision is stored as a
       * PENDING proposal, the turn says so, and it becomes the skill only when the person accepts it.
       *
       * Why this is not the old approval card: that card blocked the run while it waited. A pending
       * row does not — the conversation carries on, and the decision is made from the proposals list
       * whenever the person gets to it.
       */
      if (existing && !options.reviseRequiresApproval) {
        const written = await reviseOrRefuse(() =>
          writeRevision({
            options,
            slug,
            title: input.title,
            summary: input.summary,
            instructions: input.instructions,
            previous: existing,
            threadId: context.threadId,
            status: "pending",
          }),
        );
        if (typeof written === "string") return written;
        return JSON.stringify({
          slug,
          status: "proposed",
          version: written.version,
          previousVersion: written.previousVersion,
          url: "/skills?status=pending",
        });
      }

      // The approval path, unchanged: the proposal IS the request.
      // Do not ask for approval if the ordinary card would hide any part of the proposed text.
      if (
        JSON.stringify(approvalPreview(proposal)) !== JSON.stringify(proposal)
      )
        return "Refused. The proposal cannot be shown in full on the approval card.";
      const permit = await options.gate({
        actorId: options.actorId,
        botId: options.botId,
        toolRef: SKILL_PROPOSAL_REF,
        effect: "write",
        scope: "skills",
        args: proposal,
        target: { slug, revision: Boolean(existing) },
        requiresApproval: true,
        origin: "mcp",
        continuation: context,
      });
      if (permit && "replay" in permit)
        return typeof permit.replay === "string"
          ? permit.replay
          : JSON.stringify(permit.replay);
      const written = await reviseOrRefuse(() =>
        writeRevision({
          options,
          slug,
          title: input.title,
          summary: input.summary,
          instructions: input.instructions,
          previous: existing ?? null,
          threadId: context.threadId,
        }),
      );
      // A store refusal is answered in words, as it was before this tool had two paths.
      if (typeof written === "string") return written;
      const result = JSON.stringify({
        slug,
        status: "approved",
        version: written.version,
        previousVersion: written.previousVersion,
        url: "/skills",
      });
      await permit?.complete(result);
      return result;
    },
  };
}

/**
 * `writeRevision`, with the store's refusal turned into the sentence the model reads.
 *
 * A `PluginRefusedError` is an answer, not a crash: two paths write here now, and neither may turn a
 * revision somebody else made first into a 500.
 */
async function reviseOrRefuse(
  write: () => Promise<RevisionRecord>,
): Promise<RevisionRecord | string> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof PluginRefusedError) return `Refused. ${error.message}`;
    throw error;
  }
}

/**
 * Install the skill and remember what it replaced, then announce it.
 *
 * One function for both paths, so the direct revision and the approved one cannot disagree about
 * what a revision writes, which row it keeps for undo, or what the chat is told.
 *
 * THE REMEMBERED TEXT IS WRITTEN FIRST. The revision row names the version this write is ABOUT to
 * produce, computed from the text beside it, so an undo never has to read a skill to know what it
 * is undoing. A crash between the two rows leaves a revision whose undo `stillCurrent` refuses,
 * which is harmless: that version never became the skill's.
 */
async function writeRevision(input: {
  options: Parameters<typeof skillProposeTool>[0];
  slug: string;
  title: string;
  summary: string;
  instructions: string;
  previous: Parameters<typeof recordRevision>[0]["previous"];
  threadId: string;
  /** `pending` for a proposal the person has not accepted (`LEARN-LOOP`, fatia 2). */
  status?: "active" | "pending";
}): Promise<RevisionRecord> {
  const { options, previous, threadId } = input;
  const revision = await recordRevision({
    database: options.database,
    previous,
    next: {
      slug: input.slug,
      ownerUserId: options.actorId,
      title: input.title,
      summary: input.summary,
      instructions: input.instructions,
    },
    revisedBy: options.actorId,
    threadId,
  });
  await options.store.installSkill({
    slug: input.slug,
    title: input.title,
    summary: input.summary,
    instructions: input.instructions,
    ownerUserId: options.actorId,
    by: options.actorId,
    ...(input.status ? { status: input.status } : {}),
    expected: previous
      ? {
          kind: "revision",
          ownerUserId: options.actorId,
          title: previous.title,
          summary: previous.summary,
          instructions: previous.instructions,
        }
      : { kind: "new" },
  });
  await recordAuditEvent(options.auditStore, {
    eventType: "configuration.changed",
    targetType: "skill",
    targetId: input.slug,
    actorUserId: options.actorId,
    payload: {
      change: previous ? "skill_revised" : "skill_proposal_approved",
      agent: options.botId,
      skill: input.slug,
      revision: Boolean(previous),
      version: revision.version,
      previousVersion: revision.previousVersion,
    },
  });
  options.onRevised?.({
    threadId,
    part: {
      type: "skill_revised",
      slug: input.slug,
      title: input.title,
      version: revision.version,
      previousVersion: revision.previousVersion,
      at: revision.createdAt.toISOString(),
    },
  });
  return revision;
}
