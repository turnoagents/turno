// Ported from CopilotKit/OpenBot, #2668 (MIT).
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { client } from "@/lib/client";
import { filedUnderFor } from "@/lib/copilot/call-id-alias";
import { taskKeys } from "@/lib/tasks/queries";
export type ApprovalDecision =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";
export type RuleBehaviour = "allow" | "pre_approved" | "ask" | "hand_off";
/** The kinds of action OpenBot asks about by name, as server/src/approvals/types.ts lists them. */
export type ActionKind =
  | "deleting"
  | "sending"
  | "sharing"
  | "publishing"
  | "payments"
  | "credentials"
  | "security_settings";
/** What the admin lets members do about a kind: open, ask every time, or leave it to them. */
export type ActionKindPolicy = "open" | "ask" | "hand_off";
/**
 * One "Allow for this conversation": what it allows, and in which conversation. Drawn in that
 * conversation, with a way to turn it off.
 */
export type ConversationGrant = {
  id: string;
  threadId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  account?: string;
  kind?: ActionKind;
  createdAt: string;
  /**
   * #627 r3: an answer the reviewer gave for a kind, not a tool the person allowed. It is drawn in
   * the same list, as "Conferido pelo revisor: <action>".
   */
  source?: "person" | "reviewer";
  /** The server's ready label for a reviewer answer, when it sends one. */
  label?: string;
};
/** The reviewer's answer for one kind of action, as #627 r3 may list it apart from the tool grants. */
export type ReviewerGrant = {
  id: string;
  threadId: string;
  botId: string;
  kind?: ActionKind;
  label?: string;
  createdAt?: string;
};
/** Whether a conversation answer came from the reviewer, whatever shape the server used. */
export function isReviewerGrant(
  grant: Pick<ConversationGrant, "toolRef" | "source">,
): boolean {
  return (
    grant.source === "reviewer" ||
    grant.toolRef === "reviewer" ||
    grant.toolRef === "auto_review" ||
    grant.toolRef === "auto-review" ||
    grant.toolRef.startsWith("reviewer/")
  );
}
export type HostCommandPolicy = "ask" | "allow" | "never";
/**
 * The approval mode (#625, CEO 01/12). Auto lets the agent work on its own and stops only for what
 * is risky; Manual asks the first time for each kind of action in a conversation and remembers the
 * answer until the conversation ends.
 *
 * The shapes below are the ones Vértice published in #627 (server/src/approvals/types.ts). The app
 * cannot import from `server/`, so they are mirrored here; this block is the one place to keep in
 * step with that file.
 */
export type ApprovalMode = "auto" | "manual" | "full";
/** What the person chose for commands on their own computer under the mode: follow it, or never. */
export type HostCommandPreference = "follow" | "never";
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
  | "credentials"
  | "security_settings"
  | "external_origin";
/** One rule that asks in every mode, as GET /api/approvals/floors lists it (#627). */
export type ApprovalFloor = {
  id: string;
  /** An English catalogue key or a sentence ready to read. */
  title: string;
  description: string;
  behaviour: "ask" | "deny";
  locked: boolean;
  source: "built_in" | "team_rule" | "admin";
};
/** A delete the agent made that the person can put back (#627). */
export type ApprovalUndo = {
  undoId: string;
  /** The file's name, as the pill says it: "notas-velhas.txt". */
  label: string;
};
/**
 * One entry of GET /api/approvals/undos: the action the Auto mode allowed, its conversation, and
 * whether it can still be put back. `restoring` is folded into `available` by the server.
 */
export type ApprovalUndoView = {
  behaviour: "allow";
  allowedWithUndo: ApprovalUndo;
  threadId?: string;
  botId: string;
  at: string;
  state: "available" | "restored" | "gone";
};
export type ApprovalRuleInput = {
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: RuleBehaviour;
};
export type ApprovalRuleRow = ApprovalRuleInput & {
  id: string;
  /** The one account at the app a saved rule is for, where the person holds several. */
  account?: string | null;
};
export const BEHAVIOUR_LABELS: Record<RuleBehaviour, string> = {
  allow: "Take action without asking",
  pre_approved: "Take action if pre-approved",
  ask: "Ask before taking action",
  hand_off: "Hand off to you",
};
/**
 * The short words of a saved rule's selector (#595): the 30/11 design says "Ask" and "Allow" beside
 * the rule, where the longer sentences belong in the form that creates one.
 */
