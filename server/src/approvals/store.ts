import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  notExists,
  sql,
} from "drizzle-orm";
import { createAuditStore, recordAuditEvent } from "../audit";
import { emitInternalAutomationEvent } from "../automations/events";
import type { Database } from "../db/client";
import {
  approvalConversationGrants,
  approvalPreferences,
  approvalRequests,
  approvalReviewerChecks,
  approvalRules,
  approvalTeamRules,
  approvalTeamSettings,
} from "../db/schema/approvals";
import { channels, intelligenceChannelMappings } from "../db/schema/core";
import { botTasks } from "../db/schema/tasks";
import { workItems } from "../db/schema/work";
import { currentEdition } from "../edition";
import { lockTaskForPayload } from "../tasks/conversation-lock";
import { hostCommandPreference, legacyPreferences } from "./policy";
import {
  type ApprovalAction,
  ApprovalConflictError,
  type ApprovalDecideOptions,
  ApprovalNotFoundError,
  type ApprovalPolicyStore,
  type ApprovalPreferences,
  type ApprovalRecord,
  ApprovalRefusedError,
  type ApprovalStore,
  type ApprovalTeamSettings,
  type HostCommandPolicy,
  type HostCommandPreference,
  offersStandingRule,
  targetSubject,
} from "./types";

const TEAM = "team";
/**
 * How long the ordinary approval sweep waits before taking an MCP approval. The parked `tools/call`
 * gives up at 55 s (`DEFAULT_APPROVAL_WAIT_MS` in mcp/platform.ts); this leaves it a clear field and
 * still executes the action when the call is gone.
 */
const MCP_APPROVAL_FALLBACK_MS = 60_000;
const DEFAULT_PREFERENCES: ApprovalPreferences = {
  mode: "auto",
  agentModes: {},
  hostCommands: "follow",
  enabled: false,
  autoReview: true,
};
/**
 * One person on their own machine: Auto by default, so a Bot gets on with ordinary changes and only
 * the fixed floors ask (paying, deleting for good, sending, sharing, publishing; see `policy.ts`).
 * Manual is the person's choice, and then every change asks the first time.
 */
const PERSONAL_PREFERENCES: ApprovalPreferences = {
  ...DEFAULT_PREFERENCES,
};
const DEFAULT_TEAM: ApprovalTeamSettings = {
  enforceAutoReview: false,
  customRulesEnabled: true,
  hostCommandsCap: "allow",
  modeCap: "full",
  // Every kind open: OpenBot opens things by default, and closing one is the admin's call.
  actionKinds: {},
};

/**
 * A conversation answer still in force: not turned off, and its conversation not deleted. Deleting a
 * conversation ends what was allowed in it, though the soft-deleted row and its thread stay.
 */
const grantInForce = () =>
  and(
    isNull(approvalConversationGrants.revokedAt),
    notExists(
      sql`(select 1 from ${intelligenceChannelMappings} inner join ${channels} on ${channels.id} = ${intelligenceChannelMappings.channelId} where ${intelligenceChannelMappings.threadId} = ${approvalConversationGrants.threadId} and ${channels.deletedAt} is not null)`,
    ),
  );

