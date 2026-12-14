import { createHash } from "node:crypto";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import {
  type ApprovalContinuation,
  currentApprovalContext,
  withApprovalContext,
} from "@openbot/toolkit/continuation";
import type { RunOrigin } from "../agents/run-origin";
import type { AuditEventInput, AuditInitiator } from "../audit";
import { cutAtCodeUnits } from "../channels/text";

/**
 * `handled` answers a hand-off: the person did it themselves, so it is never executed for them.
 * `allow_conversation` allows this action now and for the rest of this conversation: the same tool,
 * the same Bot, the same target and account, in this conversation only (see `conversationGrant`).
 */
export type ApprovalDecision =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";
export const APPROVAL_DECISIONS = [
  "allow_once",
  "allow_conversation",
  "allow_always",
  "deny",
  "handled",
] as const satisfies readonly ApprovalDecision[];
/**
 * The kinds of action OpenBot recognises by name and asks about whatever the person's own switch
 * says (`safetyRequirement` in ./policy). Open by default: the person can allow one once, for the
 * conversation, or always. An admin can close each kind (`ApprovalTeamSettings.actionKinds`).
 */
export type ActionKind =
  | "deleting"
  | "sending"
  | "sharing"
  | "publishing"
  | "payments"
  | "credentials"
  | "security_settings";
export const ACTION_KINDS = [
  "deleting",
  "sending",
  "sharing",
  "publishing",
  "payments",
  "credentials",
  "security_settings",
] as const satisfies readonly ActionKind[];
/**
 * What the admin lets members do about one kind of action. `open` (the default) asks, and the person
 * can allow it once, for the conversation, or always. `ask` asks every time, with Allow once and Deny
 * only. `hand_off` leaves it to the person to do themselves.
 */
export type ActionKindPolicy = "open" | "ask" | "hand_off";
export const ACTION_KIND_POLICIES = [
  "open",
  "ask",
  "hand_off",
] as const satisfies readonly ActionKindPolicy[];
/**
 * What a matching custom rule does, in Dot's four behaviours: take action without asking; take
 * action only when the person explicitly asked for that exact action in this run's request; ask
 * before taking action; hand it off to the person.
 */
export type RuleBehaviour = "allow" | "pre_approved" | "ask" | "hand_off";
export const RULE_BEHAVIOURS = [
  "allow",
  "pre_approved",
  "ask",
  "hand_off",
] as const satisfies readonly RuleBehaviour[];
/**
 * The two ways the gate treats ordinary work (#627, CEO 01/12).
 *
 * `auto` lets the Bot get on with it: only a fixed floor stops it, and the reviewer may add a
 * question. `manual` asks the first time a kind of action happens on a target and remembers the
 * answer for the conversation. The floors are the same in both.
 */
export type ApprovalMode = "auto" | "manual" | "full";
export const APPROVAL_MODES = [
  "auto",
  "manual",
  "full",
] as const satisfies readonly ApprovalMode[];
/**
 * The machine-readable answer to "why is this asking?", so the screen never has to read a
 * sentence to know which rule raised the card. `reason` stays the human sentence.
 */
export type ApprovalReasonCode =
  | "outside_granted_folder"
  | "first_time_kind"
  | "delete_for_good"
  | "send_or_post"
  | "payment"
  | "team_rule"
  | "personal_rule"
  | "admin_closed_kind"
  | "reviewer_flagged"
  | "reviewer_unavailable"
  | "git_hooks_config"
  /** The two hand-offs that already existed: a password typed on a site, account settings. */
  | "credentials"
  | "security_settings"
  /** Request came from an external channel, webhook, or colleague inherited from one (#806). */
  | "external_origin";
export const APPROVAL_REASON_CODES = [
  "outside_granted_folder",
  "first_time_kind",
  "delete_for_good",
  "send_or_post",
  "payment",
  "team_rule",
  "personal_rule",
  "admin_closed_kind",
  "reviewer_flagged",
  "reviewer_unavailable",
  "git_hooks_config",
  "credentials",
  "security_settings",
  "external_origin",
] as const satisfies readonly ApprovalReasonCode[];
/** Commands on the person's own computer, as the desktop and the admin cap see them. */
export type HostCommandPolicy = "ask" | "allow" | "never";
/**
 * The member's own command preference (#627): follow the mode, or never run commands at all.
 * The admin's `hostCommandsCap` still narrows it, and the desktop only ever receives
 * `HostCommandPolicy` (`ask`/`allow`/`never`), never `follow`.
 */
