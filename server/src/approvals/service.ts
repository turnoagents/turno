import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  ALREADY_WAITING,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  NOT_DONE,
  notCarriedOut,
  notDoneOnRecheck,
  OUTCOME_UNKNOWN,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
} from "@openbot/shared/approval-outcomes";
import { productName } from "@openbot/shared/product-name";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import {
  currentRunOrigin,
  externalApprovalReason,
  inheritRunOrigin,
  withRunOrigin,
} from "../agents/run-origin";
import { PERSON_INITIATOR } from "../audit";
import {
  detectEditableDraft,
  draftContentHash,
  extractEditableDraftFields,
  formatDraftForLearning,
  formatEditedDraftResult,
  hasPrivateDraftValue,
  patchEditableDraftArgs,
  validateEditedDraftContent,
} from "./editable-draft";
import {
  decideAction,
  effectiveHostCommandPolicy,
  KIND_PHRASES,
  type ReviewModel,
  ruleMatches,
} from "./policy";
import type { ApprovalQuestions } from "./questions";
import type { Decider } from "./self-approval";
import {
  ACTION_KINDS,
  APPROVAL_DECISIONS,
  type ApprovalAction,
  ApprovalAlreadyAnsweredError,
  type ApprovalCandidate,
  ApprovalConflictError,
  type ApprovalContinuation,
  type ApprovalConversationGrant,
  type ApprovalDecision,
  type ApprovalDraftEdit,
  type ApprovalFloor,
  type ApprovalLeft,
  type ApprovalMode,
  type ApprovalPermit,
  type ApprovalPolicyOutcome,
  type ApprovalPreferences,
  type ApprovalRecord,
  ApprovalRefusedError,
  type ApprovalReviewerCheck,
  type ApprovalRule,
  type ApprovalRuleAuthoring,
  type ApprovalRuleInput,
  type ApprovalStore,
  type ApprovalTeamSettings,
  ApprovalValidationError,
  approvalAction,
  approvalPreview,
  currentApprovalContext,
  type HostCommandPolicy,
  parseApprovalContinuation,
  withApprovalContext,
} from "./types";

// The sentences a Bot is told about a step it did not carry out live with their person-facing
// versions (shared/approval-outcomes.ts), so the app translates exactly what is sent here.
export {
  ALREADY_WAITING,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
};
/** Why a change in a check-in task waits for the person, on its card where they decide it. */
export const TASK_ASKS =
  "Tasks started from a check-in ask before every change.";

/**
 * The floors no mode relaxes (#627): the rows Configurações › Aprovações lists under "Sempre
 * pede, em qualquer modo". They are facts about the gate, not settings; the team's locked rules
 * and the kinds the admin closed are added beside them by `floors` below.
 */
const BUILT_IN_FLOORS: readonly ApprovalFloor[] = [
  {
    id: "delete_for_good",
    title: "Deleting for good",
    description: "Deleting something that cannot be undone asks in every mode.",
    behaviour: "ask",
    locked: true,
    source: "built_in",
  },
  {
    id: "outside_granted_folder",
    title: "Outside the granted folder",
    description:
      "In Manual, a command that reaches outside the folder you granted asks. In Auto, the computer's protection blocks it and the agent asks only when it needs to leave. Full access does not ask.",
    behaviour: "ask",
    locked: true,
    source: "built_in",
  },
  {
    id: "send_or_post",
    title: "Sending and publishing",
    description: "Sending, sharing or publishing something asks in every mode.",
    behaviour: "ask",
    locked: true,
    source: "built_in",
  },
  {
    id: "payment",
    title: "Paying",
    description: "Paying, buying or moving money asks in every mode.",
    behaviour: "ask",
    locked: true,
    source: "built_in",
  },
  {
    id: "credentials",
    title: "Your password",
    description:
      "A password or sign-in code typed on a website is yours to do.",
    behaviour: "ask",
    locked: true,
    source: "built_in",
  },
  {
    id: "git_hooks_config",
    title: "Git hooks and config",
    description:
      "The agent never writes .git/hooks or core.hooksPath; they run code on your computer.",
    behaviour: "deny",
    locked: true,
    source: "built_in",
  },
];

/** Snapshot ids and element refs change on every page read; the action they point at does not. */
const VOLATILE = new Set(["snapshotId", "ref", "toolCallId", "signal"]);
function stable(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.map((entry) => stable(entry, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !VOLATILE.has(key))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, stable(entry, depth + 1)]),
  );
}
export function equivalenceOf(candidate: ApprovalCandidate): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        candidate.actorId,
        candidate.botId,
        candidate.toolRef,
        candidate.effect,
        candidate.scope,
        // Both: a connector, host or hand-off target names the tool, not the call, so the target
        // alone made every later call to that tool "the same" as one the person declined.
        stable(candidate.target),
        stable(candidate.args),
        // Which mailbox: a denial of a send from one account says nothing about another.
        ...(candidate.account ? [candidate.account] : []),
      ]),
    )
    .digest("hex");
}
/** The call a verdict is about, for the trail, so its request pairs with it (see `recordDecision`). */
const callOf = (continuation: ApprovalContinuation | undefined) =>
  continuation?.runId && continuation.toolCallId
    ? {
        call: {
          runId: continuation.runId,
          toolCallId: continuation.toolCallId,
        },
      }
    : {};
const userTurnsOf = (continuation: ApprovalContinuation | undefined) =>
  (continuation?.messages ?? []).filter((message) => message.role === "user")
    .length;

const executionAuthority = new AsyncLocalStorage<{
  approvalId: string;
  digest: string;
  owner: string;
}>();
/**
 * Who decided the approval whose action is being carried out right now. A vertical uses it to
 * record the decider rather than the requester. Undefined outside that execution: a direct tool
 * call has no decision to name, and the record says null instead of guessing.
 */
export function approvalDecidedBy(): string | undefined {
  return executionAuthority.getStore()?.owner;
}
const validationProbe = new AsyncLocalStorage<{ action?: ApprovalAction }>();
/**
 * Whether this call is an approved action's re-check, which only asks the gate what it would decide.
 * Anything with a side effect of its own (spending a one-time consent) must wait for the real run.
 */
