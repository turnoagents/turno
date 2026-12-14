import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApprovalDetails } from "@/components/approvals/approval-details";
import { ApprovalMark } from "@/components/approvals/approval-mark";
import { ApprovalReason } from "@/components/approvals/approval-reason";
import { DraftApprovalCard } from "@/components/approvals/draft-approval-card";
import {
  HostApprovalCard,
  HostGuardCard,
  HostWriteCard,
  hostGuardDoneLabel,
  hostWriteDoneLabel,
  isHostWriteApproval,
  isServerSshApproval,
  serverSshAction,
} from "@/components/approvals/host-guard-card";
import { DecisionCard } from "@/components/decisions/decision-card";
import type { Tone } from "@/components/gallery/frame";
import { useBotNames } from "@/lib/agents/bot-names";
import {
  type ApprovalDecision,
  approvalConversationGrant,
  approvalDraftOptions,
  approvalInboxOptions,
  decideApproval,
  requestForCall,
} from "@/lib/approvals";
import { approvalPresentation } from "@/lib/approvals/presentation";
import { alwaysAllowedLabel, alwaysAllowLabel } from "@/lib/approvals/standing";
import { ClientError } from "@/lib/client";
import { noteWatched } from "@/lib/computers/activity";
import { EASE_OUT } from "@/lib/motion";

/**
 * A pending approval, drawn in the conversation where the action it holds would have been.
 *
 * The same request as the Approvals page, read from the same owner-scoped inbox, so a decision made
 * in either place is the one decision. Once decided the server runs the action exactly once and
 * continues the conversation, and this gives the line back to the tool's own renderer.
 */
/** What each answer does, as the row under it says it. */
const CHOICE_WORDS: Record<
  ApprovalDecision,
  { label: string; description: string; done: string; tone: Tone }
> = {
  allow_once: {
    label: "Allow once",
    description: "The agent does it this time. You're asked again next time.",
    done: "Allowed once",
    tone: "positive",
  },
  allow_conversation: {
    label: "Allow for this conversation",
    description:
      "The agent does it now, and again in this conversation without asking.",
    done: "Allowed for this conversation",
    tone: "positive",
  },
  allow_always: {
    label: "Always allow for this agent",
    description: "in any conversation; other agents still ask",
    done: "Always allowed for this agent",
    tone: "positive",
  },
  deny: {
    label: "Decline",
    description: "The agent doesn't do it, and is told you said no.",
    done: "Denied",
    tone: "negative",
  },
  handled: {
    label: "I did it myself",
    description: "You've done it, so the agent carries on from there.",
    done: "Done by you",
    tone: "positive",
  },
};