export type HostCommandPreference = "follow" | "never";
export const HOST_COMMAND_PREFERENCES = [
  "follow",
  "never",
] as const satisfies readonly HostCommandPreference[];
/** A command the Auto mode let run without a card, and that can be put back. */
export type ApprovalUndo = {
  undoId: string;
  /** The file names the person sees, as the command named them. */
  label: string;
};
/** One file of an Auto deletion: where it was, and where the Trash holds it now. */
export type ApprovalUndoFile = { origin: string; trashed: string };
/** Where an undo is in its life. `restoring` is only while a desktop answers. */
export type ApprovalUndoState = "available" | "restoring" | "restored" | "gone";
/** One fixed floor, as Configurações › Aprovações lists it. */
export type ApprovalFloor = {
  id: string;
  title: string;
  description: string;
  behaviour: "ask" | "deny";
  locked: boolean;
  source: "built_in" | "team_rule" | "admin";
};
/** Why the gate settled an action the way it did; stored on the request and in the audit row. */
export type ApprovalPolicyOutcome = {
  behaviour: "allow" | "ask" | "hand_off" | "deny";
  /** Which layer decided: a built-in safety requirement, a rule, auto-review, or the default. */
  source:
    | "safety"
    | "team_rule"
    | "personal_rule"
    | "auto_review"
    | "default"
    /** The person already declined this action, or an equivalent, earlier in this conversation. */
    | "person_declined"
    /** The person allowed this action for the rest of this conversation (`conversationGrant`). */
    | "conversation"
    /**
     * A task started from a check-in item: every change it makes asks first, whatever the person's
     * "Ask before making changes" says (tasks/turn.ts). Kept apart from `default` so turning that
     * switch off, or saving an allow rule, never withdraws what a task is waiting on.
     */
    | "task"
    /**
     * An external-origin run (external channel binding, webhook, or child of one, #806): every
     * action that changes something asks the owner, skipping saved "always allow" rules.
     */
    | "external_origin";
  reason: string;
  /** Why it asks, for the card's "Pedindo porque" and the screen's decisions. */
  reasonCode?: ApprovalReasonCode;
  /**
   * Whether the card may offer "Permitir nesta conversa". False for a delete that cannot be undone
   * and for a command outside the granted folder, where the floor is one answer at a time.
   */
  conversationGrant?: boolean;
  /**
   * An action the Auto mode allowed without a card and that can be put back. The broker fills the
   * id when it dispatches the action; the policy says only that it is undoable.
   */
  allowedWithUndo?: ApprovalUndo;
  /**
   * The action class the reviewer checked, on an allow that came from its "ok" (#627 r3). The
   * service saves it, so the next equal action in this conversation skips the reviewer.
   */
  reviewerCheck?: { signature: string; label: string };
  ruleId?: string;
  /** The kind of action OpenBot recognised this as, where it is one (see `ActionKind`). */
  kind?: ActionKind;
  /**
   * The admin closed this kind to standing answers: it asks every time, so the card offers Allow
   * once and Deny only (`offersStandingRule`).
   */
  closed?: true;
  review?: {
    verdict: "proceed" | "needs_approval" | "hand_off";
    preApproved: boolean;
    reason: string;
    /** The reviewer's safety classification; any value but `none` hands the action off. */
    safety?: "none" | "credentials" | "security_settings" | "payments";
    failedClosed?: boolean;
    /** How long the reviewer took, for the delivery's latency numbers (#627). */
    latencyMs?: number;
  };
};
export {
  type ApprovalContinuation,
  currentApprovalContext,
  withApprovalContext,
};

/** The card data for a destructive host command (#147). Text is already in pt-BR. */
export type HostGuard = {
  /**
   * `run` is a command the classifier could not prove harmless but also could not call a delete,
   * a move or an install (#623): the card asks to run it, with no "delete for good".
   */
  kind: "delete" | "move" | "uninstall" | "format" | "prune" | "write" | "run";
  severity: "normal" | "danger";
  summary: string;
  where?: string;
  scope?: string;
  reason: string;
  /**
   * The target split the way the card names it (#579): the last segment in strong type and the
   * folder above it, so the client never parses a path or the Portuguese `summary` itself.
   */
  targetName?: string;
  targetParent?: string;
  /** What the target is, for the card's icon and sentence: a folder, a file, an app, a disk or Docker volumes. */
  targetKind?: "folder" | "file" | "app" | "disk" | "volumes";
  /** True when the command reaches outside the folder the person granted to this agent. */
  outsideGranted: boolean;
  /** The server has no host filesystem; null means the desktop can fill it later. */
  itemCount: number | null;
  /** "all" only for the simple `rm` the desktop's Trash accepts; "none" otherwise. */
  toTrash: "all" | "none";
  command: string;
  /** Blocking is refused before an approval exists; kept for a future blocked card. */
  blockedBy: "company" | "person" | null;
  blockedReason?: string;
};