export const RULE_BEHAVIOUR_LABELS: Record<RuleBehaviour, string> = {
  allow: "Allow",
  pre_approved: "Allow if pre-approved",
  ask: "Ask",
  hand_off: "Hand off to you",
};
/** The card data for a destructive command on the person's computer (#147). Text arrives in Portuguese. */
export type HostGuard = {
  /** `run` is a command that is not provably harmless, but not a delete either (#623). */
  kind: "delete" | "move" | "uninstall" | "format" | "prune" | "write" | "run";
  severity: "normal" | "danger";
  summary: string;
  where?: string;
  scope?: string;
  reason: string;
  /** The target split for the card (#579): name in strong type, folder above it. */
  targetName?: string;
  targetParent?: string;
  /** What the target is, for the card's icon and sentence. */
  targetKind?: "folder" | "file" | "app" | "disk" | "volumes";
  /** True when the command reaches outside the folder the person granted to this agent. */
  outsideGranted: boolean;
  /** Null from the server: only the desktop can count what is on the disk. */
  itemCount: number | null;
  command: string;
  blockedBy: "company" | "person" | null;
  blockedReason?: string;
  /** "all" once the desktop moves everything to the Trash; anything else says nothing about it. */
  toTrash?: "all" | "partial" | "none";
};
export type ApprovalInboxData = {
  enabled: boolean;
  /**
   * Requests the server refused before asking (#147): `status: "blocked"`, never pending, never
   * answerable. Drawn in the conversation as a card with no buttons; kept out of `requests` so the
   * counts, the inbox and the reminders stay about what waits on the person.
   */
  blocked?: ApprovalInboxData["requests"];
  requests: {
    id: string;
    status: string;
    createdAt: string;
    /** When the person (or a rule) decided it; null while it waits. */
    decidedAt?: string | null;
    /** What the person answered; null while it waits. */
    decision?: ApprovalDecision | null;
    /**
     * Set when the conversation could not be carried on after this was decided: whether the action
     * was done, the sentence that says so, and the answer the Bot never received.
     */
    left?: { done: boolean; message: string; answer: string };
    /** #800: an email or message whose text the person may change before it is sent once. */
    editableDraft?: boolean;
    action: {
      botId: string;
      toolRef: string;
      effect: string;
      scope: string;
      threadId: string;
      toolCallId?: string;
      /** The run the call was made in, as the server records it. */
      runId?: string;
      args: unknown;
      target: unknown;
      /** Which of the person's accounts at the app, where they hold several. */
      account?: string;
      /** Present when the request originated from an external channel or webhook (#806). */
      runOrigin?: "owner" | "external";
      runOriginChannel?: string;
      /** Present on a destructive command on the person's computer (#147). */
      hostGuard?: HostGuard;
      policy?: {
        behaviour: "allow" | "ask" | "hand_off" | "deny";
        source: string;
        reason: string;
        kind?: ActionKind;
        /** The admin set this kind to ask every time: Allow once and Deny only. */
        closed?: boolean;
        /** Why the gate asked, from the #627 contract; the card reads it aloud. */
        reasonCode?: ApprovalReasonCode;
        /** Whether the card may offer "Allow for this conversation". */
        conversationGrant?: boolean;
      };
    };
  }[];
  rules: ApprovalRuleRow[];
  teamRules: ApprovalRuleRow[];
  /** "Allow for this conversation" answers still in force, in every conversation. */
  conversationGrants?: ConversationGrant[];
  /** #627 r3: the reviewer's kind-level answers, if the server lists them apart. */
  reviewerGrants?: ReviewerGrant[];
  preferences?: {
    /** Legacy mirrors, written for an older client; the screen reads `mode` instead. */
    enabled: boolean;
    autoReview: boolean;
    /** "follow" and "never" after #627; the older three values are still read. */
    hostCommands: HostCommandPolicy | HostCommandPreference;
    mode?: ApprovalMode;
    /** Per-agent choices (#645), keyed by Bot id. */
    agentModes?: Record<string, ApprovalMode>;
  };
  team?: {
    enforceAutoReview: boolean;
    customRulesEnabled: boolean;
    hostCommandsCap: HostCommandPolicy;
    /** The most permissive mode the team allows (#645). */
    modeCap?: ApprovalMode;
    /** The kinds the admin closed. A kind not named is open. */
    actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>;
  };
  /** The member's command policy after the team cap. */
  hostCommands?: HostCommandPolicy;
  questions: {
    id: string;
    botId: string;
    /** The Bot whose conversation this belongs to: for a hand-off, the Bot that handed it on. */
    conversationBotId?: string;
    threadId: string;
    /** The conversation it was asked in, which is where it is answered. */
    channelId?: string;
    question: string;
    why?: string;
    /** The separate decisions inside the question, each answered on its own. */
    parts?: { header: string; question: string; options?: string[] }[];
    createdAt: string;
  }[];
};
/**
 * The answers the Bot never received, by the call each belongs to: actions decided whose
 * conversation could not be carried on (`left`). Sent with the next message in place of "no result
 * came back", so the Bot knows a post it asked for went out and does not make it again.
 */