export function createApprovalStore(database: Database): ApprovalStore {
  const owned = (owner: string, id: string) =>
    and(eq(approvalRequests.ownerUserId, owner), eq(approvalRequests.id, id));
  const ruleScope = (action: ApprovalAction) =>
    and(
      eq(approvalRules.ownerUserId, action.actorId),
      eq(approvalRules.botId, action.botId),
      eq(approvalRules.toolRef, action.toolRef),
      eq(approvalRules.effect, action.effect),
      eq(approvalRules.scope, action.scope),
      // One mailbox's saved rule never answers for another, and a call naming none is answered only
      // by a rule that names none.
      action.account
        ? eq(approvalRules.account, action.account)
        : isNull(approvalRules.account),
      eq(approvalRules.behaviour, "allow"),
      isNull(approvalRules.revokedAt),
    );
  async function get(owner: string, id: string): Promise<ApprovalRecord> {
    const [row] = await database
      .select()
      .from(approvalRequests)
      .where(owned(owner, id))
      .limit(1);
    if (!row) throw new ApprovalNotFoundError();
    return row;
  }
  return {
    async enabled(owner) {
      const [row] = await database
        .select()
        .from(approvalPreferences)
        .where(eq(approvalPreferences.ownerUserId, owner))
        .limit(1);
      // The same default the policy decides with, so the switch shows what actually happens.
      if (!row)
        return currentEdition() === "personal"
          ? PERSONAL_PREFERENCES.enabled
          : DEFAULT_PREFERENCES.enabled;
      return (row.mode ?? (row.enabled ? "manual" : "auto")) === "manual";
    },
    async setEnabled(owner, enabled) {
      const mode = enabled ? "manual" : "auto";
      const mirror = legacyPreferences(mode);
      await database
        .insert(approvalPreferences)
        .values({ ownerUserId: owner, mode, ...mirror })
        .onConflictDoUpdate({
          target: approvalPreferences.ownerUserId,
          set: { mode, ...mirror },
        });
    },
    get,
    async list(owner) {
      return database
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.ownerUserId, owner))
        .orderBy(desc(approvalRequests.createdAt))
        .limit(100);
    },
    async open(action) {
      return database.transaction(async (tx) => {
        await lockTaskForPayload(tx, { threadId: action.threadId });
        // A request the policy gate opened was opened because something asked for the person; a
        // saved "always" rule was already weighed there and must not approve it behind that.
        const [rule] =
          action.policy || action.blocked || action.runOrigin === "external"
            ? []
            : await tx
                .select()
                .from(approvalRules)
                .where(ruleScope(action))
                .limit(1);
        await tx
          .insert(approvalRequests)
          .values({
            id: crypto.randomUUID(),
            ownerUserId: action.actorId,
            runId: action.runId,
            toolCallId: action.toolCallId,
            actionDigest: action.actionDigest,
            action,
            status: action.blocked ? "blocked" : rule ? "approved" : "pending",
            decision: action.blocked ? null : rule ? "allow_always" : null,
            decidedAt: action.blocked ? null : rule ? sql`now()` : null,
          })
          .onConflictDoNothing();
        const [row] = await tx
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.ownerUserId, action.actorId),
              eq(approvalRequests.runId, action.runId),
              eq(approvalRequests.toolCallId, action.toolCallId),
            ),
          )
          .limit(1);
        if (row && row.status === "pending") {
          emitInternalAutomationEvent({
            id: `approval_requested_${row.id}`,
            type: "approval.requested",
            agentId: action.botId ?? null,
            payload: {
              approvalId: row.id,
              ownerUserId: action.actorId,
              runId: action.runId,
              toolCallId: action.toolCallId,
            },
          });
        }
        if (!row) throw new ApprovalNotFoundError();
        /*
         * The same call asked again after the person edited its text: it carries the words from before.
         * Once it was carried out, it gets that result. Until then it is refused as changed, so the
         * old words are never sent on the strength of the new ones.
         */
        const editedAndDone =
          row.result !== null &&
          row.action.draftEdit?.originalDigest === action.actionDigest;
        if (row.actionDigest !== action.actionDigest && !editedAndDone)
          throw new ApprovalRefusedError("The approved action has changed.");
        return row;
      });
    },
    async decide(owner, id, decision, options?: ApprovalDecideOptions) {
      return database.transaction(async (tx) => {
        const [before] = await tx
          .select()
          .from(approvalRequests)
          .where(owned(owner, id))
          .limit(1);
        if (!before) throw new ApprovalNotFoundError();
        await lockTaskForPayload(tx, { threadId: before.action.threadId });
        const [request] = await tx
          .select()
          .from(approvalRequests)
          .where(owned(owner, id))
          .for("update")
          .limit(1);
        if (!request) throw new ApprovalNotFoundError();
        if (request.status === "blocked")
          throw new ApprovalRefusedError(
            "This request was blocked; it cannot be approved.",
          );
        if (request.status !== "pending") {
          if (options?.expectedRevision !== undefined)
            throw new ApprovalConflictError(
              "This request was already decided.",
              "already_decided",
            );
          throw new ApprovalRefusedError("This request was already decided.");
        }
        if (
          options?.expectedRevision !== undefined &&
          request.actionDigest !== options.expectedRevision
        )
          throw new ApprovalConflictError(
            "The draft has changed. Reload and try again.",
            "revision_mismatch",
          );
        const handOff = request.action.policy?.behaviour === "hand_off";
        if (handOff && decision !== "handled" && decision !== "deny")
          throw new ApprovalRefusedError(
            "This action is handed to you. Do it yourself and mark it done, or decline it.",
          );
        if (!handOff && decision === "handled")
          throw new ApprovalRefusedError(
            "Only an action handed to you can be marked done by you.",
          );
        if (
          (decision === "allow_always" || decision === "allow_conversation") &&
          !offersStandingRule(request.action)
        )
          throw new ApprovalRefusedError(
            request.action.runOrigin === "external" ||
              request.action.policy?.source === "external_origin"
              ? "Requests from outside always ask before allowing. Allow this once, or deny it."
              : request.action.requiresApproval
                ? "This action always asks. Allow it once, or deny it."
                : request.action.policy?.closed
                  ? "Your admin set this to ask every time. Allow it once, or deny it."
                  : "Tasks started from a check-in ask before every change. Allow this once, or deny it.",
          );
        // The kind the card was for, so the answer reaches later actions of that kind and no other.
        const kind = request.action.policy?.kind ?? null;
        if (decision === "allow_always")
          await tx.insert(approvalRules).values({
            id: crypto.randomUUID(),
            ownerUserId: owner,
            botId: request.action.botId,
            toolRef: request.action.toolRef,
            effect: request.action.effect,
            scope: request.action.scope,
            account: request.action.account ?? null,
            kind,
          });
        if (decision === "allow_conversation")
          await tx.insert(approvalConversationGrants).values({
            id: crypto.randomUUID(),
            ownerUserId: owner,
            threadId: request.action.threadId,
            approvalId: id,
            botId: request.action.botId,
            toolRef: request.action.toolRef,
            effect: request.action.effect,
            scope: request.action.scope,
            account: request.action.account ?? null,
            kind,
          });
        const nextAction = options?.updatedAction ?? request.action;
        const [updated] = await tx
          .update(approvalRequests)
          .set({
            decision,
            status: decision === "deny" ? "denied" : "approved",
            decidedAt: sql`now()`,
            ...(options?.updatedAction
              ? {
                  action: options.updatedAction,
                  actionDigest: options.updatedAction.actionDigest,
                }
              : {}),
          })
          .where(owned(owner, id))
          .returning();
        if (!updated) throw new ApprovalNotFoundError();
        const trail = createAuditStore(tx as unknown as Database);
        await recordAuditEvent(trail, {
          eventType: "approval.person_decided",
          targetType: "approval",
          targetId: id,
          actorUserId: owner,
          payload: {
            decidedBy: "person",
            decision,
            bot: nextAction.botId,
            tool: nextAction.toolRef,
            scope: nextAction.scope,
            ...targetSubject(nextAction.target),
            ...(options?.draftEditAudit
              ? {
                  edited: true,
                  editedBy: options.draftEditAudit.editedBy,
                  draftBeforeHash: options.draftEditAudit.beforeHash,
                  draftAfterHash: options.draftEditAudit.afterHash,
                }
              : {}),
          },
        });
        /*
         * The action's own row for a denial, beside the decision and in the same transaction, so it
         * is written once. Without it the trail held only the decision: the action itself read as
         * nothing, or, from the code that asked, as allowed, and the Blocked view never showed it.
         */
        if (decision === "deny" && request.action.declined)
          await recordAuditEvent(trail, request.action.declined);
        /*
         * A Platform MCP call is normally the executor: its `tools/call` is parked and re-enters the
         * action's gate as soon as this decision lands. The sweep is still offered, but **late** —
         * after the parked call's own wait (55 s) — so a call that is alive consumes first and one
         * that died still gets its approved action carried out, once. The queue's `run_at` is the
         * authority; this is not a retry of the action, it is the same one work item.
         */
        const mcpFallback = request.action.origin === "mcp";
        await tx
          .insert(workItems)
          .values({
            kind: "approval.resume",
            key: id,
            payload: { ownerUserId: owner, approvalId: id },
            ...(mcpFallback
              ? { runAt: new Date(Date.now() + MCP_APPROVAL_FALLBACK_MS) }
              : {}),
          })
          .onConflictDoNothing();
        await tx.execute(
          sql`select pg_notify('openbot_work_offered', 'approval.resume')`,
        );
        return updated;
      });
    },
    async consume(owner, id, digest) {
      return database.transaction(async (tx) => {
        const [request] = await tx
          .select()
          .from(approvalRequests)
          .where(owned(owner, id))
          .for("update")
          .limit(1);
        if (!request) throw new ApprovalNotFoundError();
        if (request.actionDigest !== digest)
          throw new ApprovalRefusedError("The approved action has changed.");
        if (request.status !== "approved") return false;
        if (request.decision === "allow_always") {
          const [rule] = await tx
            .select()
            .from(approvalRules)
            .where(ruleScope(request.action))
            .for("share")
            .limit(1);
          if (!rule) return false;
        }
        // Turned off before it ran: not carried out, as a revoked "Always allow" is not.
        if (request.decision === "allow_conversation") {
          const [grant] = await tx
            .select({ id: approvalConversationGrants.id })
            .from(approvalConversationGrants)
            .where(
              and(
                eq(approvalConversationGrants.approvalId, id),
                isNull(approvalConversationGrants.revokedAt),
              ),
            )
            .limit(1);
          if (!grant) return false;
        }
        const rows = await tx
          .update(approvalRequests)
          .set({ status: "consumed", consumedAt: sql`now()` })
          .where(and(owned(owner, id), eq(approvalRequests.status, "approved")))
          .returning({ id: approvalRequests.id });
        return rows.length === 1;
      });
    },
    async saveResult(owner, id, result) {
      const rows = await database
        .update(approvalRequests)
        .set({ result })
        .where(and(owned(owner, id), isNull(approvalRequests.result)))
        .returning({ id: approvalRequests.id });
      if (!rows.length) await get(owner, id);
      return rows.length > 0;
    },
    async saveLeft(owner, id, left) {
      const rows = await database
        .update(approvalRequests)
        .set({ left })
        .where(owned(owner, id))
        .returning({ id: approvalRequests.id });
      if (!rows.length) throw new ApprovalNotFoundError();
    },
    async finish(owner, id) {
      const rows = await database
        .update(approvalRequests)
        .set({ status: "completed", completedAt: sql`now()` })
        .where(owned(owner, id))
        .returning({ id: approvalRequests.id });
      if (!rows.length) throw new ApprovalNotFoundError();
    },
    async rules(owner) {
      return database
        .select()
        .from(approvalRules)
        .where(
          and(
            eq(approvalRules.ownerUserId, owner),
            isNull(approvalRules.revokedAt),
          ),
        )
        .orderBy(desc(approvalRules.createdAt));
    },
    policy: createPolicyStore(database),
    /*
     * A check-in task's conversation, found by the thread an action names: the task's own turn, the
     * turn an approval carries on, and the person replying there all run in that thread. Started from
     * a check-in, so it is work the person did not write out themselves, and every step in it asks
     * but a read of their own connected app (see `gate` in approvals/service.ts).
     */
    async asksEveryChange(owner, threadId) {
      const [row] = await database
        .select({ id: botTasks.id })
        .from(botTasks)
        .innerJoin(
          intelligenceChannelMappings,
          and(
            eq(intelligenceChannelMappings.channelId, botTasks.channelId),
            eq(intelligenceChannelMappings.userId, owner),
          ),
        )
        .where(
          and(
            eq(botTasks.ownerUserId, owner),
            eq(botTasks.origin, "check_in"),
            eq(intelligenceChannelMappings.threadId, threadId),
          ),
        )
        .limit(1);
      return Boolean(row);
    },
    async revoke(owner, id) {
      const rows = await database
        .update(approvalRules)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(approvalRules.ownerUserId, owner),
            eq(approvalRules.id, id),
            isNull(approvalRules.revokedAt),
          ),
        )
        .returning({ id: approvalRules.id });
      if (!rows.length) throw new ApprovalNotFoundError();
    },

    /*
     * A PENDING APPROVAL DOES NOT OUTLIVE THE DESKTOP THAT ASKED (#577). The folder grants come
     * back when the app reopens, but an approval that was waiting before the restart belongs to a
     * turn nobody is watching any more: the old beta.11 card appeared after the update and let a
     * dead run act on a folder with no live grant. Host actions are the ones bound to a folder, and
     * their `scope` is the grant id, so the desktop's own list of grants names exactly the rows to
     * end — never another person's card.
     */
    async expireHostApprovals(
      grantIds: readonly string[],
      before: Date,
      sentence: string,
      actorId?: string,
    ): Promise<number> {
      if (grantIds.length === 0) return 0;
      const rows = await database
        .update(approvalRequests)
        .set({
          status: "denied",
          decision: "deny",
          decidedAt: new Date(),
          result: { content: sentence, error: sentence },
        })
        .where(
          and(
            eq(approvalRequests.status, "pending"),
            lt(approvalRequests.createdAt, before),
            inArray(sql`${approvalRequests.action}->>'scope'`, [...grantIds]),
            ...(actorId ? [eq(approvalRequests.ownerUserId, actorId)] : []),
          ),
        )
        .returning({ id: approvalRequests.id });
      return rows.length;
    },
  };
}