export type ApprovalCandidate = {
  actorId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  args: unknown;
  target?: unknown;
  continuation?: ApprovalContinuation;
  /**
   * A reviewed read of the person's own app: a tool on an app they connected with their own account,
   * named on a reviewed read list (`reviewedRead` in plugins/catalogue.ts). Chat goes on judging a
   * call by `effect`; in a task's conversation this is the one kind of call that runs without asking.
   * Not part of what the person approves, so not in the action's digest.
   */
  ownConnectionRead?: true;
  /**
   * The app marks this tool as destroying something: MCP's `destructiveHint`, or a broker's
   * destructive flag, as recorded when the app was listed (`mcpTools.destructive`). It asks as
   * deleting does, whatever the tool is called (see `safetyRequirement` in ./policy). A fact about
   * the tool, not about this call, so not in the action's digest.
   */
  destructive?: true;
  /**
   * The tool's own rule that every call needs a person's answer, whatever the person's switch, a
   * saved allow rule or "allow for this conversation" says. The demo vertical uses it for the one
   * action that records a follow-up: no standing answer can turn it into an unapproved write. It is
   * an ask, so the person can still deny. Not part of the action's digest, like `destructive`.
   */
  requiresApproval?: true;
  /**
   * A host command the server's classifier judged destructive, with the sentence the card shows.
   * It asks before every rule and cannot be relaxed by a saved allow or by `hostCommands: allow`;
   * a team that closed `deleting` can turn it into a hand-off. Not part of the action's digest.
   */
  hostDestructiveReason?: string;
  /** Structured data for the #147 card, absent when the command is not destructive. */
  hostGuard?: HostGuard;
  /**
   * The member's command policy after the team cap (#627), for a folder action. `ask` is the
   * admin's floor: the gate asks before an ordinary host write even in Auto. `never` is refused by
   * the broker before the gate. Absent on a call that is not a folder action.
   */
  hostCommandPolicy?: HostCommandPolicy;
  /**
   * A command refused outright, before any approval can be offered (#600): writing git hooks or
   * `core.hooksPath` runs code on the person's computer. The gate answers `deny` with
   * `git_hooks_config`; the broker refuses before dispatch either way.
   */
  hostRefusalReason?: string;
  /**
   * A host command that sends something out (`git push`, `gh issue create`, a POST). It is a
   * send floor, like a connector's own send, even though `safetyRequirement` treats host commands
   * as the Bot's own files. The gate asks with `send_or_post`; the reviewer is not needed.
   */
  hostOutboundReason?: string;
  /** The desktop announced the native engine with the system sandbox (#642/#645). */
  hostNative?: true;
  /** The model asked, with a reason, to leave the granted folder (`escalate`). */
  hostEscalateReason?: string;
  /**
   * The row the trail records for this action if the person denies it, built by the code that would
   * have carried it out, so a denial reads like that surface's other refusals and lands in the
   * Blocked view. Written once, with the decision, in the transaction that saves it. Not part of what
   * the person approves, so not in the action's digest.
   */
  declined?: AuditEventInput;
  /**
   * Which of the person's accounts at an app the call runs in, by the address the person knows it
   * by, where they hold more than one. Part of what makes two actions the same action: a call to one
   * mailbox is never answered by an approval, a denial or a saved rule about another.
   */
  account?: string;
  /**
   * The action arrived through the Platform MCP server, whose `tools/call` is held open until the
   * person answers. That parked call is the executor: it re-enters the action's own gate, which
   * consumes the approval once and saves the result. The approval sweep must not carry the action
   * out in parallel, so `store.decide` writes no `approval.resume` item for this origin. Not part of
   * the action's digest, like `requiresApproval` and `destructive`.
   */
  origin?: "mcp";
  /**
   * Whether this run originated from outside (external channel binding, webhook, or a colleague /
   * subagent spawned from one, #806). Not part of the action digest.
   */
  runOrigin?: RunOrigin;
  /** Human-readable channel/source label for the external-origin approval card (e.g. "WhatsApp"). */
  runOriginChannel?: string;
};
export type ApprovalAction = ApprovalCandidate & {
  /**
   * A destructive host command the company or the person blocked. The record is kept for the
   * conversation's "blocked" card, never as a pending request: it cannot be approved and no sweep
   * or reminder counts it.
   */
  blocked?: { by: "company" | "person"; reason: string };
  runId: string;
  threadId: string;
  toolCallId: string;
  actionDigest: string;
  /** Set by the gate. Absent on a request opened by older code, which may still auto-approve. */
  policy?: ApprovalPolicyOutcome;
  /**
   * The same action with its volatile parts removed (snapshot ids, element refs), so a retry of a
   * declined or still-pending action is recognised as the same thing.
   */
  equivalence?: string;
  /** How many times the person had spoken in the conversation when this was asked. */
  userTurns?: number;
  /**
   * Recorded when the person edited an email or message draft on the approval card before
   * approving once (#800). Used to inform the agent of the final sent text and feed style
   * learning after send; raw text is never written to the audit trail.
   */
  draftEdit?: ApprovalDraftEdit;
};
export type ApprovalDraftEdit = {
  editedBy: string;
  /** The digest of the call as the agent wrote it, to know it again when it is repeated. */
  originalDigest: string;
  kind: "email" | "message";
  originalSubject?: string;
  originalBody: string;
  finalSubject?: string;
  finalBody: string;
  beforeHash: string;
  afterHash: string;
  editedAt: string;
  changed: boolean;
};
export type ApprovalDecideOptions = {
  expectedRevision?: string;
  updatedAction?: ApprovalAction;
  draftEditAudit?: {
    editedBy: string;
    beforeHash: string;
    afterHash: string;
  };
};
/**
 * What came of an approved action when the conversation could not be carried on afterwards.
 *
 * `done` says whether the action itself was done; `message` is the sentence the card shows; and
 * `answer` is the result the Bot never received, kept so the next message can answer the call with
 * it instead of "no result came back".
 */