export function InlineApproval({
  toolCallId,
  runId,
  fallback,
}: {
  toolCallId?: string;
  /** The run the call was made in, when known; a reused call id is told apart by it. */
  runId?: string;
  fallback: ReactNode;
}) {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const inbox = useQuery(approvalInboxOptions());
  const botNames = useBotNames();
  const reduceMotion = useReducedMotion();
  /*
   * The answer given here: the card folds into it at once, and then, when the inbox says the request
   * is no longer pending, folds away and gives the line back to the tool's own renderer, which says
   * what came of it.
   */
  const [answered, setAnswered] = useState<ApprovalDecision | null>(null);
  const [sentEdited, setSentEdited] = useState(false);
  const decision = useMutation({
    mutationFn: (
      input:
        | ApprovalDecision
        | {
            choice: ApprovalDecision;
            edited?: { subject?: string; body: string };
          },
    ) => {
      const choice = typeof input === "string" ? input : input.choice;
      const edited = typeof input === "string" ? undefined : input.edited;
      return decideApproval(
        request?.id ?? "",
        choice,
        edited && draft.data
          ? { edited, revision: draft.data.revision }
          : undefined,
      );
    },
    onError: (error) => {
      // #800: the text changed under the person (another device, or the request moved on).
      if (error instanceof ClientError && error.status === 409)
        return cache.invalidateQueries({ queryKey: ["approvals"] });
    },
    onSuccess: (_, input) => {
      const choice = typeof input === "string" ? input : input.choice;
      setSentEdited(typeof input !== "string" && input.edited !== undefined);
      setAnswered(choice);
      // Answered here, so the step's entry in Activity says when, even on a page opened after it was asked.
      if (toolCallId) noteWatched(toolCallId);
      return cache.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
  const request = toolCallId
    ? requestForCall(
        [...(inbox.data?.requests ?? []), ...(inbox.data?.blocked ?? [])],
        toolCallId,
        runId,
      )
    : undefined;
  const pending = request?.status === "pending";
  /*
   * ASKED AGAIN, SO ANSWERED AGAIN. The server puts a request it could not carry out back in front of
   * the person (the answer ran out before it was used, or what it changes moved since), and the
   * caption says why. The answer given here was to the card as it was then, so it no longer stands:
   * once the request has left waiting and comes back to it, the card offers its choices again.
   * Ported from CopilotKit/OpenBot #3894 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT. FOUND IN THE
   * SETTINGS MCP V4 END-TO-END RUN: the card came back saying "Allowed once" with nothing to press,
   * the Bot never replied, and "1 thing needs you" stayed until a reload.
   */
  const leftWaiting = useRef(false);
  useEffect(() => {
    if (!answered) {
      leftWaiting.current = false;
      return;
    }
    if (!pending) {
      leftWaiting.current = true;
      return;
    }
    if (leftWaiting.current) {
      leftWaiting.current = false;
      setAnswered(null);
    }
  }, [answered, pending]);
  /*
   * #800: an email or message the person may change before it goes. Its full text is read apart,
   * since the inbox carries only a shortened preview. When the server refuses to open it (a private
   * value in the text, or it moved on), the ordinary card below is drawn instead.
   */
  const editable =
    pending &&
    request.editableDraft === true &&
    request.action.hostGuard === undefined &&
    request.action.policy?.behaviour !== "hand_off";
  const draft = useQuery({
    ...approvalDraftOptions(request?.id ?? ""),
    enabled: editable,
  });
  const draftCard = editable && !draft.isError;
  // Refused before asking (#147): a card with no answer to give; the tool's own line follows it.
  const blocked =
    request?.status === "blocked" && request.action.hostGuard !== undefined;
  /*
   * #579: a file write or a command in a granted folder uses the same frame as the destructive
   * command, instead of the generic decision card. Destructive commands carry a `hostGuard` and
   * keep the red card above.
   */
  const hostWrite =
    request !== undefined &&
    request.action.hostGuard === undefined &&
    request.action.policy?.behaviour !== "hand_off" &&
    isHostWriteApproval(request.action.toolRef);
  const handOff = request?.action.policy?.behaviour === "hand_off";
  // #815: a command on an external server has its own card, with the command always open.
  const serverSsh =
    request !== undefined &&
    request.action.hostGuard === undefined &&
    !handOff &&
    isServerSshApproval(request.action.toolRef);
  /*
   * #625: the card offers exactly the three answers the Figma draws. "Allow for this conversation"
   * appears only when the verdict says it can (never for a delete for good), and a kind the admin
   * closed keeps its one-time answer only.
   */
  const conversationGrant =
    request !== undefined &&
    approvalConversationGrant(request.action) &&
    request.action.policy?.closed !== true;
  const choices: ApprovalDecision[] = !request
    ? []
    : handOff
      ? ["handled", "deny"]
      : [
          "allow_once",
          ...(conversationGrant
            ? (["allow_conversation"] as ApprovalDecision[])
            : []),
          "deny",
        ];
  /*
   * The action and the app as two translatable pieces, so the app's mark can sit beside the name:
   * "Enviar e-mail · Gmail". An action the catalogue has not translated yet falls back to the app's
   * own line rather than showing an English verb inside a Portuguese card.
   */
  const presented = request ? approvalPresentation(request.action) : undefined;
  const title = presented?.title ?? "";
  return (
    <>
      {/* The card leaves by folding away; what is left behind is the tool's own line. */}
      <AnimatePresence initial={false}>
        {(pending || blocked) && request ? (
          <motion.section
            aria-label={
              blocked ? t("Request blocked") : t("Waiting for your approval")
            }
            exit={{ height: 0, opacity: 0 }}
            key="approval"
            style={{ overflow: "hidden" }}
            transition={{
              duration: reduceMotion ? 0 : 0.22,
              ease: EASE_OUT,
            }}
          >
            {draftCard ? (
              <DraftApprovalCard
                account={request.action.account}
                agentId={request.action.botId}
                agentName={botNames(request.action.botId)}
                answer={
                  answered
                    ? {
                        label:
                          answered === "deny"
                            ? t("Declined")
                            : sentEdited
                              ? t("Sent with your edits")
                              : t("Sent"),
                        tone: answered === "deny" ? "negative" : "positive",
                      }
                    : undefined
                }
                app={
                  presented?.named.app ? t(presented.named.app) : t("the app")
                }
                draft={draft.data}
                error={
                  decision.error instanceof ClientError &&
                  decision.error.status === 409
                    ? t(
                        "This text changed while you were looking at it. Check it again before sending.",
                      )
                    : (decision.error?.message ?? null)
                }
                loading={draft.isPending}
                mark={
                  presented ? (
                    <ApprovalMark named={presented.named} />
                  ) : undefined
                }
                onDecline={() => decision.mutate("deny")}
                onSend={(edited) =>
                  decision.mutate({ choice: "allow_once", edited })
                }
                submitting={decision.isPending}
              />
            ) : request.action.hostGuard ? (
              <HostGuardCard
                agentId={request.action.botId}
                grantId={request.action.scope}
                answer={
                  answered
                    ? {
                        label:
                          answered === "deny"
                            ? t("Declined")
                            : t(
                                hostGuardDoneLabel(
                                  request.action.hostGuard.kind,
                                ),
                              ),
                        tone:
                          CHOICE_WORDS[answered].tone === "negative"
                            ? "negative"
                            : "positive",
                      }
                    : undefined
                }
                conversationGrant={conversationGrant}
                error={decision.error?.message ?? null}
                guard={request.action.hostGuard}
                onAllowConversation={() =>
                  decision.mutate("allow_conversation")
                }
                onApprove={() => decision.mutate("allow_once")}
                onDecline={() => decision.mutate("deny")}
                reason={
                  request.action.policy?.reason
                    ? t(request.action.policy.reason)
                    : undefined
                }
                submitting={decision.isPending}
              />
            ) : serverSsh ? (
              <HostApprovalCard
                action={serverSshAction(request.action.args, t)}
                agentId={request.action.botId}
                answer={
                  answered
                    ? {
                        label:
                          answered === "deny" ? t("Declined") : t("Allowed"),
                        tone: answered === "deny" ? "negative" : "positive",
                      }
                    : undefined
                }
                error={decision.error?.message ?? null}
                onApprove={() => decision.mutate("allow_once")}
                onDecline={() => decision.mutate("deny")}
                reason={
                  request.action.policy?.reason
                    ? t(request.action.policy.reason)
                    : undefined
                }
                submitting={decision.isPending}
              />
            ) : hostWrite ? (
              <HostWriteCard
                agentId={request.action.botId}
                answer={
                  answered
                    ? {
                        label:
                          answered === "deny"
                            ? t("Declined")
                            : hostWriteDoneLabel(request.action.toolRef) ===
                                "Saved"
                              ? t("Saved", { context: "host" })
                              : t(hostWriteDoneLabel(request.action.toolRef)),
                        tone:
                          CHOICE_WORDS[answered].tone === "negative"
                            ? "negative"
                            : "positive",
                      }
                    : undefined
                }
                args={request.action.args}
                conversationGrant={conversationGrant}
                error={decision.error?.message ?? null}
                onAllowConversation={() =>
                  decision.mutate("allow_conversation")
                }
                onApprove={() => decision.mutate("allow_once")}
                onDecline={() => decision.mutate("deny")}
                reason={
                  request.action.policy?.reason
                    ? t(request.action.policy.reason)
                    : undefined
                }
                submitting={decision.isPending}
                target={request.action.target}
              />
            ) : (
              <DecisionCard
                answer={
                  answered
                    ? {
                        label:
                          answered === "allow_always"
                            ? alwaysAllowedLabel(
                                botNames(request.action.botId),
                                (key, options) =>
                                  String(t(key, options as never)),
                              )
                            : t(CHOICE_WORDS[answered].done),
                        tone: CHOICE_WORDS[answered].tone,
                      }
                    : undefined
                }
                caption={
                  request.action.policy?.reason ? (
                    <ApprovalReason text={t(request.action.policy.reason)} />
                  ) : handOff ? (
                    t("This one is yours to do.")
                  ) : undefined
                }
                error={decision.error?.message ?? null}
                onSubmit={(value) => decision.mutate(value as ApprovalDecision)}
                options={choices
                  .filter((choice) => choice !== "deny")
                  .map((choice) => ({
                    value: choice,
                    label:
                      choice === "allow_always"
                        ? alwaysAllowLabel(
                            botNames(request.action.botId),
                            (key, options) => String(t(key, options as never)),
                          )
                        : t(CHOICE_WORDS[choice].label),
                    description: t(CHOICE_WORDS[choice].description),
                  }))}
                // No is one click, as the first yes is (#383 N10).
                decline={{
                  value: "deny",
                  label: handOff
                    ? t("Don't do it")
                    : t(CHOICE_WORDS.deny.label),
                  description: t(CHOICE_WORDS.deny.description),
                }}
                submitting={decision.isPending}
                title={title}
                titleIcon={
                  presented ? (
                    <ApprovalMark named={presented.named} />
                  ) : undefined
                }
              >
                <ApprovalDetails action={request.action} />
              </DecisionCard>
            )}
          </motion.section>
        ) : null}
      </AnimatePresence>
      {pending ? null : fallback}
      {/*
        The conversation could not be carried on after this was decided, so the step above never got
        its result and would say "Send message…" for good. What came of it is said here, from the
        request itself, which is the one place that still knows.
      */}
      {request?.left ? (
        <p
          className={
            request.left.done
              ? "mt-1 text-muted-foreground text-sm"
              : "mt-1 text-destructive text-sm"
          }
          data-testid="approval-left"
          role={request.left.done ? "status" : "alert"}
        >
          {request.left.message}
        </p>
      ) : null}
    </>
  );
}

/**
 * Every approval a conversation is waiting on, for a surface drawn over that conversation: the
 * Computer or the Bot's profile in a sheet on a narrow window covers the cards in the transcript, so
 * the sheet draws them too. The same card, from the same inbox, so answering either answers both.
 */
export function ConversationApprovals({ threadId }: { threadId: string }) {
  const inbox = useQuery(approvalInboxOptions());
  const ids = (inbox.data?.requests ?? []).flatMap((request) =>
    request.status === "pending" &&
    request.action.threadId === threadId &&
    request.action.toolCallId
      ? [request.action.toolCallId]
      : [],
  );
  if (ids.length === 0) return null;
  return (
    <div className="space-y-2">
      {ids.map((id) => (
        <InlineApproval key={id} toolCallId={id} fallback={null} />
      ))}
    </div>
  );
}

/**
 * The pending approvals for a group of tool calls, for a transcript that draws those calls itself
 * rather than through each tool's renderer: the browser-activity group folds every click and field
 * into one collapsed line, so a card inside a step would never be seen. Drawn beside the group,
 * outside the fold, one card per waiting call; nothing at all when none is waiting.
 */
export function PendingApprovals({
  toolCallIds,
}: {
  toolCallIds: readonly string[];
}) {
  const inbox = useQuery(approvalInboxOptions());
  /*
   * And one whose conversation could not be carried on after it was decided (`left`): what came of
   * it is said beside the group too, since the folded line ("Used Slack") says nothing of it.
   */
  const waiting = new Set(
    (inbox.data?.requests ?? [])
      .filter((request) => request.status === "pending" || request.left)
      .flatMap((request) =>
        request.action.toolCallId ? [request.action.toolCallId] : [],
      ),
  );
  const ids = toolCallIds.filter((id) => waiting.has(id));
  if (ids.length === 0) return null;
  return (
    <div className="mt-2 space-y-2">
      {ids.map((id) => (
        <InlineApproval key={id} toolCallId={id} fallback={null} />
      ))}
    </div>
  );
}