export function leftAnswers(
  inbox: ApprovalInboxData | undefined,
): ReadonlyMap<string, string> {
  const answers = new Map<string, string>();
  for (const request of inbox?.requests ?? [])
    if (request.left && request.action.toolCallId)
      answers.set(request.action.toolCallId, request.left.answer);
  return answers;
}

export const approvalInboxOptions = () =>
  queryOptions({
    queryKey: ["approvals"],
    queryFn: async (): Promise<ApprovalInboxData> => {
      const response = await client("/api/approvals", {
        fallback: "Your approvals could not be loaded.",
      });
      return response.json();
    },
    // The switch is a fact about now: opening the panel asks again, even if another screen read it.
    refetchOnMount: "always",
    refetchInterval: 10_000,
  });
/**
 * The rules that ask in every mode (#625), from GET /api/approvals/floors.
 *
 * The screen never spells the list itself: the server owns which floors exist, whether one denies
 * instead of asking, and which of them a team rule or the admin locked.
 */
export const approvalFloorsQueryOptions = () =>
  queryOptions({
    queryKey: ["approvals", "floors"],
    queryFn: async (): Promise<ApprovalFloor[]> => {
      const response = await client("/api/approvals/floors", {
        fallback: "These rules could not be loaded.",
      });
      const body: unknown = await response.json();
      return Array.isArray(body) ? (body as ApprovalFloor[]) : [];
    },
    staleTime: 30_000,
  });

/**
 * The deletions Auto allowed that can still be put back, newest first (#627). The line in the
 * conversation reads this, the same way the cards read the inbox.
 */
export const approvalUndosQueryOptions = () =>
  queryOptions({
    queryKey: ["approvals", "undos"],
    queryFn: async (): Promise<ApprovalUndoView[]> => {
      const response = await client("/api/approvals/undos", {
        fallback: "Couldn't load the deleted files.",
      });
      const body: unknown = await response.json();
      return Array.isArray(body) ? (body as ApprovalUndoView[]) : [];
    },
    refetchInterval: 10_000,
  });

/** Put back a file the agent deleted in Auto mode (#625), through POST /api/approvals/undo/:id. */
export const undoApprovedAction = (undoId: string) =>
  client(`/api/approvals/undo/${encodeURIComponent(undoId)}`, {
    method: "POST",
    fallback: "Couldn't restore it. Try again.",
  });