export type ApprovalLeft = {
  done: boolean;
  message: string;
  answer: string;
};

export type ApprovalRecord = {
  id: string;
  ownerUserId: string;
  action: ApprovalAction;
  status:
    | "pending"
    | "approved"
    | "denied"
    | "consumed"
    | "completed"
    | "blocked";
  decision: ApprovalDecision | null;
  result: { content: string; error?: string } | null;
  /** Set only when the conversation could not be carried on after the decision. */
  left: ApprovalLeft | null;
  createdAt: Date;
  decidedAt: Date | null;
  consumedAt: Date | null;
  completedAt: Date | null;
};
/**
 * An action class and what happens to it. `botId`, `toolRef`, `effect` and `scope` (the target) are
 * exact values or globs where `*` matches anything, so `mcp/gmail/*` names every Gmail tool.
 */
export type ApprovalRule = {
  id: string;
  ownerUserId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: RuleBehaviour;
  /** The one account the rule is for, or null for the app whichever account; see `ruleMatches`. */
  account?: string | null;
  /**
   * The kind of action the rule was saved from, by "Always allow here" on that kind's card, or null.
   * An allow reaches an action of a kind only when it was saved from that kind (see `reachesKind`).
   */
  kind?: ActionKind | null;
  revokedAt: Date | null;
  createdAt: Date;
};
/**
 * "Allow for this conversation": one action (Bot, tool, target, account), in one conversation, for
 * one person. It ends when the person turns it off or deletes the conversation, and reaches no other
 * conversation, Bot or tool.
 */
export type ApprovalConversationGrant = {
  id: string;
  ownerUserId: string;
  threadId: string;
  /** The request it was given on. Absent on a reviewer check, which had no card. */
  approvalId?: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  account: string | null;
  kind: ActionKind | null;
  createdAt: Date;
  /** Who put it in "Permitido nesta conversa": the person, or the reviewer's check (#627 r3). */
  source?: "person" | "reviewer";
  /** The short type the list shows for a reviewer check: "notion: update page". */
  label?: string;
};
/**
 * One action type the reviewer already said "ok" to in a conversation (#627 r3). It is a cache,
 * not a permission: the gate only reads it for an app/site action that has no floor and no rule,
 * and never in Manual. Revoking it makes the next equal action reviewed again.
 */