export const isApprovalRecheck = () => validationProbe.getStore() !== undefined;
class ApprovalValidated extends HeadlessToolSuspension {
  constructor() {
    super("The action was checked before execution.", {
      kind: "approval_validation",
    });
  }
}
export type ApprovalResumeDependencies = {
  /**
   * Whether the deployment still lets this Bot run for this person (Use Bots, the model allowlist).
   * Asked before anything else, so a refused action is never carried out, and final: the Bot cannot
   * answer the result either, so the request ends with the refusal saved and no continuation.
   */
  refusal?(action: ApprovalAction): Promise<string | null>;
  /** Resolve the target again and recheck current policy/grants; never trust approval as authority. */
  validate(action: ApprovalAction): Promise<ApprovalAction>;
  execute(action: ApprovalAction): Promise<unknown>;
  /** Persist this deterministic tool result and resume its canonical conversation. */
  continue(input: {
    approvalId: string;
    messageId: string;
    continuation: ApprovalContinuation;
    result: { content: string; error?: string };
  }): Promise<void>;
};
export type ApprovalService = ReturnType<typeof createApprovalService>;

const MODE_RANK: Record<ApprovalMode, number> = {
  manual: 0,
  auto: 1,
  full: 2,
};

/** The team cap: a member's per-agent mode may never be more permissive than the admin allows. */
function capMode(wanted: ApprovalMode, cap: ApprovalMode): ApprovalMode {
  return MODE_RANK[wanted] <= MODE_RANK[cap] ? wanted : cap;
}