/**
 * A request the person has decided and the server has not finished carrying on from.
 *
 * Decided (`approved` or `denied`) or started (`consumed`), the server runs the action, or tells the
 * Bot it was declined, and then picks the conversation up where it stopped, in a turn no browser
 * streams. It marks the request `completed` only once that turn has ended. So between the two, the
 * conversation is the Bot's: the same fact a run on the wire is for a turn started here.
 */
const CARRYING_ON = new Set(["approved", "denied", "consumed"]);

/**
 * How long after the decision a request still counts as the server carrying on.
 *
 * The server stops a turn it carries on after fifteen minutes without activity (`TURN_LIMITS.turnInactivityMs`
 * in toolkit/limits.ts), and this allows twice that, as the routine sweep does for a run. A request
 * still not `completed` after it is one the resume loop is retrying or giving up on, not a turn this
 * conversation is in, and counting it would leave "Thinking" and Stop up, and messages parked behind
 * them, for good.
 */
const CARRY_ON_MS = 2 * 15 * 60_000;

/**
 * The request a tool call's card shows: the one still waiting for the person if there is one, else
 * the newest of the ones for that call.
 *
 * A model can reuse a call id in a later run of the same conversation, so several requests can carry
 * one id. The first one listed is not the one to show: an answered request must not hide the new
 * question, which is the one waiting.
 */
export function requestForCall<
  T extends {
    status: string;
    createdAt: string;
    action: { toolCallId?: string; runId?: string };
  },
>(requests: readonly T[], toolCallId: string, runId?: string): T | undefined {
  /*
   * With the run the call was made in, only that run's requests are its own: another run's request
   * with the same id is an answer to a different call. A request that names no run (an older record)
   * still counts, as it did before the run was known.
   */
  const same = requests.filter(
    (request) =>
      request.action.toolCallId === toolCallId &&
      (runId === undefined ||
        request.action.runId === undefined ||
        request.action.runId === runId),
  );
  const waiting = same.find((request) => request.status === "pending");
  if (waiting) return waiting;
  /*
   * A call this browser renamed so a reused id could have two rows keeps its request filed under the
   * provider's id. Asked by the original, and by the same run, so two runs that reused one id still
   * do not answer each other's card.
   */
  const filedUnder = filedUnderFor(toolCallId, runId);
  const filed = filedUnder
    ? requests.filter(
        (request) =>
          request.action.toolCallId === filedUnder &&
          (runId === undefined ||
            request.action.runId === undefined ||
            request.action.runId === runId),
      )
    : [];
  const waitingFiled = filed.find((request) => request.status === "pending");
  if (waitingFiled) return waitingFiled;
  let newest: T | undefined;
  for (const request of [...same, ...filed]) {
    if (!newest || Date.parse(request.createdAt) > Date.parse(newest.createdAt))
      newest = request;
  }
  return newest;
}

/** Whether the server is carrying this conversation on after one of its approvals was decided. */
export function carryingOnAfterApproval(
  inbox: ApprovalInboxData | undefined,
  threadId: string,
  now = Date.now(),
): boolean {
  return (inbox?.requests ?? []).some(
    (request) =>
      request.action.threadId === threadId &&
      CARRYING_ON.has(request.status) &&
      now - Date.parse(request.decidedAt ?? request.createdAt) < CARRY_ON_MS,
  );
}

/**
 * Whether this conversation has an approval still waiting on the person (#481).
 *
 * THE INBOX IS THE TRUTH FOR THE SERVER'S OWN APPROVALS. Its Bot stops on an interrupt the server
 * answers, and the agent keeps that interrupt pending after the person decides — releasing it is
 * how the next message is sent (`server-owned-interrupts.ts`). So `pendingInterrupts` cannot say
 * what is waiting; the request in this inbox can, and `pending` is the only state that waits.
 * `blocked` and the decided states are not waits: nobody is being asked anything.
 *
 * Same thread matching as `carryingOnAfterApproval`: the request names the conversation in its
 * action, and a request of another conversation is not this one's.
 */
export function pendingApprovalForThread(
  inbox: ApprovalInboxData | undefined,
  threadId: string,
): boolean {
  return (inbox?.requests ?? []).some(
    (request) =>
      request.action.threadId === threadId && request.status === "pending",
  );
}