export type ApprovalReviewerCheck = {
  id: string;
  ownerUserId: string;
  threadId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  kind: ActionKind | null;
  /** The stable signature: agent, conversation, tool, app, effect, kind and target class. */
  signature: string;
  label: string;
  createdAt: Date;
  lastUsedAt: Date;
};
export type ApprovalTeamRule = Omit<ApprovalRule, "ownerUserId" | "kind"> & {
  createdBy: string | null;
};
export type ApprovalRuleInput = {
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: RuleBehaviour;
};
/**
 * Where saved rules came from, when they were not typed into the form: a sentence in plain English
 * that the deployment's model wrote them from, and the admin then saved. The boundary's own shape
 * (`PolicyAuthoring` in computer/policy-store.ts).
 */
export type ApprovalRuleAuthoring = { source: "english"; text: string };
export type ApprovalPreferences = {
  /** The one setting that decides Auto or Manual (#627). */
  mode: ApprovalMode;
  /** Per-agent mode (#645): a Bot with a choice wins over the person's default. */
  agentModes: Record<string, ApprovalMode>;
  /** Follow the mode, or never run commands on the person's computer. */
  hostCommands: HostCommandPreference;
  /**
   * Legacy mirrors, written so an older client still reads the switch it knows. `enabled` is true
   * exactly when `mode` is manual; `autoReview` is true exactly when `mode` is auto. Read `mode`.
   */
  enabled: boolean;
  autoReview: boolean;
};
export type ApprovalTeamSettings = {
  enforceAutoReview: boolean;
  customRulesEnabled: boolean;
  hostCommandsCap: HostCommandPolicy;
  /** The most permissive mode a member may choose (#645): auto, manual or full. */
  modeCap: ApprovalMode;
  /** The kinds the admin closed. A kind not named is `open`. */
  actionKinds: Partial<Record<ActionKind, ActionKindPolicy>>;
};
/**
 * A save of the admin's guidance for auto-review: the words, or null to remove them, and the
 * independent reading of the words the admin saw before saving (./reviewer-guidance.ts).
 */