export function createApprovalService(
  store: ApprovalStore,
  questions?: ApprovalQuestions,
  frontend?: (
    ownerUserId: string,
    botId: string,
    snapshot: ApprovalContinuation,
  ) => Promise<unknown>,
  options: {
    /** The deployment's configured model, for auto-review and pre-approval checks. */
    review?: ReviewModel;
    /** Optional per-conversation Full Access request service (#744). */
    fullAccess?: import("./full-access-requests").FullAccessRequestService;
    /**
     * Told when the person answers an approval, as evidence for a proposed skill (`LEARN-LOOP`).
     *
     * Optional, and it never throws into the decision: an approval that was answered is answered
     * whether or not the evidence could be written.
     */
    onDecided?: (input: {
      ownerUserId: string;
      botId: string;
      threadId: string;
      runId: string;
      toolRef: string;
      decision: "allow" | "deny" | "handled";
    }) => Promise<unknown>;
    /**
     * Told after an edited email or message draft is actually sent (#800). Never blocks or throws.
     */
    onDraftSent?: (input: {
      ownerUserId: string;
      agentId?: string | null;
      draftType: "email" | "message";
      agentDraft: string;
      humanFinal: string;
    }) => Promise<unknown>;
  } = {},
) {
  function triggerDraftLearning(action: ApprovalAction) {
    const edit = action.draftEdit;
    if (!edit?.changed || !options.onDraftSent) return;
    void options
      .onDraftSent({
        ownerUserId: action.actorId,
        agentId: action.botId,
        draftType: edit.kind,
        agentDraft: formatDraftForLearning({
          kind: edit.kind,
          subject: edit.originalSubject,
          body: edit.originalBody,
        }),
        humanFinal: formatDraftForLearning({
          kind: edit.kind,
          subject: edit.finalSubject,
          body: edit.finalBody,
        }),
      })
      .catch(() => undefined);
  }
  /**
   * A personal "allow" rule closes the requests it now covers that were only waiting on the person's
   * default or their own rules. Safety hand-offs, team rules and auto-review stops are left alone.
   */
  async function withdrawAllowed(ownerUserId: string, rule: ApprovalRule) {
    if (rule.behaviour !== "allow" || !store.policy) return;
    await store.policy.withdrawPending(
      ownerUserId,
      WITHDRAWN_RULE_ALLOWS,
      (action) =>
        action.runOrigin !== "external" &&
        (!action.policy ||
          action.policy.source === "default" ||
          action.policy.source === "personal_rule") &&
        ruleMatches(rule, action),
    );
  }
  /** Safety, rules, auto-review and the person's default, settled once per action and audited. */
  async function evaluate(
    candidate: ApprovalCandidate,
  ): Promise<ApprovalPolicyOutcome | undefined> {
    const policy = store.policy;
    if (!policy) return undefined;
    const [preferences, team, teamRules, personal, guidance] =
      await Promise.all([
        policy.preferences(candidate.actorId),
        policy.teamSettings(),
        policy.teamRules(),
        store.rules(candidate.actorId),
        // The admin's guidance for auto-review, which the reviewer reads below the built-in rules.
        policy.reviewerGuidance?.() ?? null,
      ]);
    const continuation = candidate.continuation ?? currentApprovalContext();
    // Only this conversation's answers: one given in another conversation never reaches this one.
    const conversation =
      continuation?.threadId && policy.conversationGrants
        ? await policy.conversationGrants(
            candidate.actorId,
            continuation.threadId,
          )
        : [];
    const baseWantedMode =
      preferences.agentModes?.[candidate.botId] ?? preferences.mode;
    const fullAccessGranted = Boolean(
      options.fullAccess?.isConversationFullAccessActive({
        ownerUserId: candidate.actorId,
        threadId: continuation?.threadId ?? null,
        botId: candidate.botId,
        modeCap: team.modeCap ?? "full",
      }),
    );
    const wantedMode = options.fullAccess
      ? options.fullAccess.effectiveModeFor({
          ownerUserId: candidate.actorId,
          threadId: continuation?.threadId ?? null,
          botId: candidate.botId,
          baseMode: baseWantedMode,
          modeCap: team.modeCap ?? "full",
        })
      : baseWantedMode;
    const mode = capMode(wantedMode, team.modeCap ?? "full");
    const outcome = await decideAction({
      candidate,
      messages: continuation?.messages,
      team: teamRules,
      personal,
      conversation,
      actionKinds: team.actionKinds,
      customRulesEnabled: team.customRulesEnabled,
      mode,
      fullAccessGranted,
      // A team that enforces auto-review keeps it in Manual too; otherwise only Auto reviews.
      autoReview: mode === "auto" || team.enforceAutoReview,
      askBeforeChanges: mode === "manual",
      ...(options.review ? { model: options.review } : {}),
      ...(guidance ? { guidance } : {}),
      ...(continuation?.threadId && policy.reviewerCheck
        ? {
            reviewerCheck: async (check: {
              signature: string;
              label: string;
            }) =>
              Boolean(
                await policy.reviewerCheck?.(
                  candidate.actorId,
                  continuation.threadId as string,
                  check.signature,
                ),
              ),
          }
        : {}),
    });
    /*
     * Only the reviewer's "ok" is remembered (#627 r3). A question or a hand-off is never a cache
     * entry, and a cache hit itself has no `review` (the lookup already refreshed its last use).
     */
    if (
      outcome.behaviour === "allow" &&
      outcome.review?.verdict === "proceed" &&
      outcome.reviewerCheck &&
      continuation?.threadId &&
      policy.saveReviewerCheck
    )
      await policy
        .saveReviewerCheck({
          ownerUserId: candidate.actorId,
          threadId: continuation.threadId,
          botId: candidate.botId,
          toolRef: candidate.toolRef,
          effect: candidate.effect,
          scope: candidate.scope,
          kind: outcome.kind ?? null,
          signature: outcome.reviewerCheck.signature,
          label: outcome.reviewerCheck.label,
        })
        .catch(() => undefined);
    // An unremarkable read is not a verdict anybody asked for; everything else is on the trail.
    if (
      outcome.review ||
      outcome.behaviour !== "allow" ||
      outcome.source !== "default"
    )
      await policy.recordDecision({
        ownerUserId: candidate.actorId,
        botId: candidate.botId,
        toolRef: candidate.toolRef,
        effect: candidate.effect,
        scope: candidate.scope,
        outcome,
        target: candidate.target,
        ...(continuation?.initiator
          ? { initiator: continuation.initiator }
          : {}),
        ...callOf(continuation),
      });
    return outcome;
  }
  return {
    store,
    /**
     * The reviewer model the gate asks, so a replay of auto-review over past requests asks the very
     * same one (./reviewer-guidance.ts). Absent where none is configured, and then the gate fails closed.
     */
    reviewer: options.review,
    async frontendAction(ownerUserId: string, botId: string, input: unknown) {
      if (!frontend)
        throw new ApprovalRefusedError(
          "Computer approvals are unavailable in this deployment.",
        );
      const snapshot = parseApprovalContinuation(input);
      snapshot.initiator = PERSON_INITIATOR;
      if (!snapshot.toolName.startsWith("computer_"))
        throw new ApprovalRefusedError(
          "That tool cannot be called through this computer request.",
        );
      const call = snapshot.messages
        .flatMap((message) =>
          message.role === "assistant" ? (message.toolCalls ?? []) : [],
        )
        .find((call) => call.id === snapshot.toolCallId);
      if (
        !call ||
        call.function.name !== snapshot.toolName ||
        !isDeepStrictEqual(
          JSON.parse(call.function.arguments),
          snapshot.args,
        ) ||
        snapshot.messages.some(
          (message) =>
            message.role === "tool" && message.toolCallId === call.id,
        )
      )
        throw new ApprovalRefusedError(
          "The action does not match an unanswered tool call in this conversation.",
        );
      return withApprovalContext(snapshot, () =>
        frontend(ownerUserId, botId, snapshot),
      );
    },
    async validateReentry(
      action: ApprovalAction,
      execute: () => Promise<unknown>,
    ): Promise<ApprovalAction> {
      const continuation = parseApprovalContinuation(action.continuation);
      const probe: { action?: ApprovalAction } = {};
      try {
        await withApprovalContext(continuation, () =>
          validationProbe.run(probe, execute),
        );
      } catch (error) {
        if (!(error instanceof ApprovalValidated)) throw error;
      }
      if (!probe.action)
        throw new ApprovalRefusedError(
          "That action is no longer available for approval.",
        );
      return probe.action;
    },
    async gate(
      rawCandidate: ApprovalCandidate,
    ): Promise<ApprovalPermit | undefined> {
      const effectiveOrigin = inheritRunOrigin(
        currentRunOrigin(),
        rawCandidate.runOrigin
          ? {
              origin: rawCandidate.runOrigin,
              ...(rawCandidate.runOriginChannel
                ? { channel: rawCandidate.runOriginChannel }
                : {}),
            }
          : undefined,
      );
      const candidate: ApprovalCandidate =
        effectiveOrigin.origin === "external"
          ? {
              ...rawCandidate,
              runOrigin: "external",
              ...(effectiveOrigin.channel
                ? { runOriginChannel: effectiveOrigin.channel }
                : {}),
            }
          : rawCandidate;
      const probe = validationProbe.getStore();
      if (probe) {
        probe.action = approvalAction(candidate);
        throw new ApprovalValidated();
      }
      // The approved action itself, being executed by `resume`. Decided already; never re-asked.
      const authority = executionAuthority.getStore();
      if (authority) {
        const approved = approvalAction(candidate);
        if (
          authority.owner === approved.actorId &&
          authority.digest === approved.actionDigest
        )
          return;
      }
      /*
       * The person's own earlier answer in this conversation comes first, before any policy that
       * might now allow the action: a declined action and its equivalents are not tried again until
       * the person has spoken since, and an action already waiting is not asked about twice.
       */
      const policy = store.policy;
      const continuation = candidate.continuation ?? currentApprovalContext();
      /*
       * A TASK STARTED FROM A CHECK-IN ASKS BEFORE EVERYTHING BUT A TRUSTED READ, whatever the
       * person's own switch or rules would allow: the work came from something a Bot noticed, not
       * something the person wrote out, so they see each step before it happens. The one thing it
       * does unasked is read an app the person connected with their own account, with a tool a
       * reviewed read list names (`ownConnectionRead`). A tool only labelled a read, by its server or
       * a broker, asks; so does a read chat would run freely (a page, a search on the deployment's
       * key). A stricter answer (a hand-off, a refusal) still stands.
       */
      const inTask =
        continuation?.threadId !== undefined &&
        (await store.asksEveryChange?.(
          candidate.actorId,
          continuation.threadId,
        )) === true;
      const trustedRead = inTask && candidate.ownConnectionRead === true;
      const taskAsks = inTask && !trustedRead;
      const equivalence =
        policy &&
        (candidate.effect !== "read" || taskAsks) &&
        continuation?.threadId
          ? equivalenceOf(candidate)
          : undefined;
      const userTurns = userTurnsOf(continuation);
      if (policy && equivalence && continuation) {
        const prior = await policy.findEquivalent({
          ownerUserId: candidate.actorId,
          threadId: continuation.threadId,
          equivalence,
          excludeToolCallId: continuation.toolCallId,
        });
        if (prior?.status === "pending")
          throw new ApprovalRefusedError(ALREADY_WAITING);
        if (
          prior?.decision === "deny" &&
          (prior.action.userTurns ?? 0) >= userTurns
        ) {
          await policy.recordDecision({
            ownerUserId: candidate.actorId,
            botId: candidate.botId,
            toolRef: candidate.toolRef,
            effect: candidate.effect,
            scope: candidate.scope,
            outcome: {
              behaviour: "deny",
              source: "person_declined",
              reason: DECLINED_BY_PERSON,
            },
            target: candidate.target,
            ...(continuation.initiator
              ? { initiator: continuation.initiator }
              : {}),
            ...callOf(continuation),
          });
          throw new ApprovalRefusedError(DECLINED_BY_PERSON);
        }
      }
      /*
       * A trusted read in a task is judged as the read it is, the way a check-in judges it: the
       * person's and the team's rules about reads still apply, and the switch that asks before
       * changes does not, though chat classifies the tool as a change.
       */
      const evaluated = await evaluate(
        trustedRead ? { ...candidate, effect: "read" } : candidate,
      );
      /*
       * EVERY ASK IN A TASK IS THE TASK'S, whichever layer would have asked anyway. An ask the
       * person's own switch or rule raised would otherwise keep `default` or `personal_rule`, and
       * those are exactly what "Always allow here", turning the switch off and saving an allow rule
       * answer: the card would offer a rule the next task ignores, and the switch or the rule would
       * withdraw what the task is waiting on. Only a stricter answer, a hand-off or a refusal,
       * keeps its own source.
       */
      const externalFallback: ApprovalPolicyOutcome | undefined =
        !evaluated &&
        candidate.runOrigin === "external" &&
        candidate.effect !== "read"
          ? {
              behaviour: "ask",
              source: "external_origin",
              reason: externalApprovalReason(candidate.runOriginChannel),
              reasonCode: "external_origin",
              closed: true,
              conversationGrant: false,
            }
          : undefined;
      const outcome: ApprovalPolicyOutcome | undefined =
        taskAsks &&
        evaluated?.behaviour !== "hand_off" &&
        evaluated?.behaviour !== "deny"
          ? {
              behaviour: "ask",
              source: "task",
              reason: TASK_ASKS,
              ...(evaluated?.review ? { review: evaluated.review } : {}),
            }
          : (evaluated ?? externalFallback);
      if (outcome) {
        if (outcome.behaviour === "allow") return;
      } else if (
        candidate.effect === "read" ||
        trustedRead ||
        !(await store.enabled(candidate.actorId))
      )
        return;
      const { ownConnectionRead: _trust, ...asked } = candidate;
      const action: ApprovalAction = {
        ...approvalAction(asked),
        ...(outcome ? { policy: outcome } : {}),
        ...(equivalence ? { equivalence, userTurns } : {}),
      };
      const request = await store.open(action);
      if (request.decision === "handled")
        return { replay: HANDLED_BY_PERSON, complete: async () => undefined };
      if (request.result) {
        if (request.result.error)
          throw new ApprovalAlreadyAnsweredError(request.result.error);
        let replay: unknown;
        try {
          replay = JSON.parse(request.result.content);
        } catch {
          replay = request.result.content;
        }
        return { replay, complete: async () => undefined };
      }
      if (request.status === "denied")
        throw new ApprovalAlreadyAnsweredError(DECLINED_BY_PERSON);
      if (
        request.status === "approved" &&
        (await store.consume(action.actorId, request.id, action.actionDigest))
      )
        return {
          // The request's owner is the person the decision route admits, so this is the decider.
          decidedBy: request.ownerUserId,
          complete: async (output) => {
            const content =
              typeof output === "string" ? output : JSON.stringify(output);
            if (content === undefined)
              throw new ApprovalRefusedError(
                "The approved action returned no result.",
              );
            const finalContent = request.action.draftEdit
              ? formatEditedDraftResult(content, request.action.draftEdit)
              : content;
            await store.saveResult(action.actorId, request.id, {
              content: finalContent,
            });
            await store.finish(action.actorId, request.id);
            if (request.action.draftEdit) triggerDraftLearning(request.action);
          },
        };
      if (request.status !== "pending")
        throw new ApprovalAlreadyAnsweredError(
          "This approval has already been used or revoked. The action was not repeated.",
        );
      const handOff = request.action.policy?.behaviour === "hand_off";
      throw new HeadlessToolSuspension(
        handOff
          ? `This needs you: ${request.action.policy?.reason} Do it yourself, then mark it done on the Bot's page in Turno.`
          : "This action is waiting for your approval.",
        {
          kind: "approval",
          approvalId: request.id,
          requestId: request.id,
          alwaysAsks: request.action.requiresApproval === true,
          ...(handOff ? { handoff: true } : {}),
          continuation: action.continuation,
        },
      );
    },
    /**
     * Full editable text for a pending email or message approval (#800). Never truncates like
     * `approvalPreview`, and refuses non-editable actions or drafts containing private values.
     */
    async getDraft(ownerUserId: string, id: string) {
      const request = await store.get(ownerUserId, id);
      if (request.status !== "pending")
        throw new ApprovalConflictError(
          "This request is no longer pending.",
          "not_pending",
        );
      const spec = detectEditableDraft(request.action);
      if (!spec)
        throw new ApprovalConflictError(
          "This action cannot be edited before sending.",
          "not_editable",
        );
      const fields = extractEditableDraftFields(request.action.args, spec);
      if (
        hasPrivateDraftValue(fields.body) ||
        (fields.subject !== undefined && hasPrivateDraftValue(fields.subject))
      )
        throw new ApprovalConflictError(
          "This draft contains a private value and cannot be edited.",
          "has_private_value",
        );
      return {
        kind: spec.kind,
        recipient: spec.recipient,
        ...(spec.subjectKey ? { subject: fields.subject ?? "" } : {}),
        body: fields.body,
        revision: request.action.actionDigest,
      };
    },
    async decide(
      ownerUserId: string,
      id: string,
      decision: ApprovalDecision,
      decider?: Decider,
      decideOptions?: {
        edited?: { subject?: string; body: string };
        revision?: string;
      },
    ) {
      if (!(APPROVAL_DECISIONS as readonly string[]).includes(decision))
        throw new ApprovalRefusedError(
          "Choose allow once, allow for this conversation, always allow, deny, or done.",
        );
      /*
       * FOUR EYES IS NOT WIRED YET (Atlas review, #123). Every approval row today is a Bot's request
       * (`botId` is required), made in a person's own conversation, and `action.actorId` is that
       * person: refusing "the requester" here refused every member approving their own Bot, the one
       * case approvals exist for. `selfApprovalRefusal` stays, tested, for the day a person can file a
       * request for somebody else to approve; it is called from there, not from every decision.
       */
      void decider;
      let decided: ApprovalRecord;
      if (decideOptions?.edited !== undefined) {
        if (decision !== "allow_once")
          throw new ApprovalValidationError(
            "Edited drafts can only be allowed once.",
            "edit_requires_allow_once",
          );
        const request = await store.get(ownerUserId, id);
        if (request.status !== "pending")
          throw new ApprovalConflictError(
            "This request was already decided.",
            "already_decided",
          );
        if (
          !decideOptions.revision ||
          decideOptions.revision !== request.action.actionDigest
        )
          throw new ApprovalConflictError(
            "The draft has changed. Reload and try again.",
            "revision_mismatch",
          );
        const spec = detectEditableDraft(request.action);
        if (!spec)
          throw new ApprovalConflictError(
            "This action cannot be edited before sending.",
            "not_editable",
          );
        const original = extractEditableDraftFields(request.action.args, spec);
        if (
          hasPrivateDraftValue(original.body) ||
          (original.subject !== undefined &&
            hasPrivateDraftValue(original.subject))
        )
          throw new ApprovalConflictError(
            "This draft contains a private value and cannot be edited.",
            "has_private_value",
          );
        const validationError = validateEditedDraftContent(
          spec,
          decideOptions.edited,
        );
        if (validationError)
          throw new ApprovalValidationError(
            validationError.message,
            validationError.code,
          );
        const patchedArgs = patchEditableDraftArgs(
          request.action.args,
          spec,
          decideOptions.edited,
        );
        const patchedContinuation = request.action.continuation
          ? { ...request.action.continuation, args: patchedArgs }
          : undefined;
        const finalSubject = spec.subjectKey
          ? (decideOptions.edited.subject ?? original.subject ?? "")
          : undefined;
        const beforeHash = draftContentHash({
          subject: original.subject,
          body: original.body,
        });
        const afterHash = draftContentHash({
          subject: finalSubject,
          body: decideOptions.edited.body,
        });
        const changed = beforeHash !== afterHash;
        const draftEdit: ApprovalDraftEdit = {
          editedBy: ownerUserId,
          originalDigest: request.action.actionDigest,
          kind: spec.kind,
          ...(spec.subjectKey
            ? {
                originalSubject: original.subject ?? "",
                finalSubject: finalSubject ?? "",
              }
            : {}),
          originalBody: original.body,
          finalBody: decideOptions.edited.body,
          beforeHash,
          afterHash,
          editedAt: new Date().toISOString(),
          changed,
        };
        const editedBase = approvalAction({
          ...request.action,
          args: patchedArgs,
          ...(patchedContinuation ? { continuation: patchedContinuation } : {}),
        });
        const editedAction: ApprovalAction = {
          ...request.action,
          ...editedBase,
          args: patchedArgs,
          ...(patchedContinuation ? { continuation: patchedContinuation } : {}),
          draftEdit,
        };
        const rechecked = await evaluate(editedAction);
        if (
          rechecked &&
          (rechecked.behaviour === "deny" || rechecked.behaviour === "hand_off")
        )
          throw new ApprovalValidationError(
            rechecked.reason,
            rechecked.reasonCode ?? rechecked.behaviour,
          );
        if (rechecked) editedAction.policy = rechecked;
        decided = await store.decide(ownerUserId, id, decision, {
          expectedRevision: decideOptions.revision,
          updatedAction: editedAction,
          draftEditAudit: {
            editedBy: ownerUserId,
            beforeHash,
            afterHash,
          },
        });
      } else {
        decided =
          decideOptions?.revision !== undefined
            ? await store.decide(ownerUserId, id, decision, {
                expectedRevision: decideOptions.revision,
              })
            : await store.decide(ownerUserId, id, decision);
      }
      /*
       * The evidence, after the decision is stored and never before: the row a person acted on is
       * the truth, and a note about it must not be able to fail the act. `store.decide` returns the
       * request it decided, which is where the run and the tool come from.
       */
      if (options.onDecided && decided)
        await options
          .onDecided({
            ownerUserId,
            botId: decided.action.botId,
            threadId: decided.action.threadId,
            runId: decided.action.runId,
            toolRef: decided.action.toolRef,
            decision:
              decision === "deny"
                ? "deny"
                : decision === "handled"
                  ? "handled"
                  : "allow",
          })
          .catch(() => undefined);
      return decided;
    },
    revoke: (ownerUserId: string, id: string) => store.revoke(ownerUserId, id),
    /** Turn off one "Allow for this conversation": the next such call in it asks again. */
    async revokeConversationGrant(ownerUserId: string, id: string) {
      if (!store.policy?.revokeConversationGrant)
        throw new ApprovalRefusedError(
          "Conversation approvals are unavailable here.",
        );
      return store.policy.revokeConversationGrant(ownerUserId, id);
    },
    async answerQuestion(
      ownerUserId: string,
      id: string,
      response: string,
      options?: { inConversation?: boolean },
    ) {
      if (!questions)
        throw new ApprovalRefusedError(
          "Questions are unavailable in this deployment.",
        );
      return questions.respond(ownerUserId, id, response, options);
    },
    async dismissQuestion(ownerUserId: string, id: string) {
      if (!questions)
        throw new ApprovalRefusedError(
          "Questions are unavailable in this deployment.",
        );
      return questions.dismiss(ownerUserId, id);
    },
    async inbox(ownerUserId: string) {
      const all = await store.list(ownerUserId);
      const requests = all.filter((request) => request.status !== "blocked");
      const blocked = all.filter((request) => request.status === "blocked");
      const policy = store.policy;
      const [preferences, team, teamRules] = policy
        ? await Promise.all([
            policy.preferences(ownerUserId),
            policy.teamSettings(),
            policy.teamRules(),
          ])
        : [undefined, undefined, []];
      return {
        enabled: await store.enabled(ownerUserId),
        requests: requests.map(publicApproval),
        blocked: blocked.map(publicApproval),
        rules: await store.rules(ownerUserId),
        teamRules,
        conversationGrants: [
          ...((await policy?.allConversationGrants?.(ownerUserId)) ?? []).map(
            publicGrant,
          ),
          ...((await policy?.allReviewerChecks?.(ownerUserId)) ?? []).map(
            publicReviewerCheck,
          ),
        ],
        ...(preferences && team
          ? {
              preferences,
              team,
              hostCommands: effectiveHostCommandPolicy(
                preferences.hostCommands,
                team.hostCommandsCap,
                preferences.mode,
              ),
            }
          : {}),
        questions: (await questions?.list(ownerUserId)) ?? [],
      };
    },
    /**
     * The fixed floors, the team's locked rules and the kinds the admin closed, as Configurações ›
     * Aprovações lists them (#627). Read-only facts about the gate; no screen decides them.
     */
    async floors(_ownerUserId: string): Promise<ApprovalFloor[]> {
      const policy = store.policy;
      if (!policy) return [...BUILT_IN_FLOORS];
      const [team, teamRules] = await Promise.all([
        policy.teamSettings(),
        policy.teamRules(),
      ]);
      const rows: ApprovalFloor[] = [...BUILT_IN_FLOORS];
      for (const kind of ACTION_KINDS) {
        const set = team.actionKinds[kind];
        if (set !== "ask" && set !== "hand_off") continue;
        rows.push({
          id: `admin_${kind}`,
          title: KIND_PHRASES[kind],
          description:
            set === "ask"
              ? "Your admin set this kind to ask every time."
              : "Your admin left this kind for you to do.",
          behaviour: set === "ask" ? "ask" : "deny",
          locked: true,
          source: "admin",
        });
      }
      for (const rule of teamRules) {
        if (rule.behaviour !== "ask" && rule.behaviour !== "hand_off") continue;
        rows.push({
          id: `team_rule_${rule.id}`,
          title: `Team rule: ${rule.toolRef}`,
          description: `${rule.effect} · ${rule.scope}`,
          behaviour: rule.behaviour === "ask" ? "ask" : "deny",
          locked: true,
          source: "team_rule",
        });
      }
      return rows;
    },
    /**
     * Pending host approvals from before the desktop app reopened expire (#577). The folder grants
     * survive the restart; an approval that was waiting does not, because the turn that asked for it
     * is gone. The sentence is stored as the answer so a Bot that asks again reads why.
     */
    async expireHostApprovals(
      grantIds: readonly string[],
      before: Date,
      sentence: string,
      actorId?: string,
    ): Promise<number> {
      return (
        (await store.expireHostApprovals?.(
          grantIds,
          before,
          sentence,
          actorId,
        )) ?? 0
      );
    },
    /** Commands on this person's own computer, after the team cap: the stricter setting applies. */
    async hostCommandPolicy(ownerUserId: string): Promise<HostCommandPolicy> {
      return (await this.hostCommandPolicyDetail(ownerUserId)).policy;
    },
    /** The policy, the mode and who made it `never`, for the blocked card (#147, Atlas 16/11). */
    async hostCommandPolicyDetail(
      ownerUserId: string,
      botId?: string,
      threadId?: string,
    ): Promise<{
      policy: HostCommandPolicy;
      blockedBy: "company" | "person" | null;
      mode: ApprovalMode;
    }> {
      const policy = store.policy;
      if (!policy) return { policy: "ask", blockedBy: null, mode: "manual" };
      const [preferences, team] = await Promise.all([
        policy.preferences(ownerUserId),
        policy.teamSettings(),
      ]);
      const baseWanted =
        (botId && preferences.agentModes?.[botId]) || preferences.mode;
      const wanted =
        options.fullAccess && botId
          ? options.fullAccess.effectiveModeFor({
              ownerUserId,
              threadId: threadId ?? currentApprovalContext()?.threadId ?? null,
              botId,
              baseMode: baseWanted,
              modeCap: team.modeCap ?? "full",
            })
          : baseWanted;
      const mode = capMode(wanted, team.modeCap ?? "full");
      const effective = effectiveHostCommandPolicy(
        preferences.hostCommands,
        team.hostCommandsCap,
        mode,
      );
      return {
        policy: effective,
        mode,
        blockedBy:
          effective === "never"
            ? preferences.hostCommands === "never"
              ? "person"
              : "company"
            : null,
      };
    },
    /**
     * Record a blocked destructive host command for the conversation's "blocked" card. It is not a
     * pending request: the store writes `blocked`, and no count, inbox, reminder or sweep sees it.
     */
    async openBlocked(input: {
      candidate: ApprovalCandidate;
      blockedBy: "company" | "person";
      blockedReason: string;
    }) {
      const guard = input.candidate.hostGuard;
      if (!guard)
        throw new ApprovalRefusedError(
          "A blocked host command needs its host guard.",
        );
      const action: ApprovalAction = {
        ...approvalAction(input.candidate),
        policy: {
          behaviour: "deny",
          source: "safety",
          kind: "deleting",
          reason: input.blockedReason,
        },
        blocked: { by: input.blockedBy, reason: input.blockedReason },
        hostGuard: {
          ...guard,
          blockedBy: input.blockedBy,
          blockedReason: input.blockedReason,
        },
      };
      const request = await store.open(action);
      return { id: request.id };
    },
    async setPreferences(
      ownerUserId: string,
      input: Partial<ApprovalPreferences>,
    ) {
      if (!store.policy)
        throw new ApprovalRefusedError("Custom rules are unavailable here.");
      const before = await store.policy.preferences(ownerUserId);
      const saved = await store.policy.setPreferences(ownerUserId, input);
      // Requests that were only asked because of Manual would otherwise wait for ever.
      if (before.mode === "manual" && saved.mode === "auto")
        await store.policy.withdrawPending(
          ownerUserId,
          WITHDRAWN_APPROVALS_OFF,
          (action) => !action.policy || action.policy.source === "default",
        );
      // A reviewer check belongs to Auto; Manual asks the first time again (#627 r3).
      if (saved.mode === "manual")
        await store.policy.clearReviewerChecks?.(ownerUserId);
      return saved;
    },
    async createRule(ownerUserId: string, input: ApprovalRuleInput) {
      const policy = store.policy;
      if (!policy)
        throw new ApprovalRefusedError("Custom rules are unavailable here.");
      if (!(await policy.teamSettings()).customRulesEnabled)
        throw new ApprovalRefusedError(
          "Your workspace has switched custom rules off, so personal rules cannot be edited.",
        );
      const rule = await policy.createRule(ownerUserId, input);
      await withdrawAllowed(ownerUserId, rule);
      return rule;
    },
    async updateRule(
      ownerUserId: string,
      id: string,
      input: Partial<ApprovalRuleInput>,
    ) {
      const policy = store.policy;
      if (!policy)
        throw new ApprovalRefusedError("Custom rules are unavailable here.");
      if (!(await policy.teamSettings()).customRulesEnabled)
        throw new ApprovalRefusedError(
          "Your workspace has switched custom rules off, so personal rules cannot be edited.",
        );
      const rule = await policy.updateRule(ownerUserId, id, input);
      await withdrawAllowed(ownerUserId, rule);
      return rule;
    },
    async updateTeamRule(
      by: string,
      id: string,
      input: Partial<ApprovalRuleInput>,
    ) {
      if (!store.policy)
        throw new ApprovalRefusedError("Team rules are unavailable here.");
      return store.policy.updateTeamRule(by, id, input);
    },
    async setTeamSettings(by: string, input: Partial<ApprovalTeamSettings>) {
      if (!store.policy)
        throw new ApprovalRefusedError("Team rules are unavailable here.");
      return store.policy.setTeamSettings(by, input);
    },
    async createTeamRule(by: string, input: ApprovalRuleInput) {
      if (!store.policy)
        throw new ApprovalRefusedError("Team rules are unavailable here.");
      return store.policy.createTeamRule(by, input);
    },
    async revokeTeamRule(by: string, id: string) {
      if (!store.policy)
        throw new ApprovalRefusedError("Team rules are unavailable here.");
      return store.policy.revokeTeamRule(by, id);
    },
    /** Several team rules in one save, with the sentence they were written from. */
    async createTeamRules(
      by: string,
      input: readonly ApprovalRuleInput[],
      authoring?: ApprovalRuleAuthoring,
    ) {
      if (!store.policy?.createTeamRules)
        throw new ApprovalRefusedError("Team rules are unavailable here.");
      return store.policy.createTeamRules(by, input, authoring);
    },
    async resume(
      ownerUserId: string,
      id: string,
      dependencies: ApprovalResumeDependencies,
    ): Promise<void> {
      const request = await store.get(ownerUserId, id);
      if (request.status === "completed") return;
      if (request.status === "pending")
        throw new ApprovalRefusedError(
          "This action is still waiting for your decision.",
        );
      const continuation = request.action.continuation;
      if (!continuation)
        throw new ApprovalRefusedError(
          "The interrupted conversation is unavailable.",
        );
      let result = request.result;
      const refused =
        !result && dependencies.refusal
          ? await dependencies.refusal(request.action)
          : null;
      if (refused) {
        // Only the process that saves the refusal ends the request.
        if (
          !(await store.saveResult(ownerUserId, id, {
            content: refused,
            error: refused,
          }))
        )
          return;
        await store.finish(ownerUserId, id);
        return;
      }
      if (!result && request.status === "consumed") {
        /*
         * Started, and the process running it stopped before saving what happened. Repeating it
         * could do it twice, and refusing to answer left the conversation waiting forever, so the
         * Bot is told. Only the process that saves this answer continues the conversation.
         */
        const reason = OUTCOME_UNKNOWN;
        if (
          !(await store.saveResult(ownerUserId, id, {
            content: reason,
            error: reason,
          }))
        )
          return;
        result = { content: reason, error: reason };
      } else if (!result) {
        if (request.status === "denied")
          result = { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON };
        else if (request.decision === "handled")
          result = { content: HANDLED_BY_PERSON };
        else {
          /*
           * A re-check that refuses is an answer, not a failure to retry. Thrown, the sweep retried
           * it until its attempts ran out, nothing was saved, and the conversation hung with the
           * request stuck in `approved`. Told to the Bot, the run continues. Anything else (a
           * database or network failure) still throws, so the sweep retries it.
           */
          let current: ApprovalAction | undefined;
          let refusal: string | undefined;
          try {
            current = await dependencies.validate(request.action);
            if (
              current.actorId !== ownerUserId ||
              current.actionDigest !== request.action.actionDigest
            )
              throw new ApprovalRefusedError(
                "The approved action or resolved target has changed.",
              );
            if (!(await store.consume(ownerUserId, id, current.actionDigest))) {
              // Still `approved`: an "Always allow" whose rule was revoked before it ran. Anything
              // else means another replica took the request, and it continues the conversation.
              if ((await store.get(ownerUserId, id)).status !== "approved")
                return;
              throw new ApprovalRefusedError(
                "The rule that allowed this was removed before it ran.",
              );
            }
          } catch (error) {
            if (!(error instanceof ApprovalRefusedError) && !isPermanent(error))
              throw error;
            refusal = notDoneOnRecheck(
              error instanceof ApprovalRefusedError
                ? error.message
                : permanentReason(error),
            );
          }
          if (refusal !== undefined || !current) {
            const reason = refusal ?? NOT_DONE;
            result = { content: reason, error: reason };
          } else {
            const approved = current;
            const approvedOrigin = {
              origin: approved.runOrigin ?? ("owner" as const),
              ...(approved.runOriginChannel
                ? { channel: approved.runOriginChannel }
                : {}),
            };
            try {
              const output = await withRunOrigin(approvedOrigin, () =>
                withApprovalContext(continuation, () =>
                  executionAuthority.run(
                    {
                      approvalId: id,
                      digest: approved.actionDigest,
                      owner: ownerUserId,
                    },
                    () => dependencies.execute(approved),
                  ),
                ),
              );
              const content =
                typeof output === "string" ? output : JSON.stringify(output);
              if (content === undefined)
                throw new Error("The approved action returned no result.");
              const finalContent = request.action.draftEdit
                ? formatEditedDraftResult(content, request.action.draftEdit)
                : content;
              result = { content: finalContent };
              if (request.action.draftEdit)
                triggerDraftLearning(request.action);
            } catch (error) {
              const reason =
                error instanceof Error ? error.message : String(error);
              result = { content: reason, error: reason };
            }
          }
        }
        // Saved by one process only: whichever saves the answer is the one that continues.
        if (!(await store.saveResult(ownerUserId, id, result))) return;
      }
      try {
        await dependencies.continue({
          approvalId: id,
          messageId: `approval:${id}`,
          continuation,
          result,
        });
      } catch (error) {
        // A pause is not a lost conversation: the resumed turn waits on another person's answer.
        if (error instanceof HeadlessToolSuspension) throw error;
        await store.saveLeft?.(ownerUserId, id, leftAfterContinue(result));
        await store.finish(ownerUserId, id);
        return;
      }
      await store.finish(ownerUserId, id);
    },
    /**
     * The work item carrying this resume ran out of tries. Left alone, the request stayed approved
     * and the conversation waited forever, so the Bot is told the action could not be carried out
     * and the conversation continues. Only the process that saves that answer continues it.
     */
    async abandon(
      ownerUserId: string,
      id: string,
      reason: string,
      dependencies: Pick<ApprovalResumeDependencies, "continue">,
    ): Promise<void> {
      const request = await store.get(ownerUserId, id);
      if (request.status === "completed" || request.status === "pending")
        return;
      const continuation = request.action.continuation;
      let result = request.result;
      if (!result) {
        const text = notCarriedOut(reason);
        if (
          !(await store.saveResult(ownerUserId, id, {
            content: text,
            error: text,
          }))
        )
          return;
        result = { content: text, error: text };
      }
      if (continuation)
        try {
          await dependencies.continue({
            approvalId: id,
            messageId: `approval:${id}`,
            continuation,
            result,
          });
        } catch (error) {
          if (error instanceof HeadlessToolSuspension) throw error;
          await store.saveLeft?.(ownerUserId, id, leftAfterContinue(result));
        }
      await store.finish(ownerUserId, id);
    },
  };
}