/** A team rule as the trail records it: what it matches and does, without its bookkeeping. */
function ruleRow(rule: typeof approvalTeamRules.$inferSelect) {
  return {
    id: rule.id,
    botId: rule.botId,
    toolRef: rule.toolRef,
    effect: rule.effect,
    scope: rule.scope,
    behaviour: rule.behaviour,
  };
}

/** The team rules in force, as the trail records them before and after a save. */
async function teamRuleRows(executor: Database) {
  if (currentEdition() === "personal") return [];
  const rows = await executor
    .select()
    .from(approvalTeamRules)
    .where(isNull(approvalTeamRules.revokedAt))
    .orderBy(desc(approvalTeamRules.createdAt));
  return rows.map(ruleRow);
}

function createPolicyStore(database: Database): ApprovalPolicyStore {
  const audit = createAuditStore(database);
  const preferences = async (owner: string): Promise<ApprovalPreferences> => {
    const [row] = await database
      .select()
      .from(approvalPreferences)
      .where(eq(approvalPreferences.ownerUserId, owner))
      .limit(1);
    if (!row)
      return currentEdition() === "personal"
        ? { ...PERSONAL_PREFERENCES }
        : { ...DEFAULT_PREFERENCES };
    // A row written before the mode existed still reads correctly: `enabled` was the old way of
    // asking every time, so it is Manual; everything else is Auto. The migration rewrites the rows,
    // and this keeps an old row readable in a deployment that has not migrated yet.
    const mode = row.mode ?? (row.enabled ? "manual" : "auto");
    return {
      mode,
      agentModes: row.agentModes ?? {},
      hostCommands: hostCommandPreference(row.hostCommands),
      ...legacyPreferences(mode),
    };
  };
  const teamSettings = async (): Promise<ApprovalTeamSettings> => {
    // No team, and no screen for these: a team deployment's values are not read.
    if (currentEdition() === "personal") return { ...DEFAULT_TEAM };
    const [row] = await database
      .select()
      .from(approvalTeamSettings)
      .where(eq(approvalTeamSettings.id, TEAM))
      .limit(1);
    return row
      ? {
          enforceAutoReview: row.enforceAutoReview,
          customRulesEnabled: row.customRulesEnabled,
          hostCommandsCap: row.hostCommandsCap,
          modeCap: row.modeCap ?? "full",
          actionKinds: row.actionKinds ?? {},
        }
      : { ...DEFAULT_TEAM };
  };
  return {
    preferences,
    async setPreferences(owner, input) {
      const current = await preferences(owner);
      // `mode` is the setting; `enabled` is accepted only from an older client, and becomes the
      // mode it used to mean. The two legacy mirrors are written from the mode, never the reverse.
      const mode =
        input.mode ??
        (input.enabled !== undefined
          ? input.enabled
            ? "manual"
            : "auto"
          : current.mode);
      const next = {
        ...current,
        ...input,
        mode,
        agentModes: { ...current.agentModes, ...(input.agentModes ?? {}) },
        hostCommands: hostCommandPreference(
          (input.hostCommands ?? current.hostCommands) as
            | HostCommandPreference
            | HostCommandPolicy
            | null
            | undefined,
        ),
        ...legacyPreferences(mode),
      };
      await database
        .insert(approvalPreferences)
        .values({ ownerUserId: owner, ...next })
        .onConflictDoUpdate({
          target: approvalPreferences.ownerUserId,
          set: next,
        });
      // On the trail like team settings: turning "ask before making changes" off is a governance
      // change, and without a row nobody could say when or by whom it happened.
      await recordAuditEvent(audit, {
        eventType: "approval.settings_changed",
        targetType: "approval_settings",
        targetId: owner,
        actorUserId: owner,
        payload: { changed: input, settings: next, layer: "personal" },
      });
      return next;
    },
    teamSettings,
    async setTeamSettings(by, input) {
      const current = await teamSettings();
      // One kind at a time: a change to one leaves the others as the admin set them.
      const next = {
        ...current,
        ...input,
        actionKinds: { ...current.actionKinds, ...input.actionKinds },
      };
      await database
        .insert(approvalTeamSettings)
        .values({ id: TEAM, ...next, updatedBy: by })
        .onConflictDoUpdate({
          target: approvalTeamSettings.id,
          set: { ...next, updatedBy: by, updatedAt: sql`now()` },
        });
      await recordAuditEvent(audit, {
        eventType: "approval.settings_changed",
        targetType: "approval_settings",
        targetId: TEAM,
        actorUserId: by,
        payload: { changed: input, settings: next },
      });
      return next;
    },
    async teamRules() {
      if (currentEdition() === "personal") return [];
      return database
        .select()
        .from(approvalTeamRules)
        .where(isNull(approvalTeamRules.revokedAt))
        .orderBy(desc(approvalTeamRules.createdAt));
    },
    async createRule(owner, input) {
      const [row] = await database
        .insert(approvalRules)
        .values({ id: crypto.randomUUID(), ownerUserId: owner, ...input })
        .returning();
      if (!row) throw new ApprovalNotFoundError();
      await recordAuditEvent(audit, {
        eventType: "approval.rule_changed",
        targetType: "approval_rule",
        targetId: row.id,
        actorUserId: owner,
        payload: { change: "created", layer: "personal", rule: input },
      });
      return row;
    },
    async createTeamRule(by, input) {
      const before = await teamRuleRows(database);
      const [row] = await database
        .insert(approvalTeamRules)
        .values({ id: crypto.randomUUID(), createdBy: by, ...input })
        .returning();
      if (!row) throw new ApprovalNotFoundError();
      await recordAuditEvent(audit, {
        eventType: "approval.rule_changed",
        targetType: "approval_rule",
        targetId: row.id,
        actorUserId: by,
        payload: {
          change: "created",
          layer: "team",
          rule: input,
          before,
          after: await teamRuleRows(database),
        },
      });
      return row;
    },
    /*
     * One save, one row on the trail: the rules a description was written into are added together or
     * not at all, and the row says who saved them, the team rules either side, and the sentence.
     */
    async createTeamRules(by, inputs, authoring) {
      return database.transaction(async (tx) => {
        const executor = tx as unknown as Database;
        const before = await teamRuleRows(executor);
        const rows = inputs.length
          ? await tx
              .insert(approvalTeamRules)
              .values(
                inputs.map((input) => ({
                  id: crypto.randomUUID(),
                  createdBy: by,
                  ...input,
                })),
              )
              .returning()
          : [];
        await recordAuditEvent(createAuditStore(executor), {
          eventType: "approval.rule_changed",
          targetType: "approval_rule",
          targetId: TEAM,
          actorUserId: by,
          payload: {
            change: "created",
            layer: "team",
            added: rows.map(ruleRow),
            before,
            after: await teamRuleRows(executor),
            ...(authoring ? { authoring } : {}),
          },
        });
        return rows;
      });
    },
    async recentRequests(limit) {
      return database
        .select()
        .from(approvalRequests)
        .orderBy(desc(approvalRequests.createdAt))
        .limit(limit);
    },
    async reviewerGuidance() {
      // No team and no admin screen: the gate reads none, as it reads no team settings.
      if (currentEdition() === "personal") return null;
      const [row] = await database
        .select({ guidance: approvalTeamSettings.reviewerGuidance })
        .from(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, TEAM))
        .limit(1);
      return row?.guidance?.trim() || null;
    },
    /*
     * One save, one row on the trail, in the same transaction: the guidance either side and how it
     * was read, so "who told the reviewer this, and in what words" has an answer for as long as the
     * trail is kept. The table only holds the words in force now.
     */
    async setReviewerGuidance(by, change) {
      const after = change.text?.trim() || null;
      return database.transaction(async (tx) => {
        const [current] = await tx
          .select({ guidance: approvalTeamSettings.reviewerGuidance })
          .from(approvalTeamSettings)
          .where(eq(approvalTeamSettings.id, TEAM))
          .limit(1);
        const before = current?.guidance?.trim() || null;
        await tx
          .insert(approvalTeamSettings)
          .values({ id: TEAM, reviewerGuidance: after, updatedBy: by })
          .onConflictDoUpdate({
            target: approvalTeamSettings.id,
            set: {
              reviewerGuidance: after,
              updatedBy: by,
              updatedAt: sql`now()`,
            },
          });
        await recordAuditEvent(createAuditStore(tx as unknown as Database), {
          eventType: "approval.guidance_changed",
          targetType: "approval_settings",
          targetId: TEAM,
          actorUserId: by,
          payload: {
            ...(change.actor ? { actor: change.actor } : {}),
            change: after === null ? "removed" : "saved",
            before,
            after,
            ...(after !== null && change.reading
              ? { reading: change.reading }
              : {}),
          },
        });
        return after;
      });
    },
    async updateRule(owner, id, input) {
      const [row] = await database
        .update(approvalRules)
        .set(input)
        .where(
          and(
            eq(approvalRules.ownerUserId, owner),
            eq(approvalRules.id, id),
            isNull(approvalRules.revokedAt),
          ),
        )
        .returning();
      if (!row) throw new ApprovalNotFoundError();
      await recordAuditEvent(audit, {
        eventType: "approval.rule_changed",
        targetType: "approval_rule",
        targetId: id,
        actorUserId: owner,
        payload: { change: "updated", layer: "personal", changed: input },
      });
      return row;
    },
    async updateTeamRule(by, id, input) {
      const before = await teamRuleRows(database);
      const [row] = await database
        .update(approvalTeamRules)
        .set(input)
        .where(
          and(
            eq(approvalTeamRules.id, id),
            isNull(approvalTeamRules.revokedAt),
          ),
        )
        .returning();
      if (!row) throw new ApprovalNotFoundError();
      await recordAuditEvent(audit, {
        eventType: "approval.rule_changed",
        targetType: "approval_rule",
        targetId: id,
        actorUserId: by,
        payload: {
          change: "updated",
          layer: "team",
          changed: input,
          before,
          after: await teamRuleRows(database),
        },
      });
      return row;
    },
    async revokeTeamRule(by, id) {
      const before = await teamRuleRows(database);
      const rows = await database
        .update(approvalTeamRules)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(approvalTeamRules.id, id),
            isNull(approvalTeamRules.revokedAt),
          ),
        )
        .returning({ id: approvalTeamRules.id });
      if (!rows.length) throw new ApprovalNotFoundError();
      await recordAuditEvent(audit, {
        eventType: "approval.rule_changed",
        targetType: "approval_rule",
        targetId: id,
        actorUserId: by,
        payload: {
          change: "revoked",
          layer: "team",
          before,
          after: await teamRuleRows(database),
        },
      });
    },
    async findEquivalent(input) {
      const [row] = await database
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, input.ownerUserId),
            sql`${approvalRequests.action}->>'threadId' = ${input.threadId}`,
            sql`${approvalRequests.action}->>'equivalence' = ${input.equivalence}`,
            sql`${approvalRequests.toolCallId} <> ${input.excludeToolCallId}`,
          ),
        )
        .orderBy(desc(approvalRequests.createdAt))
        .limit(1);
      return row;
    },
    async withdrawPending(owner, reason, match, options = {}) {
      const pending = await database
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, owner),
            eq(approvalRequests.status, "pending"),
          ),
        );
      const withdrawn: string[] = [];
      for (const request of pending.filter((row) => match(row.action))) {
        const done = await database.transaction(async (tx) => {
          await lockTaskForPayload(tx, { threadId: request.action.threadId });
          const rows = await tx
            .update(approvalRequests)
            .set({
              status: "denied",
              result: { content: reason, error: reason },
              decidedAt: sql`now()`,
            })
            .where(
              and(
                eq(approvalRequests.ownerUserId, owner),
                eq(approvalRequests.id, request.id),
                eq(approvalRequests.status, "pending"),
              ),
            )
            .returning({ id: approvalRequests.id });
          if (!rows.length) return false;
          if (options.resume === false) return true;
          // The waiting conversation resumes with the reason as its result; nothing is executed.
          await tx
            .insert(workItems)
            .values({
              kind: "approval.resume",
              key: request.id,
              payload: { ownerUserId: owner, approvalId: request.id },
            })
            .onConflictDoNothing();
          await tx.execute(
            sql`select pg_notify('openbot_work_offered', 'approval.resume')`,
          );
          return true;
        });
        if (!done) continue;
        withdrawn.push(request.id);
        await recordAuditEvent(audit, {
          eventType: "approval.withdrawn",
          targetType: "approval",
          targetId: request.id,
          actorUserId: owner,
          payload: {
            bot: request.action.botId,
            tool: request.action.toolRef,
            reason,
          },
        });
      }
      return withdrawn;
    },
    async conversationGrants(owner, threadId) {
      return database
        .select()
        .from(approvalConversationGrants)
        .where(
          and(
            eq(approvalConversationGrants.ownerUserId, owner),
            eq(approvalConversationGrants.threadId, threadId),
            grantInForce(),
          ),
        );
    },
    async allConversationGrants(owner) {
      return database
        .select()
        .from(approvalConversationGrants)
        .where(
          and(
            eq(approvalConversationGrants.ownerUserId, owner),
            grantInForce(),
          ),
        )
        .orderBy(desc(approvalConversationGrants.createdAt))
        .limit(100);
    },
    async reviewerCheck(owner, threadId, signature) {
      const [row] = await database
        .select()
        .from(approvalReviewerChecks)
        .where(
          and(
            eq(approvalReviewerChecks.ownerUserId, owner),
            eq(approvalReviewerChecks.threadId, threadId),
            eq(approvalReviewerChecks.signature, signature),
            isNull(approvalReviewerChecks.revokedAt),
            gte(
              approvalReviewerChecks.lastUsedAt,
              sql`now() - interval '24 hours'`,
            ),
          ),
        )
        .limit(1);
      if (!row) return undefined;
      await database
        .update(approvalReviewerChecks)
        .set({ lastUsedAt: sql`now()` })
        .where(eq(approvalReviewerChecks.id, row.id));
      return row;
    },
    async saveReviewerCheck(input) {
      await database
        .insert(approvalReviewerChecks)
        .values({ id: crypto.randomUUID(), ...input })
        .onConflictDoUpdate({
          target: [
            approvalReviewerChecks.ownerUserId,
            approvalReviewerChecks.threadId,
            approvalReviewerChecks.signature,
          ],
          set: {
            botId: input.botId,
            toolRef: input.toolRef,
            effect: input.effect,
            scope: input.scope,
            kind: input.kind,
            label: input.label,
            lastUsedAt: sql`now()`,
            revokedAt: null,
          },
        });
    },
    async allReviewerChecks(owner) {
      return database
        .select()
        .from(approvalReviewerChecks)
        .where(
          and(
            eq(approvalReviewerChecks.ownerUserId, owner),
            isNull(approvalReviewerChecks.revokedAt),
            gte(
              approvalReviewerChecks.lastUsedAt,
              sql`now() - interval '24 hours'`,
            ),
          ),
        )
        .orderBy(desc(approvalReviewerChecks.lastUsedAt))
        .limit(100);
    },
    async clearReviewerChecks(owner) {
      await database
        .update(approvalReviewerChecks)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(approvalReviewerChecks.ownerUserId, owner),
            isNull(approvalReviewerChecks.revokedAt),
          ),
        );
    },
    async revokeConversationGrant(owner, id) {
      const [row] = await database
        .update(approvalConversationGrants)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(approvalConversationGrants.ownerUserId, owner),
            eq(approvalConversationGrants.id, id),
            isNull(approvalConversationGrants.revokedAt),
          ),
        )
        .returning();
      if (row) {
        await recordAuditEvent(audit, {
          eventType: "approval.rule_changed",
          targetType: "approval_rule",
          targetId: id,
          actorUserId: owner,
          payload: {
            change: "revoked",
            layer: "conversation",
            rule: {
              botId: row.botId,
              toolRef: row.toolRef,
              effect: row.effect,
              scope: row.scope,
              ...(row.kind ? { kind: row.kind } : {}),
            },
            threadId: row.threadId,
          },
        });
        return;
      }
      // The id may be a reviewer check: the screen lists both under "Permitido nesta conversa".
      const [check] = await database
        .update(approvalReviewerChecks)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(approvalReviewerChecks.ownerUserId, owner),
            eq(approvalReviewerChecks.id, id),
            isNull(approvalReviewerChecks.revokedAt),
          ),
        )
        .returning();
      if (!check) throw new ApprovalNotFoundError();
      await recordAuditEvent(audit, {
        eventType: "approval.rule_changed",
        targetType: "approval_rule",
        targetId: id,
        actorUserId: owner,
        payload: {
          change: "revoked",
          layer: "conversation",
          rule: {
            botId: check.botId,
            toolRef: check.toolRef,
            effect: check.effect,
            scope: check.scope,
            ...(check.kind ? { kind: check.kind } : {}),
          },
          threadId: check.threadId,
        },
      });
    },
    async recordDecision(input) {
      await recordAuditEvent(audit, {
        eventType: "approval.evaluated",
        targetType: "approval",
        targetId: input.toolRef,
        actorUserId: input.ownerUserId,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: {
          decidedBy: "policy",
          bot: input.botId,
          tool: input.toolRef,
          effect: input.effect,
          scope: input.scope,
          ...targetSubject(input.target),
          outcome: input.outcome,
          ...(input.call ? { call: input.call } : {}),
        },
      });
    },
  };
}