export type ReviewerGuidanceChange = {
  text: string | null;
  /** The admin's email, as the trail's other admin rows name them. */
  actor?: string;
  reading?: { summary: string | null; explanation: string };
};
/** Rules, preferences and team settings. Optional on the store so older fakes keep working. */
export type ApprovalPolicyStore = {
  preferences(ownerUserId: string): Promise<ApprovalPreferences>;
  setPreferences(
    ownerUserId: string,
    input: Partial<ApprovalPreferences>,
  ): Promise<ApprovalPreferences>;
  teamSettings(): Promise<ApprovalTeamSettings>;
  setTeamSettings(
    by: string,
    input: Partial<ApprovalTeamSettings>,
  ): Promise<ApprovalTeamSettings>;
  teamRules(): Promise<ApprovalTeamRule[]>;
  createRule(
    ownerUserId: string,
    input: ApprovalRuleInput,
  ): Promise<ApprovalRule>;
  createTeamRule(
    by: string,
    input: ApprovalRuleInput,
  ): Promise<ApprovalTeamRule>;
  /** Owner-scoped: another person's rule id is not found. */
  updateRule(
    ownerUserId: string,
    id: string,
    input: Partial<ApprovalRuleInput>,
  ): Promise<ApprovalRule>;
  updateTeamRule(
    by: string,
    id: string,
    input: Partial<ApprovalRuleInput>,
  ): Promise<ApprovalTeamRule>;
  revokeTeamRule(by: string, id: string): Promise<void>;
  /**
   * Several team rules saved as one change, as a description in English writes them: all or none,
   * with one row on the trail naming who saved them, the team rules before and after, and the
   * sentence they were written from. Optional so older fakes keep working.
   */
  createTeamRules?(
    by: string,
    input: readonly ApprovalRuleInput[],
    authoring?: ApprovalRuleAuthoring,
  ): Promise<ApprovalTeamRule[]>;
  /**
   * The newest requests across every person, for replaying candidate rules over what people were
   * asked and what they answered. Admin reads only. Optional so older fakes keep working.
   */
  recentRequests?(limit: number): Promise<ApprovalRecord[]>;
  /**
   * The admin's guidance for auto-review, or null for none. Read by the gate for every review and by
   * the admin's screen; never part of what members read. Optional so older fakes keep working.
   */
  reviewerGuidance?(): Promise<string | null>;
  /**
   * Save the admin's guidance, or remove it with `text: null`, with one `approval.guidance_changed`
   * row naming who, the guidance before and after, and how it was read when it was saved.
   */
  setReviewerGuidance?(
    by: string,
    change: ReviewerGuidanceChange,
  ): Promise<string | null>;
  /** The newest request in this conversation for an equivalent action, other than this call. */
  findEquivalent(input: {
    ownerUserId: string;
    threadId: string;
    equivalence: string;
    excludeToolCallId: string;
  }): Promise<ApprovalRecord | undefined>;
  /**
   * Close this person's pending requests that `match` selects without executing them: the waiting
   * conversation is resumed with `reason` as the result, and each is audited.
   *
   * `resume: false` closes them and carries nothing on, for a run that has already ended and been
   * answered another way: a subagent's, which handed its action back to the Bot that started it.
   */
  withdrawPending(
    ownerUserId: string,
    reason: string,
    match: (action: ApprovalAction) => boolean,
    options?: { resume?: boolean },
  ): Promise<string[]>;
  /**
   * The person's "Allow for this conversation" answers still in force in this conversation: not
   * turned off, and the conversation not deleted. Optional so older fakes keep working.
   */
  conversationGrants?(
    ownerUserId: string,
    threadId: string,
  ): Promise<ApprovalConversationGrant[]>;
  /** Every one of this person's conversation answers still in force, for the inbox. */
  allConversationGrants?(
    ownerUserId: string,
  ): Promise<ApprovalConversationGrant[]>;
  /** Turn one off. Owner-scoped: another person's id is not found. Audited. */
  revokeConversationGrant?(ownerUserId: string, id: string): Promise<void>;
  /**
   * The reviewer's "ok" for this action class in this conversation, if it is still in force: not
   * revoked, and used in the last 24 hours (#627 r3).
   */
  reviewerCheck?(
    ownerUserId: string,
    threadId: string,
    signature: string,
  ): Promise<ApprovalReviewerCheck | undefined>;
  /** Save (or refresh) the reviewer's "ok". Only an ok is ever saved. */
  saveReviewerCheck?(input: {
    ownerUserId: string;
    threadId: string;
    botId: string;
    toolRef: string;
    effect: string;
    scope: string;
    kind: ActionKind | null;
    signature: string;
    label: string;
  }): Promise<void>;
  /** Turn one off, owner-scoped. The next equal action is reviewed again. */
  revokeReviewerCheck?(ownerUserId: string, id: string): Promise<void>;
  /** Every check still in force in this person's conversations, for "Permitido nesta conversa". */
  allReviewerChecks?(ownerUserId: string): Promise<ApprovalReviewerCheck[]>;
  /** The mode changed to Manual: every check expires. */
  clearReviewerChecks?(ownerUserId: string): Promise<void>;
  /** One audit row per settled action, so every verdict can be read back. */
  recordDecision(input: {
    ownerUserId: string;
    botId: string;
    toolRef: string;
    effect: string;
    scope: string;
    outcome: ApprovalPolicyOutcome;
    initiator?: AuditInitiator;
    /** What the action was aimed at, so the row can name the file or page it was about. */
    target?: unknown;
    /**
     * The call this verdict is about, where it came from a conversation. A request the gate opens
     * for the same call carries the same two ids, so a replay counts the verdict and its request as
     * the one action they are (approvals/rule-backtest.ts).
     */
    call?: { runId: string; toolCallId: string };
  }): Promise<void>;
};
export type ApprovalPermit = {
  replay?: unknown;
  /**
   * The person who decided, when this permit carries out a live approved action. The resumed path
   * has it in the execution authority instead; a tool records null if neither names one.
   */
  decidedBy?: string;
  complete(result: unknown): Promise<void>;
};
export type ApprovalGate = (
  candidate: ApprovalCandidate,
) => Promise<ApprovalPermit | undefined>;
export type ApprovalStore = {
  enabled(ownerUserId: string): Promise<boolean>;
  setEnabled(ownerUserId: string, enabled: boolean): Promise<void>;
  open(action: ApprovalAction): Promise<ApprovalRecord>;
  get(ownerUserId: string, id: string): Promise<ApprovalRecord>;
  list(ownerUserId: string): Promise<ApprovalRecord[]>;
  decide(
    ownerUserId: string,
    id: string,
    decision: ApprovalDecision,
    options?: ApprovalDecideOptions,
  ): Promise<ApprovalRecord>;
  consume(ownerUserId: string, id: string, digest: string): Promise<boolean>;
  saveResult(
    ownerUserId: string,
    id: string,
    result: { content: string; error?: string },
  ): Promise<boolean>;
  /** Record that the decision's conversation could not be carried on, after its result was saved. */
  saveLeft?(ownerUserId: string, id: string, left: ApprovalLeft): Promise<void>;
  finish(ownerUserId: string, id: string): Promise<void>;
  rules(ownerUserId: string): Promise<ApprovalRule[]>;
  revoke(ownerUserId: string, id: string): Promise<void>;
  /**
   * End host approvals that were still waiting when the desktop app reopened (#577). A pending
   * approval from before the restart has no run left to answer it, and showing it later let an old
   * turn act on a folder that no longer had a live grant. The sentence is what the Bot receives if
   * it asks again.
   */
  expireHostApprovals?(
    grantIds: readonly string[],
    before: Date,
    sentence: string,
    actorId?: string,
  ): Promise<number>;
  /**
   * Whether this thread is the conversation of a task the person started from a check-in item,
   * where every change asks first. Absent where there are no tasks.
   */
  asksEveryChange?(ownerUserId: string, threadId: string): Promise<boolean>;
  policy?: ApprovalPolicyStore;
};
/** Whether an approval may be answered with "Always allow here". Shared with the browser. */
export { offersStandingRule } from "@openbot/shared/standing-rule";
export class ApprovalRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalRefusedError";
  }
}
/**
 * The policy wants to ask, and the call arrived with no conversation to ask in.
 *
 * A browser sends a Bot's look at a page (a navigation, a snapshot) straight to the computer; only its
 * changes travel through the approval route that carries the conversation. A rule can still ask about
 * a look. Marked apart from other refusals so the computer routes can say so, and the browser can send
 * the same call again through that route, where the person is asked, instead of handing the Bot a
 * refusal it can only apologise for.
 */