/**
 * Failures the re-check will meet again on every try: the connector was removed, a saved argument no
 * longer parses, or a private-share check is waiting again. Retried, they only delayed the moment the
 * work item died and the conversation hung.
 */
function isPermanent(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "ZodError" || error.name === "CatalogueEntryUnknownError")
    return true;
  return (
    error instanceof HeadlessToolSuspension &&
    !(error instanceof ApprovalValidated)
  );
}
function permanentReason(error: unknown): string {
  if (error instanceof HeadlessToolSuspension)
    return "it is waiting for another decision first.";
  if (error instanceof Error && error.name === "ZodError")
    return "the saved request no longer has a valid shape.";
  return "the app it needs is no longer available.";
}
/** A conversation answer as the browser reads it: what it allows, where, and how to turn it off. */
function publicGrant(grant: ApprovalConversationGrant) {
  return {
    id: grant.id,
    threadId: grant.threadId,
    botId: grant.botId,
    toolRef: grant.toolRef,
    effect: grant.effect,
    scope: grant.scope,
    ...(grant.account ? { account: grant.account } : {}),
    ...(grant.kind ? { kind: grant.kind } : {}),
    createdAt: grant.createdAt,
    source: "person" as const,
  };
}
/** The reviewer's "ok" in the same list, so the person can see and revoke it (#627 r3). */
function publicReviewerCheck(check: ApprovalReviewerCheck) {
  return {
    id: check.id,
    threadId: check.threadId,
    botId: check.botId,
    toolRef: check.toolRef,
    effect: check.effect,
    scope: check.scope,
    ...(check.kind ? { kind: check.kind } : {}),
    createdAt: check.createdAt,
    source: "reviewer" as const,
    label: check.label,
  };
}
/**
 * What the card says when the approved action's conversation could not be carried on.
 *
 * Written here rather than in the app because only the server knows whether the action itself ran
 * (`result.error`) and what answer the Bot never received; the app draws the sentence as it is.
 */