/** Whether a conversation asks before every step, by its thread. Its own root: see below. */
export const approvalThreadKeys = {
  all: ["approval-thread"] as const,
  detail: (threadId: string) => ["approval-thread", threadId] as const,
};
/**
 * Whether this conversation asks before every step, which a task's started from a check-in does, as
 * the server's gate decides it. Never stale: a conversation is a task's from the moment it exists,
 * or never. Kept apart from `["approvals"]`, which every decision invalidates.
 */
export const threadAsksEveryStepQueryOptions = (threadId: string) =>
  queryOptions({
    queryKey: approvalThreadKeys.detail(threadId),
    queryFn: (): Promise<boolean> =>
      client(
        `/api/approvals/threads/${encodeURIComponent(threadId)}`,
        "asksEveryStep",
        { fallback: "This conversation's approvals could not be checked." },
      ),
    staleTime: Number.POSITIVE_INFINITY,
  });
export const decideApproval = (
  id: string,
  decision: ApprovalDecision,
  /** #800: the text the person changed on the card, and the draft revision it was changed from. */
  draft?: { edited: { subject?: string; body: string }; revision: string },
) =>
  client(`/api/approvals/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    body: draft ? { decision, ...draft } : { decision },
    fallback: "Your decision could not be saved.",
  });

/** The full text of a pending email or message, as the card edits it (#800). */
export type ApprovalDraft = {
  kind: "email" | "message";
  recipient: string;
  subject?: string;
  body: string;
  revision: string;
};

export const approvalDraftOptions = (id: string) =>
  queryOptions({
    queryKey: ["approvals", "draft", id],
    queryFn: async () =>
      (await (
        await client(`/api/approvals/${encodeURIComponent(id)}/draft`, {
          fallback: "The text could not be loaded.",
        })
      ).json()) as ApprovalDraft,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
export const revokeConversationGrant = (id: string) =>
  client(`/api/approvals/conversation-grants/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: "Couldn't turn that off. Try again.",
  });