export class ApprovalNeedsConversationError extends ApprovalRefusedError {
  constructor() {
    super(
      "This action needs your approval, but it was not started from a conversation that can ask you. Nothing was done. Ask for it in a chat with this Bot, or change your rules in Settings → Approvals.",
    );
    this.name = "ApprovalNeedsConversationError";
  }
}
/**
 * This same call was answered already: it was denied, it failed, or its approval was used. What it
 * got then is what it gets now. Nothing new was turned away, so the action's code records nothing new.
 */
export class ApprovalAlreadyAnsweredError extends ApprovalRefusedError {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalAlreadyAnsweredError";
  }
}
export class ApprovalNotFoundError extends Error {
  constructor() {
    super("This approval could not be found.");
    this.name = "ApprovalNotFoundError";
  }
}
export class ApprovalConflictError extends Error {
  readonly reason?: string;
  constructor(message: string, reason?: string) {
    super(message);
    this.name = "ApprovalConflictError";
    this.reason = reason;
  }
}
export class ApprovalValidationError extends ApprovalRefusedError {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "ApprovalValidationError";
    this.code = code;
  }
}
/**
 * The file or page an action was aimed at, for its approval rows on the trail: without it a decision
 * names a tool and a folder, and nobody can tell which of the actions beside it it was about.
 */