function leftAfterContinue(result: {
  content: string;
  error?: string;
}): ApprovalLeft {
  const done = result.error === undefined;
  return {
    done,
    message: done
      ? `Feito: a ação que você aprovou. O ${productName()} não conseguiu continuar a conversa depois disso, então nada mais foi feito. Envie uma mensagem para continuar.`
      : `Não feito: a ação que você aprovou. O ${productName()} não conseguiu continuar a conversa depois disso. Envie uma mensagem para continuar.`,
    answer: result.content,
  };
}

function publicApproval(request: ApprovalRecord) {
  const { action, ...record } = request;
  return {
    ...record,
    result: request.result ? { error: request.result.error } : null,
    action: {
      botId: action.botId,
      toolRef: action.toolRef,
      effect: action.effect,
      scope: action.scope,
      threadId: action.threadId,
      // The owner's own call id, so the conversation can draw this request where the action was.
      toolCallId: action.toolCallId,
      args: approvalPreview(action.args),
      target: approvalPreview(action.target),
      /*
       * The explicit answer to "may this be allowed for the conversation or always?". A tool's own
       * `requiresApproval` is a fact the browser cannot infer from the action, and the old card read
       * it by matching the policy reason's prose. False is written too, so a client can branch on
       * the boolean without treating absence as a different state.
       */
      alwaysAsks: action.requiresApproval === true,
      editableDraft:
        request.status === "pending" && detectEditableDraft(action) !== null,
      ...(action.draftEdit ? { edited: true } : {}),
      ...(action.runOrigin ? { runOrigin: action.runOrigin } : {}),
      ...(action.runOriginChannel
        ? { runOriginChannel: action.runOriginChannel }
        : {}),
      ...(action.hostGuard ? { hostGuard: action.hostGuard } : {}),
      // The account the card names: "send email from dana@work.example on Gmail".
      ...(action.account ? { account: action.account } : {}),
      ...(action.policy
        ? {
            policy: {
              behaviour: action.policy.behaviour,
              source: action.policy.source,
              reason: action.policy.reason,
              ...(action.policy.reasonCode
                ? { reasonCode: action.policy.reasonCode }
                : {}),
              ...(action.policy.kind ? { kind: action.policy.kind } : {}),
              ...(action.policy.closed ? { closed: true } : {}),
              ...(action.policy.conversationGrant !== undefined
                ? { conversationGrant: action.policy.conversationGrant }
                : {}),
            },
          }
        : {}),
    },
  };
}