export const revokeApprovalRule = (id: string) =>
  client(`/api/approvals/rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: "The permission could not be revoked.",
  });
export const setApprovalEnabled = (enabled: boolean) =>
  setApprovalPreferences({ enabled });
export type ApprovalPreferencesInput = {
  enabled?: boolean;
  autoReview?: boolean;
  hostCommands?: HostCommandPolicy | HostCommandPreference;
  mode?: ApprovalMode;
  /** When present, `mode` is this Bot's choice, not the person's global default (#645). */
  botId?: string;
};

/**
 * The mode the shield and the settings show, read only from `mode` (#627). The server keeps
 * `enabled` and `autoReview` as mirrors for an older client; the new screen neither reads nor
 * writes them.
 */
export function approvalMode(
  inbox: ApprovalInboxData | undefined,
  botId?: string,
): ApprovalMode {
  const chosen =
    (botId ? inbox?.preferences?.agentModes?.[botId] : undefined) ??
    inbox?.preferences?.mode;
  const mode =
    chosen === "full" ? "full" : chosen === "manual" ? "manual" : "auto";
  return modeWithinCap(mode, inbox?.team?.modeCap);
}

const MODE_RANK: Record<ApprovalMode, number> = {
  manual: 0,
  auto: 1,
  full: 2,
};

/**
 * The team's cap is a ceiling (#645): a wider choice is shown, and runs, as the cap. The server
 * applies the same rule, so the screen and the verdict never disagree.
 */
export function modeWithinCap(
  mode: ApprovalMode,
  cap: ApprovalMode | undefined,
): ApprovalMode {
  return cap && MODE_RANK[mode] > MODE_RANK[cap] ? cap : mode;
}

/** Whether commands follow the mode, or never run. The old "ask"/"allow" both mean "follow". */
export function hostCommandPreference(
  inbox: ApprovalInboxData | undefined,
): HostCommandPreference {
  return inbox?.preferences?.hostCommands === "never" ? "never" : "follow";
}

/**
 * Whether the card may offer "Allow for this conversation". #627 puts it on the verdict; the
 * top-level field is accepted too, so a request shaped by either half of the contract reads right.
 */
export function approvalConversationGrant(action: {
  policy?: { conversationGrant?: boolean };
  conversationGrant?: boolean;
}): boolean {
  return (
    action.policy?.conversationGrant === true ||
    action.conversationGrant === true
  );
}
export async function setApprovalPreferences(
  input: ApprovalPreferencesInput,
): Promise<ApprovalPreferencesInput> {
  const response = await client("/api/approvals/preferences", {
    method: "PATCH",
    body: input,
    fallback: "Your approval preference could not be saved.",
  });
  return (await response.json().catch(() => input)) as ApprovalPreferencesInput;
}

/**
 * The switch's value while the person is pressing it.
 *
 * A PATCH answered 200 and the inbox read is a separate request: reading the old value back for a
 * moment is how the switch looked inverted on the real server (#282b). While the write is in
 * flight, the answer the person just gave is what is drawn; after it lands the cache carries the
 * server's own answer (see `approvalPreferencesMutationOptions`).
 */
export function askFirstChecked(
  inbox: ApprovalInboxData | undefined,
  preference: {
    isPending: boolean;
    variables?: ApprovalPreferencesInput | undefined;
  },
): boolean {
  if (preference.isPending && preference.variables?.enabled !== undefined)
    return preference.variables.enabled;
  return inbox?.enabled === true;
}
export const createApprovalRule = (input: ApprovalRuleInput) =>
  client("/api/approvals/rules", {
    method: "POST",
    body: input,
    fallback: "The rule could not be saved.",
  });
export const setTeamApprovalSettings = (input: {
  enforceAutoReview?: boolean;
  customRulesEnabled?: boolean;
  hostCommandsCap?: HostCommandPolicy;
  modeCap?: ApprovalMode;
  actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>;
}) =>
  client("/api/approvals/team", {
    method: "PATCH",
    body: input,
    fallback: "The team setting could not be saved.",
  });
export const createTeamApprovalRule = (input: ApprovalRuleInput) =>
  client("/api/approvals/team/rules", {
    method: "POST",
    body: input,
    fallback: "The team rule could not be saved.",
  });
export const revokeTeamApprovalRule = (id: string) =>
  client(`/api/approvals/team/rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: "The team rule could not be removed.",
  });
/**
 * Answer a question a Bot asked. Given in the open conversation (`inConversation`), it may be that
 * conversation's to carry on: true means the question is closed and the conversation runs the answer
 * as its own next turn; false means the server resumes the run that asked.
 */
export const answerPersonQuestion = async (
  id: string,
  response: string,
  inConversation = false,
) =>
  (await client<boolean | undefined>(
    `/api/approvals/questions/${encodeURIComponent(id)}/respond`,
    "continueHere",
    {
      method: "POST",
      body: inConversation ? { response, inConversation } : { response },
      fallback: "Your answer could not be saved.",
    },
  )) === true;
export const dismissPersonQuestion = (id: string) =>
  client(`/api/approvals/questions/${encodeURIComponent(id)}/dismiss`, {
    method: "POST",
    fallback: "Couldn't dismiss that question.",
  });
export const updateApprovalRule = (
  id: string,
  input: Partial<ApprovalRuleInput>,
) =>
  client(`/api/approvals/rules/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: input,
    fallback: "The rule could not be changed.",
  });
export const updateTeamApprovalRule = (
  id: string,
  input: Partial<ApprovalRuleInput>,
) =>
  client(`/api/approvals/team/rules/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: input,
    fallback: "The team rule could not be changed.",
  });

/** The inbox's key, which every approval write invalidates: requests, rules and settings alike. */
export const approvalsKey = ["approvals"] as const;
const settle = (queryClient: QueryClient) => () =>
  queryClient.invalidateQueries({ queryKey: approvalsKey });