export function targetSubject(target: unknown): {
  file?: string;
  page?: string;
  command?: string;
  folder?: string;
} {
  if (!target || typeof target !== "object") return {};
  const { filePath, pageUrl, grantId, displayName, relativePath, command } =
    target as {
      filePath?: unknown;
      pageUrl?: unknown;
      grantId?: unknown;
      displayName?: unknown;
      relativePath?: unknown;
      command?: unknown;
    };
  /*
   * A folder on the person's computer (`host-access/broker.ts`): the file in it, the command, and
   * the folder by its name. Without them the row named only its scope, the grant's id, and Activity
   * read "Save a file  host-grant-15407-1794112361547002000".
   */
  const folder = typeof grantId === "string";
  return {
    ...(typeof filePath === "string" && filePath ? { file: filePath } : {}),
    ...(folder &&
    typeof relativePath === "string" &&
    relativePath &&
    relativePath !== "."
      ? { file: relativePath }
      : {}),
    ...(typeof pageUrl === "string" && pageUrl ? { page: pageUrl } : {}),
    ...(folder && typeof command === "string" && command ? { command } : {}),
    ...(folder && typeof displayName === "string" && displayName
      ? { folder: displayName }
      : {}),
  };
}
export function parseApprovalResult(value: unknown): {
  content: string;
  error?: string;
} {
  if (typeof value === "string") return { content: value };
  if (
    value &&
    typeof value === "object" &&
    "content" in value &&
    typeof value.content === "string"
  ) {
    if (
      "error" in value &&
      value.error !== undefined &&
      typeof value.error !== "string"
    )
      throw new ApprovalRefusedError("The saved tool error is invalid.");
    return {
      content: value.content,
      ...("error" in value && typeof value.error === "string"
        ? { error: value.error }
        : {}),
    };
  }
  throw new ApprovalRefusedError("The saved tool result is invalid.");
}
export function parseApprovalContinuation(
  value: unknown,
): ApprovalContinuation {
  if (!value || typeof value !== "object")
    throw new ApprovalRefusedError(
      "The interrupted conversation is unavailable.",
    );
  const input = value as Partial<ApprovalContinuation>;
  if (
    typeof input.toolCallId !== "string" ||
    !input.toolCallId ||
    typeof input.toolName !== "string" ||
    !input.toolName
  )
    throw new ApprovalRefusedError(
      "The interrupted tool identity is unavailable.",
    );
  const parsed = RunAgentInputSchema.safeParse({ ...input, tools: [] });
  if (!parsed.success)
    throw new ApprovalRefusedError("The interrupted conversation is invalid.");
  return {
    runId: parsed.data.runId,
    threadId: parsed.data.threadId,
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    args: input.args,
    messages: parsed.data.messages,
    state: parsed.data.state,
    context: parsed.data.context,
    forwardedProps: parsed.data.forwardedProps,
    ...(input.initiator ? { initiator: input.initiator } : {}),
  };
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
    .join(",")}}`;
}
export function approvalAction(candidate: ApprovalCandidate): ApprovalAction {
  const continuation = candidate.continuation ?? currentApprovalContext();
  if (
    !continuation?.runId ||
    !continuation.threadId ||
    !continuation.toolCallId
  )
    throw new ApprovalNeedsConversationError();
  if (
    ![
      candidate.actorId,
      candidate.botId,
      candidate.toolRef,
      candidate.effect,
      candidate.scope,
    ].every((value) => typeof value === "string" && value.trim())
  )
    throw new ApprovalRefusedError("The action identity is incomplete.");
  const actionDigest = createHash("sha256")
    .update(
      canonical({
        actorId: candidate.actorId,
        botId: candidate.botId,
        toolRef: candidate.toolRef,
        effect: candidate.effect,
        scope: candidate.scope,
        args: candidate.args,
        target: candidate.target,
        // Only where there is one, so a request opened before accounts were named keeps its digest.
        ...(candidate.account ? { account: candidate.account } : {}),
      }),
    )
    .digest("hex");
  return {
    ...candidate,
    continuation,
    runId: continuation.runId,
    threadId: continuation.threadId,
    toolCallId: continuation.toolCallId,
    actionDigest,
  };
}

export function approvalPreview(args: unknown, depth = 0): unknown {
  if (depth > 4) return "…";
  if (Array.isArray(args))
    return args.slice(0, 20).map((value) => approvalPreview(value, depth + 1));
  if (args && typeof args === "object")
    return Object.fromEntries(
      Object.entries(args)
        .slice(0, 20)
        .map(([key, value]) => [
          key,
          // Secrets by name. Not `text` or `content`: what is typed, written or sent is exactly
          // what the person is approving, and hiding it let a Bot get "Allow once" on a payload
          // nobody could see. `secretName` identifies which Vault entry is used (never its value)
          // so the approver sees which key is being requested (#815). Secret-looking values inside
          // strings are still masked below.
          !/^secretName$/i.test(key) &&
          /pass|secret|token|authorization|cookie|credential/i.test(key)
            ? "[private value]"
            : approvalPreview(value, depth + 1),
        ]),
    );
  if (typeof args === "string")
    return (args.length > 2000 ? `${cutAtCodeUnits(args, 1999)}…` : args)
      .replace(
        /((?:password|token|secret|api[_-]?key)\s*[=:]\s*)[^\s;]+/gi,
        "$1[private value]",
      )
      .replace(/Bearer\s+\S+/gi, "Bearer [private value]");
  return args;
}