export const approvalPreferencesMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: setApprovalPreferences,
    /*
     * THE ANSWER IS THE WRITE. The route returns the preferences it saved; putting them into the
     * inbox cache makes the switch show what was saved without a second read. The ten-second poll
     * still reconciles an older server, and a 4xx leaves the cache alone.
     */
    onSuccess: (saved, input) => {
      queryClient.setQueryData<ApprovalInboxData>(approvalsKey, (inbox) => {
        if (!inbox) return inbox;
        const preferences = inbox.preferences
          ? { ...inbox.preferences, ...input, ...saved }
          : inbox.preferences;
        return {
          ...inbox,
          ...(saved.enabled !== undefined ? { enabled: saved.enabled } : {}),
          ...(preferences ? { preferences } : {}),
        };
      });
    },
  });
export const createApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: createApprovalRule,
    onSettled: settle(queryClient),
  });
export const updateApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, behaviour }: { id: string; behaviour: RuleBehaviour }) =>
      updateApprovalRule(id, { behaviour }),
    onSettled: settle(queryClient),
  });
/** Turn off one "Allow for this conversation": the next such action there asks again. */
export const revokeConversationGrantMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: revokeConversationGrant,
    onSettled: settle(queryClient),
  });
export const revokeApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: revokeApprovalRule,
    onSettled: settle(queryClient),
  });
/** Restore one deleted file. The inbox is read again so the action's own record catches up. */
export const undoApprovedActionMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: undoApprovedAction,
    onSuccess: settle(queryClient),
  });
export const teamApprovalSettingsMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: setTeamApprovalSettings,
    onSettled: settle(queryClient),
  });
export const createTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: createTeamApprovalRule,
    onSettled: settle(queryClient),
  });
export const updateTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: ({ id, behaviour }: { id: string; behaviour: RuleBehaviour }) =>
      updateTeamApprovalRule(id, { behaviour }),
    onSettled: settle(queryClient),
  });
export const revokeTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: revokeTeamApprovalRule,
    onSettled: settle(queryClient),
  });
/** Allow once, for this conversation or always, deny, or "I did it myself" on one waiting action. */
export const decideApprovalMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, choice }: { id: string; choice: ApprovalDecision }) =>
      decideApproval(id, choice),
    /*
     * The badge that counted it is read again at once, as for an answered question: left to its
     * poll, it kept the old count for seconds beside a board that already showed the new one.
     */
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: botLifecycleKeys.attention,
      });
      return settle(queryClient)();
    },
  });
/** Answer a question a Bot asked mid-run; the run resumes with the answer. */
export const answerPersonQuestionMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      id,
      response,
      inConversation,
    }: {
      id: string;
      response: string;
      inConversation?: boolean;
    }) => answerPersonQuestion(id, response, inConversation),
    /*
     * Answered is answered, whatever the turn that carries the answer comes to: the question's card
     * goes at once, and the badge that counted it is read again rather than on its next poll.
     */
    onSuccess: (_continueHere, { id }) => {
      queryClient.setQueryData<ApprovalInboxData>(approvalsKey, (inbox) =>
        inbox
          ? {
              ...inbox,
              questions: inbox.questions.filter(
                (question) => question.id !== id,
              ),
            }
          : inbox,
      );
      void queryClient.invalidateQueries({
        queryKey: botLifecycleKeys.attention,
      });
      return settle(queryClient)();
    },
  });

/** Put a question down unanswered; only what it moves is read again. */
export const dismissPersonQuestionMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: ({ id }: { id: string }) => dismissPersonQuestion(id),
    onSuccess: () =>
      Promise.all([
        settle(queryClient)(),
        queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
        queryClient.invalidateQueries({ queryKey: taskKeys.all }),
      ]),
  });

/**
 * Whether a rule's Bot field covers this Bot, matched the way the server matches it (`policy.ts`):
 * `*` is anything, and a `*` inside a value is any run of characters.
 */
export function ruleCoversBot(pattern: string, agentId: string): boolean {
  if (pattern === "*") return true;
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "s").test(agentId);
}
